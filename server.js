'use strict';
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const PORT = +process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'data');
const FILES = path.join(DATA, 'files'), DB = path.join(DATA, 'db.json'), PUB = path.join(__dirname, 'public');
const MAX_UPLOAD = (+process.env.MAX_UPLOAD_MB || 100) * 1024 * 1024;
fs.mkdirSync(FILES, { recursive: true });

let db = { users: {}, sessions: {}, servers: {}, channels: {}, messages: {}, files: {} };
if (fs.existsSync(DB)) db = JSON.parse(fs.readFileSync(DB, 'utf8'));
let timer;
const flush = () => { clearTimeout(timer); timer = null; fs.writeFileSync(DB + '.tmp', JSON.stringify(db)); fs.renameSync(DB + '.tmp', DB); };
const save = () => { if (!timer) timer = setTimeout(flush, 300); };
for (const s of ['SIGINT', 'SIGTERM']) process.on(s, () => { flush(); process.exit(); });

const id = () => Date.now().toString(36) + crypto.randomBytes(8).toString('hex');
const has = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k);
const get = (o, k, msg) => { if (!has(o, k)) fail(msg || 'Não encontrado', 404); return o[k]; };
function fail(msg, code = 400) { const e = new Error(msg); e.code = code; throw e; }
const str = (v, max, min = 1) => { v = typeof v === 'string' ? v.trim() : ''; if (v.length < min || v.length > max) fail(`Texto deve ter de ${min} a ${max} caracteres`); return v; };
const hash = (p, salt) => crypto.scryptSync(p, salt, 32).toString('hex');
const tok = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const fileUrl = v => { if (!v) return ''; if (typeof v !== 'string' || !/^\/files\/[a-z0-9]+$/.test(v) || !has(db.files, v.slice(7))) fail('Arquivo inválido'); return v; };

/* ---------- conexões em tempo real (SSE) ---------- */
const conns = new Map(); // connId -> {uid,res,voice,muted,video,screen}
const send = (c, type, data) => c.res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
const toUsers = (uids, type, data) => { const s = new Set(uids); for (const c of conns.values()) if (s.has(c.uid)) send(c, type, data); };
const online = uid => [...conns.values()].some(c => c.uid === uid);

const audience = ch => ch.server ? db.servers[ch.server].members : ch.members;
const related = uid => {
  const s = new Set([uid]), u = db.users[uid];
  for (const g of Object.values(db.servers)) if (g.members.includes(uid)) g.members.forEach(m => s.add(m));
  for (const c of Object.values(db.channels)) if (!c.server && c.members.includes(uid)) c.members.forEach(m => s.add(m));
  [...u.friends, ...u.incoming, ...u.outgoing, ...u.blocked].forEach(x => s.add(x));
  return s;
};
const pub = uid => {
  const u = db.users[uid];
  const vis = online(uid) && u.presence !== 'invisible';
  return { id: uid, name: u.name, display: u.display, avatar: u.avatar, banner: u.banner, avatarPos: u.avatarPos, bannerPos: u.bannerPos, color: u.color, bio: u.bio, status: u.status, presence: vis ? u.presence : 'offline' };
};
const voiceState = ch => [...conns].filter(([, c]) => c.voice === ch).map(([cid, c]) => ({ conn: cid, user: c.uid, muted: c.muted, video: c.video, screen: c.screen }));

function snapshot(uid) {
  const u = db.users[uid];
  const servers = Object.values(db.servers).filter(g => g.members.includes(uid)).map(g => ({ ...g, banned: g.admins.includes(uid) || g.owner === uid ? g.banned : [] }));
  const ids = new Set(servers.map(g => g.id));
  const channels = Object.values(db.channels).filter(c => c.server ? ids.has(c.server) : c.members.includes(uid))
    .map(c => ({ ...c, last: db.messages[c.id]?.at(-1)?.at || 0 }));
  const voice = {}; channels.forEach(c => voice[c.id] = voiceState(c.id));
  const users = {}; related(uid).forEach(x => users[x] = pub(x));
  return { me: { ...pub(uid), presence: u.presence, friends: u.friends, incoming: u.incoming, outgoing: u.outgoing, blocked: u.blocked, read: u.read }, users, servers, channels, voice };
}
const sync = uids => { for (const c of conns.values()) if (uids.includes(c.uid)) send(c, 'state', snapshot(c.uid)); };
const presence = uid => toUsers([...related(uid)], 'user', pub(uid));
function voiceChanged(chId) { const ch = db.channels[chId]; if (ch) toUsers(audience(ch), 'voice', { channel: chId, peers: voiceState(chId) }); }
function leaveVoice(c) { const old = c.voice; if (!old) return; c.voice = null; c.video = c.screen = c.muted = false; voiceChanged(old); }

