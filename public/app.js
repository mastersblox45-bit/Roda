'use strict';
const $ = s => document.querySelector(s);
function h(tag, attrs, ...kids) {
  const el = document.createElement(tag.match(/^[a-z0-9]*/i)[0] || 'div');
  for (const [, mark, name] of tag.matchAll(/([.#])([\w-]+)/g)) if (mark === '#') el.id = name; else el.classList.add(name);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el[k] = v; else if (k === 'class') el.className += ' ' + v; else if (k in el && k !== 'list') el[k] = v; else el.setAttribute(k, v);
  }
  el.append(...kids.flat(Infinity).filter(x => x !== null && x !== undefined && x !== false));
  return el;
}
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} } };
let token = store.get('token'), S = null, conn = null, ice = [], es = null;
let view = { server: null, channel: null }, msgs = [], more = false, reply = null, editing = null, pending = [], typing = {}, draft = {};
const QUICK = ['👍', '❤️', '😂', '🔥', '😮', '😢', '🎉', '👀'];
const EMOJIS = '😀 😁 😂 🤣 😊 😍 🥰 😘 😎 🤓 🤔 🤨 😐 🙄 😏 😴 😭 😢 😡 🤯 😱 🥳 🤡 💀 👻 👽 🤖 💩 👍 👎 👏 🙌 🙏 🤝 💪 👀 ❤️ 🧡 💛 💚 💙 💜 🖤 💔 💯 🔥 ✨ 🎉 🎊 🎁 🏆 ⚽ 🎮 🎵 🍕 🍔 🍟 🍫 ☕ 🐶 🐱 🚀 ✅ ❌'.split(' ');

