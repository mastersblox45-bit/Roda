# Roda: conversas, voz e vídeo

App web para celular, instalável na tela inicial. Não precisa instalar pacotes.

## Testar no computador
1. Instale o Node.js 18 ou mais novo.
2. Na pasta do projeto: `node server.js`
3. Abra http://localhost:3000

## Usar no celular com amigos
Microfone e câmera só funcionam com **HTTPS**, então o servidor precisa ficar hospedado.

Exemplo com o Render (tem plano grátis):
1. Envie esta pasta para um repositório no GitHub.
2. Em render.com: New > Web Service > escolha o repositório.
3. Build command: `npm install` | Start command: `npm start` | variável `TRUST_PROXY=1`
4. Abra o endereço https gerado. No Android (Chrome): menu > Instalar app. No iPhone (Safari): Compartilhar > Adicionar à Tela de Início.

**Atenção:** no plano grátis do Render o servidor dorme após 15 minutos sem uso e **apaga contas, mensagens e arquivos**.
Para guardar tudo, use um plano com disco persistente (ou seu próprio servidor) e defina `DATA_DIR` apontando para o disco.

## Chamadas entre redes diferentes
Algumas redes móveis bloqueiam a conexão direta. Se a chamada ficar em "conectando", contrate ou instale um servidor TURN e defina
`TURN_URL`, `TURN_USER` e `TURN_PASS`.

## O que tem
Contas, servidores e convites, canais de texto e voz, conversas privadas e grupos, amigos e bloqueio, responder, editar,
apagar, fixar, reagir, buscar, menções (@nome, @todos), formatação e spoiler, anexos e áudio, chamadas de voz e vídeo,
compartilhar tela (em navegadores que permitem, em geral no computador), dono/administradores, expulsar e banir.
Liberados para todos: avatar em GIF, banner, cor do perfil, emojis próprios em qualquer conversa e arquivos até 100 MB.

## O que ainda não tem
Notificações com o app fechado, bots, cargos personalizados e permissões por canal, tópicos/fóruns, figurinhas,
recuperação de senha, criptografia de ponta a ponta das mensagens e versão nas lojas (APK/iOS).
As chamadas conectam cada pessoa direto com as outras: funcionam melhor com até cerca de 6 pessoas.

## Atualização visual e correções
- Interface renovada com tema escuro, roxo e verde, estados de foco e ajustes para celular.
- Encerramento das conexões SSE agora é acompanhado pelo fechamento da resposta HTTP, evitando remover uma conexão apenas porque a requisição GET terminou.
- Validação mais estrita dos caminhos de arquivos usados em avatares, banners e anexos.