/* ---------- permissões ---------- */
const isAdmin = (g, uid) => g.owner === uid || g.admins.includes(uid);
function server(sid, uid, admin) {
  const g = get(db.servers, sid);
  if (!g.members.includes(uid)) fail('Sem acesso', 403);
  if (admin && !isAdmin(g, uid)) fail('Só administradores', 403);
  return g;
}
function channel(cid, uid) {
  const c = get(db.channels, cid);
  if (!audience(c).includes(uid)) fail('Sem acesso', 403);
  return c;
}
function canSpeak(c, uid) {
  if (c.type !== 'dm' || c.members.length !== 2) return;
  const other = c.members.find(m => m !== uid);
  if (db.users[uid].blocked.includes(other) || db.users[other].blocked.includes(uid)) fail('Não é possível falar com este usuário', 403);
}
function message(c, mid) { const m = (db.messages[c.id] || []).find(x => x.id === mid); if (!m) fail('Mensagem não encontrada', 404); return m; }
function newChannel(o) { const c = { id: id(), ...o }; db.channels[c.id] = c; db.messages[c.id] = []; return c; }
function post(c, m) { db.messages[c.id].push(m); save(); toUsers(audience(c), 'message', m); }
const system = (c, uid, text) => post(c, { id: id(), channel: c.id, user: uid, text, at: Date.now(), system: true, files: [], reactions: {} });
function dropChannel(cid) { for (const c of conns.values()) if (c.voice === cid) leaveVoice(c); delete db.channels[cid]; delete db.messages[cid]; }
function removeMember(g, uid) {
  g.members = g.members.filter(m => m !== uid); g.admins = g.admins.filter(m => m !== uid);
  for (const c of conns.values()) if (c.uid === uid && db.channels[c.voice]?.server === g.id) leaveVoice(c);
}
const without = (a, x) => a.filter(v => v !== x);
const add = (a, x) => a.includes(x) ? a : [...a, x];