function toast(t) { const el = $('#toast'); el.textContent = t; el.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => el.hidden = true, 3500); }
async function api(name, data = {}) {
  const r = await fetch('/api/' + name, { method: 'POST', headers: { authorization: 'Bearer ' + token, 'x-conn': conn || '' }, body: JSON.stringify(data) }).catch(() => null);
  const j = r && await r.json().catch(() => null);
  if (!r || !r.ok) { const m = j?.error || 'Sem conexão'; if (r?.status === 401 && name !== 'login') logout(); toast(m); throw new Error(m); }
  return j;
}
async function upload(file) {
  const r = await fetch('/api/upload', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': file.type || 'application/octet-stream', 'x-name': encodeURIComponent(file.name) }, body: file });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { toast(j.error || 'Falha no envio'); throw new Error('upload'); }
  return j.url;
}
const pick = (accept, multiple) => new Promise(ok => { const i = h('input', { type: 'file', accept, multiple, onchange: () => ok([...i.files]) }); i.click(); });

/* ---------- conexão ---------- */
function connect() {
  es?.close();
  es = new EventSource('/api/events?token=' + token);
  es.onmessage = e => { const { type, data } = JSON.parse(e.data); on[type]?.(data); };
  es.onerror = () => { if (call) { endCall(true); toast('Conexão perdida, chamada encerrada'); } if (es.readyState === 2) fetch('/api/read', { method: 'POST', headers: { authorization: 'Bearer ' + token } }).then(r => r.status === 401 ? logout() : setTimeout(connect, 3000)).catch(() => setTimeout(connect, 3000)); };
}
const on = {
  hello(d) { conn = d.conn; ice = d.ice; },
  state(d) {
    const first = !S; S = d;
    if (view.server && !server()) view = { server: null, channel: null };
    if (view.channel && !chan()) { view.channel = null; }
    if (call && !S.channels.some(c => c.id === call.channel)) endCall(true);
    if (first) {
      const code = new URLSearchParams(location.search).get('convite');
      if (code) { history.replaceState(null, '', '/'); api('serverJoin', { code }).then(r => { view.server = r.server; render(); }); }
    } else if (view.channel) loadMessages();
    render(); renderCall();
  },
  user(u) { if (!S) return; S.users[u.id] = u; if (u.id === S.me.id) Object.assign(S.me, { ...u, presence: S.me.presence }); render(); },
  message(m) {
    if (!S) return;
    const c = S.channels.find(x => x.id === m.channel); if (!c) return;
    c.last = m.at; delete typing[m.user];
    const here = view.channel === m.channel && !document.hidden;
    if (view.channel === m.channel) { msgs.push(m); paint(true); }
    if (here) markRead(m.channel);
    else if (m.user !== S.me.id && !S.me.blocked.includes(m.user) && (c.type === 'dm' || mentions(m))) notify(S.users[m.user]?.display || 'Nova mensagem', m.text || '📎 Anexo');
    if (!view.channel) render();
  },
  update(m) { const i = msgs.findIndex(x => x.id === m.id); if (i >= 0) { msgs[i] = m; paint(); } },
  remove(d) { msgs = msgs.filter(x => x.id !== d.id); if (view.channel === d.channel) paint(); },
  typing(d) { if (d.channel !== view.channel) return; typing[d.user] = Date.now() + 4000; showTyping(); setTimeout(showTyping, 4100); },
  voice(d) { if (!S) return; S.voice[d.channel] = d.peers; if (call?.channel === d.channel) syncPeers(d.peers); if (!view.channel) render(); renderCall(); },
  signal(d) { onSignal(d); },
  ring(d) {
    if (S.me.blocked.includes(d.user) || call) return;
    const name = S.users[d.user]?.display || 'Alguém';
    notify('Chamada recebida', name); navigator.vibrate?.([400, 200, 400, 200, 400]);
    sheet(h('h2', null, `📞 ${name} está ligando`), h('button.btn', { onclick: () => { closeSheet(); joinCall(d.channel); } }, 'Atender'), h('button.btn.red', { onclick: closeSheet }, 'Ignorar'));
  },
  notice(t) { notify('Roda', t); },
};
function notify(title, body) {
  toast(`${title}: ${body}`.slice(0, 120));
  if (document.hidden && self.Notification?.permission === 'granted' && S.me.presence !== 'dnd')
    navigator.serviceWorker?.ready.then(r => r.showNotification(title, { body, icon: '/icon.svg' }));
}

/* ---------- auxiliares ---------- */
const server = () => S.servers.find(g => g.id === view.server);
const chan = () => S.channels.find(c => c.id === view.channel);
const admin = g => g && (g.owner === S.me.id || g.admins.includes(S.me.id));
const user = id => S.users[id] || { id, display: 'Usuário', name: '?', color: '#567', presence: 'offline' };
const other = c => c.members.find(m => m !== S.me.id) || S.me.id;
const title = c => c.type === 'dm' ? (c.name || user(other(c)).display) : c.name;
const unread = c => c.last > (S.me.read[c.id] || 0);
const mentions = m => new RegExp(`(^|\\s)@(${S.me.name.replace(/\./g, '\\.')}|todos)(?![a-z0-9_])`, 'i').test(m.text);
function markRead(id) { S.me.read[id] = Date.now(); api('read', { channel: id }).catch(() => {}); }
// pos = [x %, y %, zoom]; o recorte é só visual, então GIF continua animado
const framing = ([x, y, z] = [50, 50, 1]) => `object-position:${x}% ${y}%;transform-origin:${x}% ${y}%;transform:scale(${z})`;
const picture = (url, pos) => h('img', { src: url, alt: '', draggable: false, style: framing(pos) });
const bannerEl = u => h('div.banner', { style: `background:${u.color}` }, u.banner ? picture(u.banner, u.bannerPos) : null);
function avatar(u, dot, size = 40) {
  return h('div.av', { style: `--avatar-color:${u.color};background:${u.color};width:${size}px;height:${size}px` }, u.avatar ? h('span.clip', null, picture(u.avatar, u.avatarPos)) : (u.display[0] || '?').toUpperCase(), dot && h('span.dot', { class: u.presence }));
}

/* ---------- folhas (menus) ---------- */
function sheet(...kids) { const s = $('#sheet'); s.replaceChildren(h('div', null, kids)); s.hidden = false; s.onclick = e => { if (e.target === s) closeSheet(); }; }
function closeSheet() { $('#sheet').hidden = true; }
const item = (label, fn) => h('button.row', { onclick: () => { closeSheet(); fn(); } }, label);
function form(heading, fields, label, fn) {
  const inputs = fields.map(f => h('input', { placeholder: f.p, value: f.v || '', type: f.t || 'text', maxLength: f.max || 200 }));
  sheet(h('h2', null, heading), inputs, h('button.btn', { onclick: async () => { await fn(...inputs.map(i => i.value)); closeSheet(); } }, label));
}
const confirmSheet = (text, fn) => sheet(h('h2', null, text), h('button.btn.red', { onclick: () => { closeSheet(); fn(); } }, 'Confirmar'), h('button.btn.alt', { onclick: closeSheet }, 'Cancelar'));

/* ---------- telas ---------- */
function render() {
  if (!token) return renderAuth();
  if (!S) return $('#app').replaceChildren(h('p.auth', null, 'Conectando…'));
  if (view.channel) { if ($('#app').dataset.ch !== view.channel) renderChat(); else updateHeader(); }
  else renderHome();
}
let authMode = 'login';
function renderAuth() {
  const signup = authMode === 'register';
  const name = h('input', { placeholder: 'Usuário', autocapitalize: 'none', autocomplete: 'username', maxLength: 20 });
  const pass = h('input', { placeholder: 'Senha', type: 'password', autocomplete: signup ? 'new-password' : 'current-password', maxLength: 100 });
  const again = signup && h('input', { placeholder: 'Repita a senha', type: 'password', autocomplete: 'new-password', maxLength: 100 });
  const error = h('p.error', { role: 'alert' });
  const button = h('button.btn', { type: 'submit' }, signup ? 'Criar minha conta' : 'Entrar');
  const tab = (mode, label) => h('button', { type: 'button', class: authMode === mode ? 'on' : '', onclick: () => { authMode = mode; renderAuth(); } }, label);
  const go = async e => {
    e.preventDefault();
    const user = name.value.trim().toLowerCase();
    const problem = !user ? 'Digite o usuário' : !pass.value ? 'Digite a senha' : !signup ? ''
      : user.length < 3 ? 'O usuário precisa ter pelo menos 3 caracteres'
      : !/^[a-z0-9_.]+$/.test(user) ? 'O usuário não pode ter espaço nem acento'
      : pass.value.trim().length < 6 ? 'A senha precisa ter pelo menos 6 caracteres'
      : pass.value !== again.value ? 'As senhas não são iguais' : '';
    error.textContent = problem; if (problem) return;
    button.disabled = true; button.textContent = 'Aguarde…';
    try {
      const r = await api(authMode, { name: user, password: pass.value });
      token = r.token; store.set('token', token); authMode = 'login'; view.tab = 'home';
      self.Notification?.requestPermission?.(); connect(); render();
    } catch (err) { error.textContent = err.message; button.disabled = false; button.textContent = signup ? 'Criar minha conta' : 'Entrar'; }
  };
  $('#app').dataset.ch = '';
  $('#app').replaceChildren(h('form.auth.col', { onsubmit: go, noValidate: true }, h('img', { src: '/icon.svg', alt: '' }), h('h1', null, 'Roda'),
    h('div.tabs', null, tab('login', 'Entrar'), tab('register', 'Criar conta')),
    name, signup && h('p.mu', null, '3 a 20 caracteres: letras sem acento, números, ponto ou _'),
    pass, signup && h('p.mu', null, 'Pelo menos 6 caracteres'), again, error, button));
}
function logout() { api('logout').catch(() => {}); token = null; S = null; view = { server: null, channel: null }; store.set('token', null); es?.close(); endCall(true); closeSheet(); render(); }
function openById(id, tries = 50) {
  const c = S?.channels.find(x => x.id === id);
  if (c) openChannel(c); else if (tries) setTimeout(() => openById(id, tries - 1), 100);
}
function openChannel(c) {
  view.channel = c.id; msgs = []; reply = editing = null; pending = []; typing = {};
  history.pushState({ c: c.id }, ''); render(); loadMessages(); markRead(c.id);
}
window.onpopstate = () => { closeSheet(); view.channel = null; if (S) render(); };
async function loadMessages() { const id = view.channel; const r = await api('history', { channel: id }); if (view.channel !== id) return; msgs = r.messages; more = r.more; paint(true); }

const nav = () => h('nav.tabs.bottom', null, [['home', '💬 Início'], ['me', '👤 Perfil']].map(([t, label]) =>
  h('button', { class: (view.tab || 'home') === t ? 'on' : '', onclick: () => { view.tab = t; render(); } }, label)));
const IMAGES = 'image/png,image/jpeg,image/gif,image/webp';
async function changeImage(key) {
  const [f] = await pick(IMAGES); if (!f) return;
  if (!IMAGES.split(',').includes(f.type)) return toast('Use uma imagem PNG, JPG, GIF ou WebP');
  toast('Enviando imagem…');
  adjust(key, await upload(f));
}
function adjust(key, url, pos) {
  let [x, y, z] = pos || [50, 50, 1], last = null;
  const img = picture(url, [x, y, z]);
  const apply = () => img.style.cssText = framing([x, y, z]);
  const clamp = v => Math.min(100, Math.max(0, v));
  const frame = h('div.crop', { class: key,
    onpointerdown: e => { e.preventDefault(); frame.setPointerCapture(e.pointerId); last = e; },
    onpointermove: e => {
      if (!last || e.pointerId !== last.pointerId || !img.naturalWidth) return;
      const W = frame.clientWidth, H = frame.clientHeight, k = Math.max(W / img.naturalWidth, H / img.naturalHeight);
      const spareX = img.naturalWidth * k * z - W, spareY = img.naturalHeight * k * z - H;
      if (spareX > 1) x = clamp(x - (e.clientX - last.clientX) * 100 / spareX);
      if (spareY > 1) y = clamp(y - (e.clientY - last.clientY) * 100 / spareY);
      last = e; apply();
    },
    onpointerup: () => last = null, onpointercancel: () => last = null }, img);
  const zoom = h('input', { type: 'range', min: 1, max: 4, step: 0.05, value: z, 'aria-label': 'Zoom', oninput: () => { z = +zoom.value; apply(); } });
  sheet(h('h2', null, key === 'avatar' ? 'Ajustar foto' : 'Ajustar banner'), h('p.mu', null, 'Arraste a imagem e use o zoom.'), frame, zoom,
    h('button.btn', { onclick: async () => { await api('profile', { [key]: url, [key + 'Pos']: [x, y, z] }); closeSheet(); toast('Salvo'); } }, 'Salvar'),
    h('button.btn.alt', { onclick: closeSheet }, 'Cancelar'));
}
function renderProfile() {
  const me = S.me, old = $('.profile')?.scrollTop;
  const btn = (label, fn) => h('button.btn.alt', { onclick: fn }, label);
  const image = (key, label) => h('div.line', null, btn(`Trocar ${label}`, () => changeImage(key)),
    me[key] && btn('Ajustar corte', () => adjust(key, me[key], me[key + 'Pos'])),
    me[key] && btn('Remover', () => confirmSheet(`Remover ${label}?`, () => api('profile', { [key]: '' }))));
  $('#app').replaceChildren(h('div.profile.col', null, bannerEl(me),
    h('div.line', null, avatar(me, true, 88), h('div.grow', null, h('h2.cut', null, me.display), h('div.mu', null, '@' + me.name))),
    me.status && h('p', null, me.status), me.bio && h('p.mu', null, me.bio),
    image('avatar', 'foto'), image('banner', 'banner'),
    h('p.mu', null, 'GIF animado funciona na foto e no banner.'),
    h('button.btn', { onclick: meSheet }, '✏️ Editar perfil e conta')), nav());
  if (old) $('.profile').scrollTop = old;
}

function renderHome() {
  $('#app').dataset.ch = '';
  if (view.tab === 'me') return renderProfile();
  const g = server(), oldScroll = $('.list')?.scrollTop;
  const rail = h('nav.rail', null,
    h('button', { class: !g ? 'on' : '', title: 'Mensagens', onclick: () => { view.server = null; render(); } }, '💬'),
    S.servers.map(s => h('button', { class: s.id === view.server ? 'on' : '', title: s.name, onclick: () => { view.server = s.id; render(); } }, s.icon ? h('img', { src: s.icon, alt: s.name }) : s.name.slice(0, 2))),
    h('button', { title: 'Novo servidor', onclick: serverSheet }, '➕'));
  const chRow = c => {
    const inVoice = S.voice[c.id] || [];
    return [h('button.row', { class: unread(c) && c.type !== 'voice' ? 'new' : '', onclick: () => c.type === 'voice' ? joinCall(c.id) : openChannel(c), oncontextmenu: e => { e.preventDefault(); channelSheet(c); } },
      c.type === 'voice' ? '🔊' : '#', h('span.grow.cut', null, c.name)),
    inVoice.map(p => h('div.row.mu', { style: 'padding-left:34px;min-height:32px' }, avatar(user(p.user), false, 24), user(p.user).display, p.muted ? ' 🔇' : '', p.screen ? ' 🖥️' : p.video ? ' 📹' : ''))];
  };
  let body, head;
  if (g) {
    const mine = S.channels.filter(c => c.server === g.id);
    head = h('header', null, h('h2.grow.cut', null, g.name), h('button.icon', { title: 'Membros', onclick: () => membersSheet(g) }, '👥'), h('button.icon', { title: 'Ajustes', onclick: () => serverMenu(g) }, '⚙️'));
    body = ['text', 'voice'].map(t => [h('h3', null, t === 'text' ? 'Texto' : 'Voz', admin(g) && h('button', { onclick: () => form('Novo canal', [{ p: 'Nome', max: 40 }], 'Criar', name => api('channelCreate', { server: g.id, type: t, name })) }, '+')), mine.filter(c => c.type === t).map(chRow)]);
  } else {
    const dms = S.channels.filter(c => c.type === 'dm').sort((a, b) => b.last - a.last);
    head = h('header', null, h('h2.grow', null, 'Mensagens'), h('button.icon', { title: 'Novo grupo', onclick: groupSheet }, '✏️'));
    body = [
      h('button.row', { class: S.me.incoming.length ? 'new' : '', onclick: friendsSheet }, '🤝', h('span.grow', null, `Amigos${S.me.incoming.length ? ` (${S.me.incoming.length} pedidos)` : ''}`)),
      h('h3', null, 'Conversas'),
      dms.map(c => { const u = c.group ? { display: c.name, color: '#b7791f' } : user(other(c)); return h('button.row', { class: unread(c) ? 'new' : '', onclick: () => openChannel(c) }, avatar(u, !c.group), h('div.grow', null, h('div.cut', null, title(c)), h('div.mu.cut', null, (S.voice[c.id] || []).length ? '📞 em chamada' : u.status || ''))); }),
      !dms.length && h('p.mu', { style: 'padding:10px' }, 'Adicione um amigo para começar a conversar.')];
  }
  $('#app').replaceChildren(h('div.home', null, rail, h('section.side', null, head, h('div.list', null, body),
    h('button.row', { onclick: () => { view.tab = 'me'; render(); } }, avatar(S.me, false), h('div.grow', null, h('div.cut', null, S.me.display), h('div.mu.cut', null, '@' + S.me.name)), '⚙️'))), nav());
  if (oldScroll) $('.list').scrollTop = oldScroll;
}

function updateHeader() {
  const c = chan(); if (!c) return;
  $('#head').replaceChildren(
    h('button.icon', { title: 'Voltar', onclick: () => history.back() }, '←'),
    h('div.grow', { onclick: () => c.type === 'dm' && !c.group ? profileSheet(other(c)) : channelSheet(c) }, h('b.cut', { style: 'display:block' }, (c.type === 'text' ? '# ' : '') + title(c)), c.topic ? h('div.mu.cut', null, c.topic) : null),
    h('button.icon', { title: 'Chamada', onclick: () => joinCall(c.id) }, '📞'),
    h('button.icon', { title: 'Vídeo', onclick: () => joinCall(c.id, true) }, '📹'),
    h('button.icon', { title: 'Mais', onclick: () => channelSheet(c) }, '⋮'));
}
function renderChat() {
  const input = h('textarea#input', { rows: 1, placeholder: 'Mensagem', value: draft[view.channel] || '' });
  let lastTyping = 0;
  input.oninput = () => {
    input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px';
    if (!editing) draft[view.channel] = input.value;
    if (input.value && Date.now() - lastTyping > 3000) { lastTyping = Date.now(); api('typing', { channel: view.channel }).catch(() => {}); }
  };
  $('#app').dataset.ch = view.channel;
  $('#app').replaceChildren(h('header#head'), h('div.msgs#msgs'), h('div.bar#typing'), h('div#context'),
    h('div.composer', null,
      h('button.icon', { title: 'Anexar arquivo', onclick: attach }, '📎'),
      h('button.icon.gif-open', { title: 'Enviar GIF', onclick: sendGif }, 'GIF'),
      h('button.icon#mic', { title: 'Gravar áudio', onclick: record }, '🎙️'),
      h('div.grow', null, input),
      h('button.icon', { title: 'Emoji', onclick: () => emojiSheet(e => { input.value += e; input.oninput(); }) }, '😊'),
      h('button.icon.send-button', { title: 'Enviar', 'aria-label': 'Enviar mensagem', onpointerdown: e => e.preventDefault(), onclick: submit }, '➤')));
  updateHeader(); paint(true); context();
}
function context() {
  const el = $('#context'); if (!el) return;
  const bar = (text, fn) => h('div.bar', null, h('span.cut', null, text), h('button', { onclick: () => { fn(); context(); } }, '✕'));
  el.replaceChildren(...[reply && bar(`Respondendo a ${user(reply.user).display}`, () => reply = null),
    editing && bar('Editando mensagem', () => { editing = null; $('#input').value = draft[view.channel] || ''; }),
    ...pending.map(p => bar('📎 ' + p.name, () => pending = pending.filter(x => x !== p)))].filter(Boolean));
}
async function attach() {
  for (const f of await pick('', true)) { toast('Enviando ' + f.name); const url = await upload(f); pending.push({ url, name: f.name }); context(); }
}
let recorder = null;
async function record() {
  if (recorder) return recorder.stop();
  const stream = await navigator.mediaDevices?.getUserMedia({ audio: true }).catch(() => null);
  if (!stream) return toast('Microfone indisponível (precisa de HTTPS e permissão)');
  const chunks = [], channel = view.channel;
  recorder = new MediaRecorder(stream);
  recorder.ondataavailable = e => chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach(t => t.stop());
    const type = recorder.mimeType.split(';')[0]; recorder = null; if ($('#mic')) $('#mic').textContent = '🎙️';
    const url = await upload(new File(chunks, 'audio.' + (type.includes('mp4') ? 'm4a' : 'webm'), { type: type.includes('mp4') ? 'audio/mp4' : 'audio/webm' }));
    await api('send', { channel, files: [url] });
  };
  recorder.start(); $('#mic').textContent = '⏹️'; toast('Gravando… toque de novo para enviar');
}
async function submit() {
  const input = $('#input'), text = input.value.trim(), channel = view.channel;
  if (editing) { if (!text) return; await api('edit', { channel, id: editing.id, text }); editing = null; input.value = draft[channel] || ''; return context(); }
  if (!text && !pending.length) return;
  const sent = { channel, text, files: pending.map(p => p.url), reply: reply?.id };
  input.value = ''; draft[channel] = ''; input.style.height = 'auto';
  try { await api('send', sent); pending = []; reply = null; context(); } catch { input.value = text; draft[channel] = text; }
}
function showTyping() {
  const el = $('#typing'); if (!el) return;
  const names = Object.entries(typing).filter(([, t]) => t > Date.now()).map(([u]) => user(u).display);
  el.textContent = names.length ? `${names.join(', ')} digitando…` : '';
}