/* ---------- ações ---------- */
const actions = {
  profile(uid, b) {
    const u = db.users[uid];
    if (b.display !== undefined) u.display = str(b.display, 32);
    if (b.bio !== undefined) u.bio = str(b.bio, 500, 0);
    if (b.status !== undefined) u.status = str(b.status, 128, 0);
    if (b.avatar !== undefined) u.avatar = fileUrl(b.avatar);
    if (b.banner !== undefined) u.banner = fileUrl(b.banner);
    for (const k of ['avatar', 'banner']) { // enquadramento: [x, y, zoom]; a imagem original fica intacta (GIF continua animado)
      const p = b[k + 'Pos'], num = (v, min, max) => Math.min(max, Math.max(min, Number.isFinite(v) ? v : min));
      if (Array.isArray(p)) u[k + 'Pos'] = [num(p[0], 0, 100), num(p[1], 0, 100), num(p[2], 1, 4)];
      else if (b[k] !== undefined) delete u[k + 'Pos'];
    }
    if (/^#[0-9a-f]{6}$/i.test(b.color)) u.color = b.color;
    if (['online', 'idle', 'dnd', 'invisible'].includes(b.presence)) u.presence = b.presence;
    presence(uid); sync([uid]);
  },
  password(uid, b, ctx) {
    const u = db.users[uid];
    if (hash(String(b.old), u.salt) !== u.hash) fail('Senha atual incorreta');
    u.hash = hash(str(b.password, 100, 6), u.salt);
    for (const [k, v] of Object.entries(db.sessions)) if (v === uid && k !== ctx.session) delete db.sessions[k];
  },
  serverCreate(uid, b) {
    const g = { id: id(), name: str(b.name, 60), icon: fileUrl(b.icon), owner: uid, admins: [], members: [uid], banned: [], emojis: {}, invite: crypto.randomBytes(5).toString('hex') };
    db.servers[g.id] = g;
    const c = newChannel({ server: g.id, type: 'text', name: 'geral', topic: '' });
    newChannel({ server: g.id, type: 'voice', name: 'Sala de voz', topic: '' });
    sync([uid]); return { server: g.id, channel: c.id };
  },
  serverJoin(uid, b) {
    const code = str(b.code, 200).split(/[=/]/).pop();
    const g = Object.values(db.servers).find(x => x.invite === code);
    if (!g || g.banned.includes(uid)) fail('Convite inválido');
    const c = Object.values(db.channels).find(x => x.server === g.id && x.type === 'text');
    if (!g.members.includes(uid)) { g.members.push(uid); presence(uid); sync(g.members); if (c) system(c, uid, 'entrou no servidor'); }
    return { server: g.id, channel: c?.id };
  },
  serverEdit(uid, b) {
    const g = server(b.server, uid, true);
    if (b.name !== undefined) g.name = str(b.name, 60);
    if (b.icon !== undefined) g.icon = fileUrl(b.icon);
    if (b.newInvite) g.invite = crypto.randomBytes(5).toString('hex');
    sync(g.members);
  },
  serverLeave(uid, b) {
    const g = server(b.server, uid);
    if (g.owner === uid) fail('O dono não pode sair; apague o servidor');
    removeMember(g, uid); sync([...g.members, uid]);
  },
  serverDelete(uid, b) {
    const g = server(b.server, uid);
    if (g.owner !== uid) fail('Só o dono', 403);
    for (const c of Object.values(db.channels)) if (c.server === g.id) dropChannel(c.id);
    delete db.servers[g.id]; sync(g.members);
  },
  member(uid, b) {
    const g = server(b.server, uid, true), t = b.user;
    if (b.op === 'unban') g.banned = without(g.banned, t);
    else {
      if (t === g.owner || t === uid || !g.members.includes(t)) fail('Não permitido', 403);
      if (b.op === 'admin') { if (g.owner !== uid) fail('Só o dono', 403); g.admins = g.admins.includes(t) ? without(g.admins, t) : [...g.admins, t]; }
      else {
        if (g.admins.includes(t) && g.owner !== uid) fail('Só o dono remove administradores', 403);
        if (b.op === 'ban') g.banned = add(g.banned, t); else if (b.op !== 'kick') fail('Operação inválida');
        removeMember(g, t);
      }
    }
    sync([...g.members, t].filter(x => has(db.users, x)));
  },
  emoji(uid, b) {
    const g = server(b.server, uid, true);
    const name = str(b.name, 30, 2);
    if (!/^[a-z0-9_]+$/i.test(name) || name in Object.prototype) fail('Use letras, números e _');
    if (b.url) g.emojis[name] = fileUrl(b.url); else delete g.emojis[name];
    sync(g.members);
  },
  channelCreate(uid, b) {
    const g = server(b.server, uid, true);
    const c = newChannel({ server: g.id, type: b.type === 'voice' ? 'voice' : 'text', name: str(b.name, 40), topic: '' });
    sync(g.members); return { channel: c.id };
  },
  channelEdit(uid, b) {
    const c = channel(b.channel, uid);
    if (c.server) server(c.server, uid, true); else if (c.members.length < 3) fail('Não permitido');
    if (b.name !== undefined) c.name = str(b.name, 40);
    if (b.topic !== undefined) c.topic = str(b.topic, 200, 0);
    sync(audience(c));
  },
  channelDelete(uid, b) {
    const c = channel(b.channel, uid);
    if (!c.server) { // sair de grupo
      if (c.members.length < 3 && !c.group) fail('Não permitido');
      const all = c.members; c.members = without(c.members, uid);
      for (const x of conns.values()) if (x.uid === uid && x.voice === c.id) leaveVoice(x);
      if (!c.members.length) dropChannel(c.id);
      return sync(all);
    }
    const g = server(c.server, uid, true);
    dropChannel(c.id); sync(g.members);
  },
  dm(uid, b) {
    const me = db.users[uid];
    const names = Array.isArray(b.users) ? [...new Set(b.users)].filter(x => x !== uid) : [];
    if (!names.length || names.length > 24) fail('Escolha de 1 a 24 pessoas');
    const rel = related(uid);
    for (const x of names) { get(db.users, x); if (!rel.has(x) || me.blocked.includes(x) || db.users[x].blocked.includes(uid)) fail('Usuário indisponível', 403); }
    const members = [uid, ...names], group = members.length > 2;
    let c = !group && Object.values(db.channels).find(x => x.type === 'dm' && !x.group && x.members.length === 2 && members.every(m => x.members.includes(m)));
    if (!c) c = newChannel({ type: 'dm', members, group, name: group ? members.map(m => db.users[m].display).join(', ').slice(0, 40) : '', topic: '' });
    sync(members); members.forEach(presence); return { channel: c.id };
  },
  friend(uid, b) {
    const me = db.users[uid];
    let tid = b.user;
    if (b.username) tid = Object.keys(db.users).find(k => db.users[k].name === String(b.username).toLowerCase().trim().replace(/^@/, ''));
    const t = get(db.users, tid, 'Usuário não encontrado');
    if (tid === uid) fail('Esse é você');
    const clear = () => { for (const [a, x] of [[me, tid], [t, uid]]) for (const k of ['friends', 'incoming', 'outgoing']) a[k] = without(a[k], x); };
    if (b.op === 'add') {
      if (me.blocked.includes(tid) || t.blocked.includes(uid)) fail('Não foi possível enviar o pedido');
      if (me.friends.includes(tid)) fail('Vocês já são amigos');
      if (me.incoming.includes(tid)) { clear(); me.friends.push(tid); t.friends.push(uid); }
      else { me.outgoing = add(me.outgoing, tid); t.incoming = add(t.incoming, uid); toUsers([tid], 'notice', `${me.display} quer ser seu amigo`); }
    } else if (b.op === 'remove') clear();
    else if (b.op === 'block') { clear(); me.blocked = add(me.blocked, tid); }
    else if (b.op === 'unblock') me.blocked = without(me.blocked, tid);
    else fail('Operação inválida');
    sync([uid, tid]);
  },
  history(uid, b) {
    const c = channel(b.channel, uid); let list = db.messages[c.id] || [];
    if (b.pinned) return { messages: list.filter(m => m.pinned) };
    if (b.search) { const q = str(b.search, 100).toLowerCase(); return { messages: list.filter(m => m.text.toLowerCase().includes(q)).slice(-100) }; }
    if (b.before) { const i = list.findIndex(m => m.id === b.before); list = list.slice(0, Math.max(i, 0)); }
    return { messages: list.slice(-50), more: list.length > 50 };
  },
  send(uid, b) {
    const c = channel(b.channel, uid); canSpeak(c, uid);
    const files = (Array.isArray(b.files) ? b.files.slice(0, 10) : []).map(u => { fileUrl(u); const f = db.files[u.slice(7)]; return { url: u, name: f.name, type: f.type, size: f.size }; });
    const text = str(b.text || '', 20000, files.length ? 0 : 1);
    if (b.reply) message(c, b.reply);
    post(c, { id: id(), channel: c.id, user: uid, text, files, reply: b.reply || null, at: Date.now(), reactions: {} });
  },
  edit(uid, b) {
    const c = channel(b.channel, uid), m = message(c, b.id);
    if (m.user !== uid || m.system) fail('Não permitido', 403);
    m.text = str(b.text, 20000); m.edited = true; toUsers(audience(c), 'update', m);
  },
  delete(uid, b) {
    const c = channel(b.channel, uid), m = message(c, b.id);
    if (m.user !== uid && !(c.server && isAdmin(db.servers[c.server], uid))) fail('Não permitido', 403);
    db.messages[c.id] = db.messages[c.id].filter(x => x !== m); toUsers(audience(c), 'remove', { channel: c.id, id: m.id });
  },
  pin(uid, b) {
    const c = channel(b.channel, uid), m = message(c, b.id);
    if (c.server) server(c.server, uid, true);
    m.pinned = !m.pinned; toUsers(audience(c), 'update', m);
  },
  react(uid, b) {
    const c = channel(b.channel, uid), m = message(c, b.id); canSpeak(c, uid);
    const e = str(b.emoji, 34);
    if (e in Object.prototype) fail('Emoji inválido');
    const list = has(m.reactions, e) ? m.reactions[e] : [];
    if (!list.length && Object.keys(m.reactions).length >= 30) fail('Muitas reações');
    const next = list.includes(uid) ? without(list, uid) : [...list, uid];
    if (next.length) m.reactions[e] = next; else delete m.reactions[e];
    toUsers(audience(c), 'update', m);
  },
  read(uid, b) { const c = channel(b.channel, uid); db.users[uid].read[c.id] = Date.now(); },
  typing(uid, b) { const c = channel(b.channel, uid); canSpeak(c, uid); toUsers(without(audience(c), uid), 'typing', { channel: c.id, user: uid }); },
  voiceJoin(uid, b, ctx) {
    const c = channel(b.channel, uid); canSpeak(c, uid);
    const me = ctx.conn();
    for (const x of conns.values()) if (x.uid === uid) leaveVoice(x); // uma chamada por conta
    const peers = voiceState(c.id);
    if (peers.length >= 25) fail('Sala cheia');
    me.voice = c.id; voiceChanged(c.id);
    if (c.type === 'dm' && !peers.length) toUsers(without(c.members, uid), 'ring', { channel: c.id, user: uid });
    return { peers };
  },
  voiceState(uid, b, ctx) { const me = ctx.conn(); me.muted = !!b.muted; me.video = !!b.video; me.screen = !!b.screen; if (me.voice) voiceChanged(me.voice); },
  voiceLeave(uid, b, ctx) { leaveVoice(ctx.conn()); },
  signal(uid, b, ctx) {
    const me = ctx.conn(), other = conns.get(b.to);
    if (!me.voice || !other || other.voice !== me.voice) return;
    send(other, 'signal', { from: ctx.connId, data: b.data });
  },
};

/* ---------- HTTP ---------- */
const hits = new Map();
function limit(key, max, ms) { const now = Date.now(); const h = (hits.get(key) || []).filter(t => now - t < ms); if (h.length >= max) fail('Muitas tentativas, aguarde um pouco', 429); h.push(now); hits.set(key, h); }
const body = (req, max) => new Promise((ok, no) => {
  let n = 0; const parts = [];
  req.on('data', d => { n += d.length; if (n > max) { no(Object.assign(new Error('Arquivo grande demais'), { code: 413 })); req.removeAllListeners('data'); req.resume(); } else parts.push(d); });
  req.on('end', () => ok(Buffer.concat(parts))); req.on('error', no);
});
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o)); };
const session = t => { const h = tok(t || ''); if (!has(db.sessions, h)) fail('Entre novamente', 401); return [db.sessions[h], h]; };
const SAFE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'video/mp4', 'video/webm', 'video/quicktime', 'audio/mpeg', 'audio/mp4', 'audio/ogg', 'audio/webm', 'audio/wav'];
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };

function serveFile(req, res, fid) {
  const f = get(db.files, fid), p = path.join(FILES, fid), size = fs.statSync(p).size;
  const inline = SAFE.includes(f.type);
  const h = { 'content-type': inline ? f.type : 'application/octet-stream', 'x-content-type-options': 'nosniff', 'accept-ranges': 'bytes', 'cache-control': 'private, max-age=31536000', 'content-security-policy': "default-src 'none'; sandbox" };
  if (!inline) h['content-disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(f.name).replace(/'/g, '%27')}`;
  const r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  let start = 0, end = size - 1, code = 200;
  if (r && (r[1] || r[2])) {
    if (r[1]) { start = +r[1]; if (r[2]) end = Math.min(+r[2], end); } else start = Math.max(size - +r[2], 0);
    if (start > end) { res.writeHead(416); return res.end(); }
    code = 206; h['content-range'] = `bytes ${start}-${end}/${size}`;
  }
  h['content-length'] = size ? end - start + 1 : 0; res.writeHead(code, h);
  if (!size) return res.end();
  fs.createReadStream(p, { start, end }).pipe(res);
}

const app = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    const ip = (process.env.TRUST_PROXY && req.headers['x-forwarded-for']?.split(',').pop().trim()) || req.socket.remoteAddress;
    if (req.method === 'GET' && p === '/api/events') {
      const [uid] = session(url.searchParams.get('token'));
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', 'x-accel-buffering': 'no' });
      const cid = id(), c = { uid, res, voice: null };
      conns.set(cid, c);
      const ice = [{ urls: 'stun:stun.l.google.com:19302' }];
      if (process.env.TURN_URL) ice.push({ urls: process.env.TURN_URL.split(','), username: process.env.TURN_USER, credential: process.env.TURN_PASS });
      send(c, 'hello', { conn: cid, ice }); send(c, 'state', snapshot(uid)); presence(uid);
      res.on('close', () => { leaveVoice(c); conns.delete(cid); presence(uid); });
      return;
    }
    if (req.method === 'POST' && (p === '/api/register' || p === '/api/login')) {
      limit('auth' + ip, 30, 600000);
      const b = JSON.parse(await body(req, 4096));
      const field = (v, min, max, msg) => { v = typeof v === 'string' ? v.trim() : ''; if (v.length < min || v.length > max) fail(msg); return v; };
      const name = field(b.name, 3, 20, 'O usuário precisa ter de 3 a 20 caracteres').toLowerCase();
      const pass = field(b.password, 6, 100, 'A senha precisa ter de 6 a 100 caracteres');
      let uid = Object.keys(db.users).find(k => db.users[k].name === name);
      if (p === '/api/register') {
        if (!/^[a-z0-9_.]+$/.test(name)) fail('Usuário: letras, números, ponto e _');
        if (uid) fail('Esse usuário já existe');
        uid = id(); const salt = crypto.randomBytes(16).toString('hex');
        db.users[uid] = { name, display: name, salt, hash: hash(pass, salt), avatar: '', banner: '', color: '#0f9d76', bio: '', status: '', presence: 'online', friends: [], incoming: [], outgoing: [], blocked: [], read: {} };
      } else if (!uid || hash(pass, db.users[uid].salt) !== db.users[uid].hash) fail('Usuário ou senha incorretos', 401);
      const token = crypto.randomBytes(32).toString('hex'); db.sessions[tok(token)] = uid; save();
      return json(res, 200, { token });
    }
    if (req.method === 'POST' && p.startsWith('/api/')) {
      const [uid, sess] = session((req.headers.authorization || '').slice(7));
      const name = p.slice(5);
      if (name === 'logout') { delete db.sessions[sess]; save(); return json(res, 200, {}); }
      if (name === 'upload') {
        limit('up' + uid, 30, 60000);
        const data = await body(req, MAX_UPLOAD);
        let fname = 'arquivo'; try { fname = decodeURIComponent(req.headers['x-name'] || '').slice(0, 120) || fname; } catch {}
        const fid = id(); fs.writeFileSync(path.join(FILES, fid), data);
        db.files[fid] = { name: fname, type: String(req.headers['content-type'] || '').split(';')[0], size: data.length, user: uid }; save();
        return json(res, 200, { url: '/files/' + fid });
      }
      const fn = has(actions, name) ? actions[name] : fail('Ação desconhecida', 404);
      if (name !== 'signal') limit('api' + uid, 300, 60000);
      const b = JSON.parse((await body(req, 200000)).toString() || '{}');
      const connId = req.headers['x-conn'];
      const ctx = { session: sess, connId, conn: () => { const c = conns.get(connId); if (!c || c.uid !== uid) fail('Reconectando, tente de novo', 409); return c; } };
      const out = fn(uid, b, ctx) || {};
      if (name !== 'typing' && name !== 'signal') save();
      return json(res, 200, out);
    }
    if (req.method !== 'GET') fail('Método inválido', 405);
    if (p.startsWith('/files/')) return serveFile(req, res, p.slice(7));
    const file = path.join(PUB, p === '/' ? 'index.html' : path.basename(p));
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) fail('Não encontrado', 404);
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    fs.createReadStream(file).pipe(res);
  } catch (e) {
    if (!res.headersSent) json(res, typeof e.code === 'number' ? e.code : e instanceof SyntaxError ? 400 : 500, { error: typeof e.code === 'number' ? e.message : 'Erro no pedido' });
    if (typeof e.code !== 'number' && !(e instanceof SyntaxError)) console.error(e);
  }
});
setInterval(() => { for (const c of conns.values()) c.res.write(': ping\n\n'); }, 20000).unref();
app.listen(PORT, () => console.log(`Roda no ar: http://localhost:${PORT}`));