/* formatação: ```bloco``` `código` **negrito** *itálico* __sublinhado__ ~~riscado~~ ||spoiler|| links @menções :emoji: */
function format(text) {
  const g = server(), re = /```([\s\S]+?)```|`([^`\n]+)`|\*\*([^\n]+?)\*\*|__([^\n]+?)__|~~([^\n]+?)~~|\|\|([\s\S]+?)\|\||\*([^*\n]+)\*|(https?:\/\/[^\s<]+)|(@[a-z0-9_.]+)|:([a-z0-9_]{2,30}):/gi;
  const out = []; let last = 0, m;
  while ((m = re.exec(text))) {
    out.push(text.slice(last, m.index)); last = re.lastIndex;
    const [all, block, code, b, u, s, sp, i, link, at, emo] = m;
    if (block) out.push(h('pre', null, block));
    else if (code) out.push(h('code', null, code));
    else if (b) out.push(h('b', null, b));
    else if (u) out.push(h('u', null, u));
    else if (s) out.push(h('s', null, s));
    else if (sp) out.push(h('span.spoiler', { onclick: e => e.target.classList.toggle('show') }, sp));
    else if (i) out.push(h('i', null, i));
    else if (link) out.push(h('a', { href: link, target: '_blank', rel: 'noopener noreferrer' }, link));
    else if (at) out.push(h('b', { style: 'color:var(--am)' }, at));
    else out.push(emoji(':' + emo + ':', g));
  }
  out.push(text.slice(last)); return out;
}
function emoji(e, g) {
  const name = /^:(.+):$/.exec(e)?.[1];
  // emojis próprios funcionam em qualquer conversa
  const src = name && [g, ...S.servers].find(s => s && Object.hasOwn(s.emojis, name))?.emojis[name];
  return src ? h('img.emo', { src, alt: e, title: e }) : e;
}
function attachment(f) {
  if (/^image\/(png|jpe?g|gif|webp)$/.test(f.type)) return h('img.att', { src: f.url, alt: f.name, onclick: () => window.open(f.url) });
  if (f.type.startsWith('video/')) return h('video', { src: f.url, controls: true, playsInline: true, preload: 'metadata' });
  if (f.type.startsWith('audio/')) {
    const audio = h('audio', { src: f.url, preload: 'metadata' });
    const play = h('button.audio-play', { 'aria-label': 'Reproduzir áudio', onclick: () => audio.paused ? audio.play() : audio.pause() }, '▶');
    const time = h('span.audio-time', null, '0:00');
    const bars = h('div.waveform', null, Array.from({length:32}, (_,i) => h('i', {style:`--h:${18 + ((i*17)%29)}px`})));
    audio.ontimeupdate = () => { time.textContent = `${Math.floor(audio.currentTime/60)}:${String(Math.floor(audio.currentTime%60)).padStart(2,'0')}`; };
    audio.onplay = () => { play.textContent = 'Ⅱ'; play.classList.add('playing'); }; audio.onpause = () => { play.textContent = '▶'; play.classList.remove('playing'); };
    return h('div.audio-card', null, play, h('div.audio-main', null, bars, h('div.audio-meta', null, time, h('span', null, 'Mensagem de voz'))), h('button.audio-more', {title:'Opções de áudio', onclick:()=>audio.controls=!audio.controls}, '⋮'), audio);
  }
  return h('div', null, h('a', { href: f.url, download: f.name }, `📄 ${f.name} (${(f.size / 1048576).toFixed(1)} MB)`));
}
function msgEl(m) {
  const u = user(m.user);
  if (S.me.blocked.includes(m.user)) return h('div.msg.mu', null, 'Mensagem de usuário bloqueado');
  let hold;
  const cancel = () => clearTimeout(hold);
  const orig = m.reply && msgs.find(x => x.id === m.reply);
  return h('div.msg', { class: mentions(m) ? 'me-mentioned' : '', oncontextmenu: e => { e.preventDefault(); cancel(); msgSheet(m); }, onpointerdown: () => hold = setTimeout(() => msgSheet(m), 500), onpointerup: cancel, onpointerleave: cancel, onpointercancel: cancel },
    h('div', { onclick: () => profileSheet(m.user) }, avatar(u)),
    h('div.grow', null,
      m.reply && h('div.mu.cut', null, orig ? `↪ ${user(orig.user).display}: ${orig.text || 'anexo'}` : '↪ resposta a mensagem anterior'),
      h('div', null, h('b', { style: `color:${u.color}` }, u.display), h('span.mu', null, '  ' + new Date(m.at).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }), m.pinned ? ' 📌' : '')),
      h('div.body', { class: m.system ? 'mu' : '' }, format(m.text), m.edited && h('span.mu', null, ' (editada)')),
      m.files.map(attachment),
      h('div', null, Object.entries(m.reactions).map(([e, l]) => h('button.react', { class: l.includes(S.me.id) ? 'mine' : '', onclick: () => api('react', { channel: m.channel, id: m.id, emoji: e }) }, emoji(e, server()), String(l.length))))));
}
function paint(bottom) {
  const box = $('#msgs'); if (!box || !S) return;
  const stick = bottom || box.scrollHeight - box.scrollTop - box.clientHeight < 80, top = box.scrollTop;
  box.replaceChildren(...[
    more && h('button.btn.alt', { onclick: async () => { const r = await api('history', { channel: view.channel, before: msgs[0].id }); msgs = [...r.messages, ...msgs]; more = r.more; paint(); } }, 'Carregar anteriores'),
    !msgs.length && h('p.mu', null, 'Nenhuma mensagem ainda. Diga oi!'), ...msgs.map(msgEl)].filter(Boolean));
  box.scrollTop = stick ? box.scrollHeight : top;
  if (stick) box.querySelectorAll('img.att').forEach(i => i.onload = () => box.scrollTop = box.scrollHeight);
}

/* ---------- menus ---------- */
function msgSheet(m) {
  const c = chan(), g = server(), ref = { channel: m.channel, id: m.id };
  sheet(h('div.line', null, QUICK.map(e => h('button.icon', { onclick: () => { closeSheet(); api('react', { ...ref, emoji: e }); } }, e)), h('button.icon', { onclick: () => emojiSheet(e => api('react', { ...ref, emoji: e }), true) }, '➕')),
    item('↪ Responder', () => { reply = m; context(); $('#input').focus(); }),
    item('📋 Copiar texto', () => navigator.clipboard?.writeText(m.text)),
    m.user === S.me.id && !m.system && item('✏️ Editar', () => { editing = m; context(); $('#input').value = m.text; $('#input').focus(); }),
    (c.type === 'dm' || admin(g)) && item(m.pinned ? '📌 Desafixar' : '📌 Fixar', () => api('pin', ref)),
    (m.user === S.me.id || admin(g)) && item('🗑️ Apagar', () => confirmSheet('Apagar mensagem?', () => api('delete', ref))));
}
function emojiSheet(fn, one) {
  const add = e => { fn(e); if (one) closeSheet(); };
  const custom = S.servers.flatMap(g => Object.entries(g.emojis));
  sheet(custom.length && h('div.grid', null, custom.map(([n, src]) => h('button', { onclick: () => add(`:${n}:`) }, h('img.emo', { src, alt: n })))) || null,
    h('div.grid', null, EMOJIS.map(e => h('button', { onclick: () => add(e) }, e))), h('button.btn.alt', { onclick: closeSheet }, 'Pronto'));
}
function results(heading, list) {
  sheet(h('h2', null, heading), list.length ? list.map(m => h('div', null, h('b', null, user(m.user).display), h('span.mu', null, '  ' + new Date(m.at).toLocaleDateString('pt-BR')), h('div', null, format(m.text || '📎')))) : h('p.mu', null, 'Nada encontrado.'));
}
function channelSheet(c) {
  const g = S.servers.find(x => x.id === c.server);
  sheet(h('h2', null, title(c)),
    c.type !== 'voice' && item('🔎 Buscar mensagens', () => form('Buscar', [{ p: 'Palavra' }], 'Buscar', async q => { const r = await api('history', { channel: c.id, search: q }); setTimeout(() => results('Resultados', r.messages)); })),
    c.type !== 'voice' && item('📌 Mensagens fixadas', async () => results('Fixadas', (await api('history', { channel: c.id, pinned: true })).messages)),
    g && item('👥 Membros', () => membersSheet(g)),
    (admin(g) || c.group) && item('✏️ Editar canal', () => form('Editar', [{ p: 'Nome', v: c.name, max: 40 }, { p: 'Tópico', v: c.topic }], 'Salvar', (name, topic) => api('channelEdit', { channel: c.id, name, topic }))),
    (admin(g) || c.group) && item(c.group ? '🚪 Sair do grupo' : '🗑️ Apagar canal', () => confirmSheet(c.group ? 'Sair do grupo?' : 'Apagar o canal?', () => { api('channelDelete', { channel: c.id }); if (view.channel === c.id) history.back(); })));
}
function serverSheet() {
  sheet(h('h2', null, 'Servidores'),
    item('✨ Criar servidor', () => form('Criar servidor', [{ p: 'Nome do servidor', max: 60 }], 'Criar', async name => { view.server = (await api('serverCreate', { name })).server; render(); })),
    item('🔗 Entrar com convite', () => form('Entrar', [{ p: 'Link ou código do convite' }], 'Entrar', async code => { view.server = (await api('serverJoin', { code })).server; render(); })));
}
function serverMenu(g) {
  const link = `${location.origin}/?convite=${g.invite}`;
  const share = () => navigator.share ? navigator.share({ title: g.name, url: link }).catch(() => {}) : navigator.clipboard?.writeText(link).then(() => toast('Link copiado'));
  sheet(h('h2', null, g.name), h('input', { readOnly: true, value: link }), item('📨 Compartilhar convite', share),
    admin(g) && [item('✏️ Nome', () => form('Renomear', [{ p: 'Nome', v: g.name, max: 60 }], 'Salvar', name => api('serverEdit', { server: g.id, name }))),
      item('🖼️ Ícone (GIF liberado)', async () => { const [f] = await pick('image/*'); await api('serverEdit', { server: g.id, icon: await upload(f) }); }),
      item('😜 Emojis próprios', () => emojiAdmin(g)),
      item('🔄 Gerar novo convite', () => api('serverEdit', { server: g.id, newInvite: true })),
      g.banned.length && item('🚫 Banidos', () => sheet(h('h2', null, 'Banidos (toque para liberar)'), g.banned.map(u => item(user(u).display || u, () => api('member', { server: g.id, user: u, op: 'unban' })))))],
    g.owner === S.me.id ? item('🗑️ Apagar servidor', () => confirmSheet('Apagar o servidor?', () => api('serverDelete', { server: g.id }))) : item('🚪 Sair', () => confirmSheet('Sair do servidor?', () => api('serverLeave', { server: g.id }))));
}
function emojiAdmin(g) {
  const name = h('input', { placeholder: 'nome_do_emoji', autocapitalize: 'none' });
  sheet(h('h2', null, 'Emojis'), name, h('button.btn', { onclick: async () => { const [f] = await pick('image/*'); await api('emoji', { server: g.id, name: name.value, url: await upload(f) }); closeSheet(); toast(`Use :${name.value}: nas mensagens`); } }, 'Escolher imagem ou GIF'),
    Object.entries(g.emojis).map(([n, src]) => item([h('img.emo', { src, alt: '' }), `:${n}: (toque para apagar)`], () => api('emoji', { server: g.id, name: n }))));
}
function membersSheet(g) {
  const list = [...g.members].sort((a, b) => (user(a).presence === 'offline') - (user(b).presence === 'offline'));
  sheet(h('h2', null, `Membros (${list.length})`), list.map(id => { const u = user(id); return h('button.row', { onclick: () => profileSheet(id, g) }, avatar(u, true), h('div.grow', null, h('div', null, u.display, g.owner === id ? ' 👑' : g.admins.includes(id) ? ' 🛡️' : ''), h('div.mu.cut', null, u.status))); }));
}
function profileSheet(id, g = server()) {
  const u = user(id), me = id === S.me.id;
  const friend = op => api('friend', { user: id, op });
  const mod = op => api('member', { server: g.id, user: id, op });
  sheet(bannerEl(u),
    h('div.line', null, avatar(u, true, 72), h('div', null, h('h2', null, u.display), h('div.mu', null, '@' + u.name))),
    u.status && h('p', null, u.status), u.bio && h('p.mu', null, u.bio),
    !me && [item('💬 Mensagem', async () => { const r = await api('dm', { users: [id] }); openById(r.channel); }),
      S.me.friends.includes(id) ? item('➖ Remover amigo', () => friend('remove')) : item('➕ Adicionar amigo', () => friend('add')),
      S.me.blocked.includes(id) ? item('Desbloquear', () => friend('unblock')) : item('⛔ Bloquear', () => friend('block'))],
    !me && admin(g) && g.members.includes(id) && g.owner !== id && [g.owner === S.me.id && item(g.admins.includes(id) ? 'Tirar administrador' : '🛡️ Tornar administrador', () => mod('admin')),
      item('👢 Expulsar', () => confirmSheet(`Expulsar ${u.display}?`, () => mod('kick'))), item('🔨 Banir', () => confirmSheet(`Banir ${u.display}?`, () => mod('ban')))]);
}
function friendsSheet() {
  const name = h('input', { placeholder: 'Nome de usuário do amigo', autocapitalize: 'none' });
  const act = (id, op) => { closeSheet(); api('friend', { user: id, op }); };
  const row = (id, ...btns) => h('div.line', null, h('div', { onclick: () => profileSheet(id) }, avatar(user(id), true)), h('div.grow.cut', null, user(id).display), btns);
  const sec = (t, ids, fn) => ids.length ? [h('h3', null, t), ids.map(fn)] : null;
  sheet(h('h2', null, 'Amigos'), name, h('button.btn', { onclick: async () => { await api('friend', { username: name.value, op: 'add' }); closeSheet(); toast('Pedido enviado'); } }, 'Enviar pedido'),
    sec('Pedidos recebidos', S.me.incoming, id => row(id, h('button.btn', { onclick: () => act(id, 'add') }, 'Aceitar'), h('button.btn.alt', { onclick: () => act(id, 'remove') }, 'Recusar'))),
    sec('Enviados', S.me.outgoing, id => row(id, h('button.btn.alt', { onclick: () => act(id, 'remove') }, 'Cancelar'))),
    sec('Seus amigos', S.me.friends, id => row(id, h('button.btn', { onclick: async () => { closeSheet(); const r = await api('dm', { users: [id] }); openById(r.channel); } }, 'Conversar'))),
    sec('Bloqueados', S.me.blocked, id => row(id, h('button.btn.alt', { onclick: () => act(id, 'unblock') }, 'Desbloquear'))));
}
function groupSheet() {
  if (!S.me.friends.length) return friendsSheet();
  const boxes = S.me.friends.map(id => [id, h('input', { type: 'checkbox', style: 'width:22px;height:22px' })]);
  sheet(h('h2', null, 'Nova conversa ou grupo'), boxes.map(([id, box]) => h('label.row', null, box, avatar(user(id)), user(id).display)),
    h('button.btn', { onclick: async () => { const r = await api('dm', { users: boxes.filter(b => b[1].checked).map(b => b[0]) }); closeSheet(); openById(r.channel); } }, 'Abrir'));
}
// o Tenor foi desligado em 2026: o botão GIF envia um GIF guardado no aparelho
async function sendGif() {
  const channel = view.channel;
  const [f] = await pick('image/gif'); if (!f) return;
  if (f.type !== 'image/gif') return toast('Escolha um arquivo GIF');
  toast('Enviando GIF…');
  await api('send', { channel, files: [await upload(f)] });
}
function personalizationSheet() {
  const colors=['#7c6cff','#3977ff','#16b6c5','#19bd79','#ff824d','#ec4899'];
  const chosen=store.get('roda-accent') || '#7c6cff';
  const swatches=h('div.swatches',null,...colors.map(color=>h('button.swatch',{style:`background:${color}`,title:color,'aria-label':`Cor ${color}`,class:color===chosen?'selected':'',onclick:()=>{store.set('roda-accent',color);document.documentElement.style.setProperty('--ac',color);document.documentElement.style.setProperty('--ac-2',color);closeSheet();toast('Cor do Roda atualizada');}})));
  const theme=store.get('roda-theme') || 'dark';
  const themes=h('div.tabs',null,...[['dark','Escuro'],['light','Claro']].map(([v,l])=>h('button',{class:theme===v?'on':'',onclick:()=>{store.set('roda-theme',v);document.documentElement.dataset.theme=v;closeSheet();toast('Tema atualizado');}},l)));
  sheet(h('h2',null,'Personalizar Roda'),h('p.mu',null,'Escolha a identidade visual do seu aplicativo.'),h('b',null,'Cor principal'),swatches,h('b',null,'Aparência'),themes,h('button.btn.alt',{onclick:()=>{store.set('roda-accent',null);store.set('roda-theme',null);document.documentElement.style.removeProperty('--ac');document.documentElement.style.removeProperty('--ac-2');delete document.documentElement.dataset.theme;closeSheet();toast('Personalização restaurada');}},'Restaurar padrão'),h('button.btn.alt',{onclick:closeSheet},'Fechar'));
}
function applyPersonalization(){const c=store.get('roda-accent');if(c){document.documentElement.style.setProperty('--ac',c);document.documentElement.style.setProperty('--ac-2',c);}const t=store.get('roda-theme');if(t)document.documentElement.dataset.theme=t;}
applyPersonalization();

function meSheet() {
  const me = S.me;
  const display = h('input', { value: me.display, maxLength: 32 }), status = h('input', { value: me.status, placeholder: 'Status', maxLength: 128 });
  const bio = h('textarea', { value: me.bio, placeholder: 'Sobre mim', maxLength: 500 }), color = h('input', { type: 'color', value: me.color, style: 'height:46px' });
  const presence = h('select', null, [['online', 'Disponível'], ['idle', 'Ausente'], ['dnd', 'Não perturbe'], ['invisible', 'Invisível']].map(([v, l]) => h('option', { value: v, selected: me.presence === v }, l)));
  sheet(h('h2', null, 'Meu perfil'), h('p.mu', null, 'Avatar animado, banner, cor, emojis em qualquer lugar e arquivos grandes: tudo liberado.'),
    display, status, bio, presence, color,
    h('button.btn', { onclick: async () => { await api('profile', { display: display.value, status: status.value, bio: bio.value, color: color.value, presence: presence.value }); closeSheet(); } }, 'Salvar'),
    item('🎨 Personalizar aparência do Roda', personalizationSheet),
    item('🔔 Ativar notificações', () => self.Notification ? Notification.requestPermission() : toast('Instale o app na tela inicial primeiro')),
    item('🔑 Trocar senha', () => form('Trocar senha', [{ p: 'Senha atual', t: 'password' }, { p: 'Nova senha', t: 'password' }], 'Trocar', (old, password) => api('password', { old, password }))),
    item('🚪 Sair da conta', logout));
}

/* ---------- voz, vídeo e tela (WebRTC em malha) ---------- */
let call = null, audioCtx = null, joining = false;
async function media(constraints) {
  if (!navigator.mediaDevices) { toast('Câmera e microfone exigem HTTPS'); return null; }
  return navigator.mediaDevices.getUserMedia(constraints).catch(() => null);
}
async function joinCall(channel, video) {
  if (call?.channel === channel) { call.mini = false; return renderCall(); }
  if (joining) return; joining = true;
  try {
    if (call) endCall();
    audioCtx ||= new AudioContext(); audioCtx.resume();
    const stream = await media({ audio: { echoCancellation: true, noiseSuppression: true } });
    if (!stream) toast('Sem microfone: você entra só ouvindo');
    call = { channel, local: stream || new MediaStream(), cam: null, screen: null, peers: new Map(), muted: !stream, deaf: false, mini: false, facing: 'user', meters: new Map() };
    const r = await api('voiceJoin', { channel }).catch(e => { endCall(true); throw e; });
    meter('me', call.local);
    r.peers.forEach(p => start(peer(p.conn, p.user))); // quem chega faz a oferta
    await pushState();
    if (video) await toggleCam();
    renderCall();
  } finally { joining = false; }
}
const outgoing = () => ({ audio: call.local.getAudioTracks()[0] || null, video: (call.screen || call.cam)?.getVideoTracks()[0] || null });
function peer(id, uid) {
  if (call.peers.has(id)) return call.peers.get(id);
  const pc = new RTCPeerConnection({ iceServers: ice });
  const p = { pc, uid, id, stream: new MediaStream(), polite: conn > id, making: false, senders: null, queue: Promise.resolve() };
  p.audio = h('audio', { autoplay: true }); p.audio.srcObject = p.stream; p.audio.muted = call.deaf; document.body.append(p.audio);
  call.peers.set(id, p);
  pc.onicecandidate = e => e.candidate && api('signal', { to: id, data: { candidate: e.candidate } }).catch(() => {});
  pc.ontrack = e => { p.stream.addTrack(e.track); p.audio.play().catch(() => {}); if (e.track.kind === 'audio') meter(id, p.stream); renderCall(); };
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') { toast('Falha ao conectar com um participante (pode precisar de servidor TURN)'); pc.restartIce(); } renderCall(); };
  pc.onnegotiationneeded = async () => {
    try { p.making = true; await pc.setLocalDescription(); await api('signal', { to: id, data: { description: pc.localDescription } }); } catch {} finally { p.making = false; }
  };
  return p;
}
function start(p) {
  const t = outgoing();
  p.senders = { audio: p.pc.addTransceiver(t.audio || 'audio', { direction: 'sendrecv' }).sender, video: p.pc.addTransceiver(t.video || 'video', { direction: 'sendrecv' }).sender };
}
function attachSenders(p) {
  if (p.senders) return;
  const t = outgoing(); p.senders = {};
  for (const tr of p.pc.getTransceivers()) { const kind = tr.receiver.track.kind; tr.direction = 'sendrecv'; p.senders[kind] = tr.sender; tr.sender.replaceTrack(t[kind]); }
}
function onSignal({ from, data }) {
  if (!call) return;
  const uid = (S.voice[call.channel] || []).find(x => x.conn === from)?.user;
  const p = call.peers.get(from) || (uid && peer(from, uid));
  if (!p) return;
  p.queue = p.queue.then(async () => {
    const { pc } = p;
    if (data.description) {
      if (data.description.type === 'offer' && (p.making || pc.signalingState !== 'stable') && !p.polite) return;
      await pc.setRemoteDescription(data.description);
      if (data.description.type === 'offer') { attachSenders(p); await pc.setLocalDescription(); await api('signal', { to: from, data: { description: pc.localDescription } }); }
    } else if (data.candidate) await pc.addIceCandidate(data.candidate).catch(() => {});
  }).catch(e => console.warn(e));
}
function drop(id) { const p = call.peers.get(id); if (!p) return; p.pc.close(); p.audio.remove(); call.peers.delete(id); call.meters.delete(id); }
function syncPeers(list) {
  if (!call) return;
  const ids = new Set(list.map(p => p.conn));
  for (const id of [...call.peers.keys()]) if (!ids.has(id)) drop(id);
}
async function swapVideo() {
  const track = outgoing().video;
  for (const p of call.peers.values()) await p.senders?.video?.replaceTrack(track);
  await pushState(); renderCall();
}
const pushState = () => api('voiceState', { muted: call.muted, video: !!(call.cam || call.screen), screen: !!call.screen }).catch(() => {});
const stop = s => s?.getTracks().forEach(t => t.stop());
async function toggleCam() {
  if (call.cam) { stop(call.cam); call.cam = null; }
  else { call.cam = await media({ video: { facingMode: call.facing, width: { ideal: 1280 } } }); if (!call.cam) return toast('Câmera indisponível'); }
  await swapVideo();
}
async function flip() { if (!call.cam) return; call.facing = call.facing === 'user' ? 'environment' : 'user'; stop(call.cam); call.cam = null; await toggleCam(); }
async function toggleScreen() {
  if (call.screen) { stop(call.screen); call.screen = null; return swapVideo(); }
  const s = await navigator.mediaDevices?.getDisplayMedia?.({ video: true }).catch(() => null);
  if (!s) return toast('Este navegador não permite compartilhar a tela');
  call.screen = s; s.getVideoTracks()[0].onended = () => { call.screen = null; swapVideo(); }; await swapVideo();
}
function toggleMute() {
  const t = call.local.getAudioTracks()[0]; if (!t) return toast('Sem microfone');
  call.muted = !call.muted; t.enabled = !call.muted; pushState(); renderCall();
}
function endCall(silent) {
  if (!call) return;
  [...call.peers.keys()].forEach(drop); stop(call.local); stop(call.cam); stop(call.screen);
  call = null; if (!silent) api('voiceLeave').catch(() => {}); renderCall();
}
function meter(id, stream) {
  if (!stream.getAudioTracks().length) return;
  const a = audioCtx.createAnalyser(); a.fftSize = 256; audioCtx.createMediaStreamSource(stream).connect(a); call.meters.set(id, a);
}
setInterval(() => {
  if (!call) return;
  const buf = new Uint8Array(128);
  for (const [id, a] of call.meters) { a.getByteFrequencyData(buf); document.querySelector(`[data-tile="${id}"]`)?.classList.toggle('talk', buf.reduce((x, y) => x + y, 0) / 128 > 18 && !(id === 'me' && call.muted)); }
}, 200);
function renderCall() {
  const el = $('#call');
  if (!call || !S) { el.hidden = true; el.replaceChildren(); return; }
  const c = S.channels.find(x => x.id === call.channel); if (!c) return;
  el.hidden = false; el.className = call.mini ? 'mini' : '';
  const tile = (key, u, stream, showVideo, label, mirror) => {
    const v = showVideo && h('video', { autoplay: true, playsInline: true, muted: true, style: mirror ? 'transform:scaleX(-1)' : '' });
    if (v) v.srcObject = stream;
    return h('div.tile', { 'data-tile': key }, avatar(u, false, 80), v, h('span', null, label));
  };
  const peers = (S.voice[call.channel] || []).filter(p => p.conn !== conn);
  const mine = call.screen || call.cam;
  const ctrl = (icon, label, fn, cls) => h('button', { class: cls || '', title: label, 'aria-label': label, onclick: fn }, icon);
  el.replaceChildren(
    h('button.pill', { onclick: () => { call.mini = false; renderCall(); } }, '📞 Voltar à chamada'),
    h('header', null, h('button.icon', { title: 'Minimizar', onclick: () => { call.mini = true; renderCall(); } }, '⌄'), h('b.grow.cut', null, title(c)), h('span.mu', null, `${peers.length + 1} na sala`)),
    h('div.tiles', null, tile('me', S.me, mine, !!mine, 'Você' + (call.muted ? ' 🔇' : ''), !call.screen && call.facing === 'user'),
      peers.map(p => { const x = call.peers.get(p.conn); const u = user(p.user); const state = x && x.pc.connectionState !== 'connected' ? ' (conectando…)' : ''; return tile(p.conn, u, x?.stream, p.video && x, u.display + (p.muted ? ' 🔇' : '') + state); })),
    h('div.ctrl', null,
      ctrl(call.muted ? '🔇' : '🎙️', 'Microfone', toggleMute, call.muted ? 'off' : ''),
      ctrl(call.deaf ? '🔕' : '🔈', 'Som', () => { call.deaf = !call.deaf; call.peers.forEach(p => p.audio.muted = call.deaf); renderCall(); }, call.deaf ? 'off' : ''),
      ctrl('📹', 'Câmera', toggleCam, call.cam ? 'off' : ''),
      call.cam && ctrl('🔄', 'Virar câmera', flip),
      navigator.mediaDevices?.getDisplayMedia && ctrl('🖥️', 'Tela', toggleScreen, call.screen ? 'off' : ''),
      ctrl('✖️', 'Desligar', () => endCall(), 'end')));
}

document.addEventListener('visibilitychange', () => { if (!document.hidden && S && view.channel) markRead(view.channel); });
navigator.serviceWorker?.register('/sw.js').catch(() => {});
if (token) connect();
render();
