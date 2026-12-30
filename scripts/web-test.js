// Teste da página "Assistir no celular" (docs/assistir/) contra o app de verdade.
//   node scripts/web-test.js            (TELA_WEB_VERBOSE=1 mostra o console da página)
//
// Sobe, tudo neste PC:
//  - uma sala online de mentira (mesmo protocolo do online-server, com a MESMA regra de sites liberados: a expressão
//    WEB_ORIGINS é lida do online-server/src/index.js);
//  - o site (pasta docs/) num servidor local;
//  - uma cópia de teste do app (A) que entra na sala online e transmite uma tela sintética (canvas, sem som);
//  - o "celular": a página aberta num Electron sem o app (scripts/web-phone.js), janela escondida, som mudo.
// Confere: entrar pelo link, receber a imagem em 540p com a economia de dados (e o teto de bitrate/quadros que o
// app aplica para o celular), qualidade máxima, chat nos dois sentidos, emote, "todo mundo pronto?", diagnóstico
// pela sala e pelo canal de dados, refazer a conexão, segundo plano (para de receber e volta), parar de transmitir
// e sair. Nunca captura a tela de verdade nem liga som.
// TELA_WEB_SHOTS=<pasta>: tira fotos da página do celular em cada etapa (para conferir o visual).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const ROOT = path.join(__dirname, '..');
const electronPath = require(path.join(ROOT, 'node_modules', 'electron'));
const { WebSocketServer, WebSocket } = require(path.join(ROOT, 'node_modules', 'ws'));
const CODE = 'TESTE2';
const TIMEOUT_MS = 240000;

// ---- a regra de sites liberados é a do servidor de verdade
const serverSrc = fs.readFileSync(path.join(ROOT, 'online-server', 'src', 'index.js'), 'utf8');
const reLine = /^const WEB_ORIGINS = (\/.*\/);\s*$/m.exec(serverSrc);
if (!reLine) { console.error('FALHOU: WEB_ORIGINS não encontrada em online-server/src/index.js'); process.exit(1); }
const WEB_ORIGINS = new Function(`return ${reLine[1]}`)();
if (!/WEB_ORIGINS\.test\(req\.headers\.get\('Origin'\)/.test(serverSrc)) { console.error('FALHOU: o servidor não usa WEB_ORIGINS na conferência do Origin'); process.exit(1); }

// ---- sala online de mentira (o essencial do Room do online-server)
function roomServer() {
  const rooms = new Map(); // código -> { members: Map(id -> { ws, name, token, grace }), nextId }
  const server = http.createServer((req, res) => { res.writeHead(404); res.end(); });
  const wss = new WebSocketServer({
    server, maxPayload: 64 * 1024,
    verifyClient: (info) => {
      const origin = WEB_ORIGINS.test(info.origin || '') ? null : info.origin;
      return !origin || origin === 'file://' || origin === 'null';
    },
  });
  const send = (ws, m) => { if (ws.readyState === 1) ws.send(JSON.stringify(m)); };
  wss.on('connection', (ws, req) => {
    const m = /^\/sala\/([A-Za-z0-9]{6})$/.exec(req.url || '');
    if (!m) { ws.close(); return; }
    const code = m[1].toUpperCase();
    const room = rooms.get(code) || { members: new Map(), nextId: 1 };
    rooms.set(code, room);
    let id = null;
    const remove = (rid) => {
      const mm = room.members.get(rid);
      if (!mm) return;
      clearTimeout(mm.grace);
      room.members.delete(rid);
      for (const [, o] of room.members) send(o.ws, { type: 'peer-left', id: rid });
    };
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw); } catch { return; }
      if (!msg || typeof msg.type !== 'string') return;
      if (msg.type === 'ping') { send(ws, { type: 'pong' }); return; }
      if (msg.type === 'leave') { ws.leaving = true; ws.close(); return; }
      if (msg.type === 'join' && !id) {
        const peersOf = (me) => [...room.members].filter(([pid]) => pid !== me).map(([pid, mm]) => ({ id: pid, name: mm.name }));
        const r = msg.resume;
        const old = r && room.members.get(String(r.id));
        const ice = [{ urls: 'stun:127.0.0.1:9' }]; // sem STUN de verdade: o teste fica no próprio PC
        if (old && old.token === r.token) {
          id = String(r.id); clearTimeout(old.grace); old.grace = null;
          if (old.ws !== ws) { try { old.ws.terminate(); } catch {} }
          old.ws = ws;
          send(ws, { type: 'welcome', id, token: old.token, resumed: true, peers: peersOf(id), ice, online: true, sfu: false });
          return;
        }
        id = String(room.nextId++);
        const name = String(msg.name || 'Anônimo').slice(0, 30);
        const token = crypto.randomBytes(12).toString('hex');
        send(ws, { type: 'welcome', id, token, peers: peersOf(id), ice, online: true, sfu: false });
        for (const [, o] of room.members) send(o.ws, { type: 'peer-joined', id, name });
        room.members.set(id, { ws, name, token, grace: null });
        return;
      }
      if (!id) return;
      if (msg.type === 'relay' && msg.data && typeof msg.data === 'object') {
        const out = { type: 'relay', from: id, data: msg.data };
        if (msg.to) { const t = room.members.get(String(msg.to)); if (t) send(t.ws, out); }
        else for (const [pid, o] of room.members) if (pid !== id) send(o.ws, out);
      }
    });
    ws.on('close', () => {
      if (!id) return;
      const mm = room.members.get(id);
      if (!mm || mm.ws !== ws) return;
      if (ws.leaving) remove(id); else mm.grace = setTimeout(() => remove(id), 20000);
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => { wss.close(); server.close(); } })));
}

// ---- o site (docs/) num servidor local
function siteServer() {
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
    '.png': 'image/png', '.jpg': 'image/jpeg', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml' };
  const docs = path.join(ROOT, 'docs');
  const server = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const file = path.normalize(path.join(docs, p));
    if (!file.startsWith(docs) || !fs.existsSync(file) || !fs.statSync(file).isFile()) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, close: () => server.close() })));
}

const common = `
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clock = () => ((Date.now() % 1000000) / 1000).toFixed(2);
const log = (m) => console.log('SMOKE ' + clock() + ' ' + m);
window.addEventListener('error', (e) => log('ERRO ' + e.message));
async function until(fn, ms, what) {
  const end = Date.now() + ms;
  while (Date.now() < end) { try { if (await fn()) return; } catch {} await sleep(100); }
  throw new Error('tempo esgotado: ' + what);
}
`;

// ---- app A: transmite e confere o que o celular pede
const scriptA = (roomPort) => common + `
(async () => {
  const chatHas = (t) => $('#chat-log').textContent.includes(t);
  const say = (t) => sendRelay(null, { kind: 'chat', text: t });
  try {
    localStorage.setItem('clipSys', '0'); localStorage.setItem('mediactl', '0'); localStorage.setItem('gamehide', '0');
    localStorage.setItem('onlineServer', 'ws://127.0.0.1:${roomPort}');
    if (${JSON.stringify(process.env.TELA_WEB_CODEC || '')}) state.settings.codec = ${JSON.stringify(process.env.TELA_WEB_CODEC || '')};
    await sleep(800);
    $('#name').value = 'PC A'; checkName();
    $('#host-ip').value = 'https://dollyeee.github.io/tela-amigos/assistir/#${CODE.toLowerCase()}'; // o link do celular colado no app também vale
    $('#btn-join').click();
    await until(() => !$('#room').classList.contains('hidden'), 15000, 'entrar na sala online');
    if (state.hostIp !== '${CODE}') throw new Error('o link colado não virou o código: ' + state.hostIp);
    log('na sala online ' + state.hostIp);
    // tela sintética (canvas animado, sem som)
    const c = document.createElement('canvas'); c.width = 1280; c.height = 720;
    const g = c.getContext('2d'); let n = 0;
    setInterval(() => { n++; g.fillStyle = 'hsl(' + (n * 3 % 360) + ',60%,40%)'; g.fillRect(0, 0, 1280, 720);
      g.fillStyle = '#fff'; g.font = '80px sans-serif'; g.fillText('quadro ' + n, 100, 360); }, 1000 / 30);
    const track = c.captureStream(30).getVideoTracks()[0];
    state.share = { stream: new MediaStream([track]), video: track, audio: null, preview: new MediaStream([track]),
      settings: { ...state.settings, fps: 60, bitrate: 20 }, sourceName: 'Tela de teste', native: false, direct: false, width: 1280, height: 720 };
    if (!state.order.includes('me')) state.order.unshift('me');
    for (const p of state.peers.values()) { applySendParams(p); sendState(p.id); }
    render();
    log('transmitindo');
    const phone = () => [...state.peers.values()].find((p) => /📱$/.test(p.name));
    await until(() => phone(), 60000, 'o celular entrar');
    await until(() => phone().mobile, 10000, 'o celular dizer que é celular');
    log('celular entrou: ' + phone().name);
    // economia de dados: 480 linhas e o teto de bitrate/quadros que ele pediu
    await until(() => phone().theyWant === 'full' && phone().theyWantH === 540 && phone().theyWantKbps === 2500 && phone().theyWantFps === 30, 15000, 'pedido de economia');
    await until(() => phone().pc.connectionState === 'connected', 30000, 'conectar com o celular');
    if (${!!process.env.TELA_WEB_DEBUG}) setInterval(async () => {
      const p = phone(); if (!p) return;
      const rep = await p.pc.getStats(); rep.forEach((r) => { if (r.type === 'outbound-rtp' && r.kind === 'video' && r.framesEncoded) {
        const c = (r.codecId && rep.get(r.codecId) || {}).mimeType || '';
        log('envio: ' + JSON.stringify({ enc: r.framesEncoded, key: r.keyFramesEncoded, fir: r.firCount, pli: r.pliCount, nack: r.nackCount, fps: r.framesPerSecond, lim: r.qualityLimitationReason, impl: r.encoderImplementation, w: r.frameWidth, h: r.frameHeight, alvo: r.targetBitrate, mime: c }));
      } });
    }, 2000);
    await sleep(1000);
    const enc = phone().vT.sender.getParameters().encodings[0];
    if (enc.maxBitrate > 2500000 || enc.maxFramerate > 30 || Math.abs(enc.scaleResolutionDownBy - 720 / 540) > 0.01) throw new Error('teto do celular não aplicado: ' + JSON.stringify(enc));
    if (fullViewers() !== 0) throw new Error('o celular na economia dividiu o upload: fullViewers=' + fullViewers());
    log('teto do celular ok (' + enc.maxBitrate / 1e6 + ' Mb/s, ' + enc.maxFramerate + ' fps, /' + enc.scaleResolutionDownBy + ')');
    await until(() => chatHas('oi do celular'), 60000, 'chat do celular');
    say('oi do pc');
    log('chat do celular chegou');
    let react = null;
    const origReact = showReaction;
    showReaction = (...a) => { react = a; return origReact(...a); };
    await until(() => react, 30000, 'emote do celular');
    if (String(react[0]) !== String(state.myId) || react[1] !== '🔥') throw new Error('emote errado: ' + JSON.stringify(react.slice(0, 3)));
    showReaction = origReact;
    log('emote do celular chegou na minha tela');
    await until(() => phone().theyWantH === 0 && !phone().theyWantKbps, 30000, 'celular pedir a qualidade máxima');
    await sleep(800);
    const enc2 = phone().vT.sender.getParameters().encodings[0];
    if (enc2.scaleResolutionDownBy !== 1 || enc2.maxFramerate !== 60) throw new Error('qualidade máxima não liberou: ' + JSON.stringify(enc2));
    log('qualidade máxima ok');
    await until(() => chatHas('pronto?'), 60000, 'celular pedir o pronto');
    startReadyCheck();
    await until(() => !readyCheck, 30000, 'todo mundo pronto (o celular responder)');
    log('todo mundo pronto: o celular respondeu');
    await until(() => chatHas('diag'), 60000, 'pedido de diagnóstico');
    let diag = [], diagN = 0, got = null;
    const origDiag = onDiagPart;
    onDiagPart = async (peer, m) => { diag[m.i] = m.data; diagN = m.n; if (diag.filter((x) => x != null).length === m.n) got = diag.join(''); };
    sendRelay(phone().id, { kind: 'diag-req' });
    await until(() => got, 20000, 'diagnóstico do celular (pela sala)');
    if (!/^Tela Amigos no celular \\(web-\\d+\\) — diagnóstico/.test(got) || !/amigo PC A: conexão=connected/.test(got)) throw new Error('diagnóstico estranho: ' + got.slice(0, 300));
    log('diagnóstico pela sala ok (' + got.length + ' letras, ' + diagN + ' parte(s))');
    diag = []; got = null;
    dcSend(phone(), { t: 'diag-req' });
    await until(() => got, 20000, 'diagnóstico do celular (canal de dados)');
    onDiagPart = origDiag;
    log('diagnóstico pelo canal de dados ok');
    say('diag-ok');
    await until(() => chatHas('refazer'), 60000, 'pedido de refazer');
    const oldPc = phone().pc;
    if (!rebuildPeer(phone().id, true)) throw new Error('rebuildPeer recusou');
    await until(() => phone() && phone().pc !== oldPc && phone().pc.connectionState === 'connected', 30000, 'reconectar depois de refazer');
    log('conexão refeita do lado do PC');
    await until(() => chatHas('longe'), 90000, 'celular ir para segundo plano');
    await until(() => phone().theyWant === 'off', 15000, 'celular em segundo plano parar de receber');
    log('segundo plano: o celular parou de receber');
    await until(() => phone().theyWant === 'full', 30000, 'celular voltar');
    log('o celular voltou a receber');
    await until(() => chatHas('parar'), 60000, 'pedido de parar');
    await stopShare();
    log('parei de transmitir');
    await until(() => !phone(), 60000, 'o celular sair');
    log('o celular saiu');
    log('A OK');
  } catch (e) {
    log('FALHOU A: ' + e.message);
  }
  await leaveRoom().catch(() => {});
  setTimeout(() => window.close(), 500);
})();
`;

// ---- o celular (roda dentro da página, num navegador comum)
const scriptPhone = common + `
(async () => {
  const $ = (s) => document.querySelector(s);
  const tv = window.__tv;
  const chatHas = (t) => $('#chat-log').textContent.includes(t);
  const say = (t) => { $('#chat-texto').value = t; $('#form-chat').requestSubmit(); };
  const peerA = () => [...tv.S.peers.values()].find((p) => p.name === 'PC A');
  const v = $('#video');
  const shot = async (n) => { if (${!!process.env.TELA_WEB_SHOTS}) { console.log('SHOT ' + n); await sleep(700); } };
  // quadros decodificados (pelas estatísticas: a janela do teste é escondida e não desenha)
  const decoded = async () => { let n = 0; (await peerA().pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video') n = Math.max(n, r.framesDecoded || 0); }); return n; };
  const rxInfo = async () => {
    const out = [];
    (await peerA().pc.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video' && r.packetsReceived) out.push(JSON.stringify({ pk: r.packetsReceived, perd: r.packetsLost, fr: r.framesReceived, dec: r.framesDecoded, drop: r.framesDropped, key: r.keyFramesDecoded, pli: r.pliCount, w: r.frameWidth, h: r.frameHeight, dec2: r.decoderImplementation })); });
    return out.join(' ') + ' conexão=' + peerA().pc.connectionState + ' vídeo=' + v.videoWidth + 'x' + v.videoHeight + ' pausado=' + v.paused;
  };
  async function flowing(what) {
    await until(() => v.videoWidth > 0, 30000, what + ': imagem aparecer');
    let last = 0;
    try {
      await until(async () => { const f0 = await decoded(); await sleep(1000); last = (await decoded()) - f0; return last >= 8; }, 20000, what + ': imagem andando');
    } catch (e) { throw new Error(e.message + ' (' + last + ' quadros/s) ' + await rxInfo()); }
  }
  // quantas descrições (oferta/resposta) o celular mandou: com o canal de dados recusado elas não paravam mais
  let sdpSent = 0;
  const wsSend = WebSocket.prototype.send;
  WebSocket.prototype.send = function (d) { try { const m = JSON.parse(d); if (m.type === 'relay' && m.data && m.data.kind === 'sdp') sdpSent++; } catch {} return wsSend.call(this, d); };
  try {
    if (!tv) throw new Error('a página não carregou o viewer.js');
    if ($('#codigo').value !== '${CODE}') throw new Error('o código do link não veio preenchido: ' + $('#codigo').value);
    $('#nome').value = 'Celular Teste';
    await shot('1-entrada');
    $('#form-entrar').requestSubmit();
    await until(() => tv.S.inRoom && !$('#sala').hidden, 15000, 'entrar na sala');
    if (tv.S.myName !== 'Celular Teste 📱') throw new Error('nome sem o 📱: ' + tv.S.myName);
    log('na sala ' + tv.S.code);
    await until(() => peerA() && peerA().sharing, 30000, 'ver o PC A transmitindo');
    await until(() => tv.S.focusId === peerA().id, 5000, 'foco no PC A');
    await flowing('economia');
    // a conexão assentou: canal de dados aceito e aberto, e nada de renegociar sem parar
    const sd = peerA().pc.currentLocalDescription;
    if (!sd || sd.sdp.includes('m=application 0 ')) throw new Error('canal de dados recusado na resposta do celular');
    await until(() => peerA().dc && peerA().dc.readyState === 'open', 10000, 'canal de dados abrir');
    const s0 = sdpSent;
    await sleep(3000);
    if (sdpSent - s0 > 2) throw new Error('renegociando sem parar: ' + (sdpSent - s0) + ' descrições em 3 s (' + sdpSent + ' no total)');
    log('conexão assentada: canal de dados aberto, ' + sdpSent + ' descrições enviadas');
    await until(() => v.videoHeight > 0 && v.videoHeight <= 540, 20000, 'imagem em 540p (veio ' + v.videoWidth + 'x' + v.videoHeight + ')');
    log('imagem chegando: ' + v.videoWidth + 'x' + v.videoHeight);
    const chip = document.querySelector('.amigo.vivo.foco');
    if (!chip || !/PC A/.test(chip.textContent)) throw new Error('chip do PC A não está ao vivo/em foco');
    if (!$('#vazio').hidden || $('#tela').hidden) throw new Error('tela vazia com alguém transmitindo');
    await until(() => peerA().q && peerA().q.fps > 0, 10000, 'medir a imagem');
    if (tv.S.rxTotal <= 0) throw new Error('dados recebidos não contados');
    log('qualidade medida: ' + $('#q-texto').textContent + ' · dados ' + Math.round(tv.S.rxTotal / 1000) + ' KB');
    say('oi do celular');
    await until(() => chatHas('oi do pc'), 30000, 'chat do PC');
    log('chat nos dois sentidos ok');
    await shot('2-sala');
    $('#tela').click(); $('#btn-stats').click();
    await shot('3-controles');
    $('#btn-stats').click();
    [...$('#emotes').children].find((b) => b.textContent === '🔥').click();
    await sleep(1500);
    $('#btn-qualidade').click();
    if (tv.S.quality !== 'max') throw new Error('qualidade não trocou');
    await until(() => v.videoHeight === 720, 30000, 'imagem em 720p na qualidade máxima (veio ' + v.videoHeight + ')');
    log('qualidade máxima: ' + v.videoWidth + 'x' + v.videoHeight);
    say('pronto?');
    await until(() => !$('#pronto').hidden, 30000, 'aparecer o "todo mundo pronto?"');
    await shot('4-pronto');
    $('#btn-pronto').click();
    await until(() => !$('#contagem').hidden, 15000, 'contagem 3, 2, 1');
    log('pronto: contagem apareceu (' + $('#contagem').textContent + ')');
    say('diag');
    await until(() => chatHas('diag-ok'), 60000, 'o PC receber o diagnóstico');
    say('refazer');
    const oldPc = peerA().pc;
    await until(() => peerA() && peerA().pc !== oldPc, 30000, 'refazer a conexão a pedido do PC');
    await flowing('depois de refazer');
    log('conexão refeita e imagem de volta');
    say('longe');
    tv.S.away = true; tv.render();
    await sleep(3000);
    tv.S.away = false; tv.render();
    await flowing('de volta do segundo plano');
    log('segundo plano e volta ok');
    say('parar');
    await until(() => !$('#vazio').hidden && /Ninguém está transmitindo/.test($('#vazio').textContent), 30000, 'tela vazia depois de parar');
    log('parou: tela vazia');
    await shot('5-vazio');
    $('#btn-sair').click();
    await until(() => !$('#entrada').hidden, 5000, 'voltar para a entrada');
    log('saiu');
    log('CELULAR OK');
  } catch (e) {
    log('FALHOU CELULAR: ' + e.message);
  }
  setTimeout(() => window.close(), 800);
})();
`;

function collect(child, name) {
  const lines = [];
  let rest = '';
  child.stdout.on('data', (d) => {
    rest += d.toString();
    const parts = rest.split(/\r?\n/);
    rest = parts.pop();
    for (const l of parts) {
      const m = /SMOKE (.*)$/.exec(l);
      if (m) { lines.push(m[1]); console.log(`  [${name}] ${m[1]}`); }
      else if (process.env.TELA_WEB_VERBOSE && l.trim()) console.log(`  [${name}] ${l}`);
    }
  });
  child.stderr.on('data', () => {});
  return { child, lines, done: new Promise((r) => child.on('exit', (code) => r(code))) };
}

async function originCheck(port) {
  const tryOrigin = (origin) => new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/sala/${CODE}`, { origin });
    ws.on('open', () => { ws.close(); resolve(true); });
    ws.on('error', () => resolve(false));
  });
  const cases = [['https://dollyeee.github.io', true], ['https://evil.example', false], ['https://dollyeee.github.io.evil.example', false], ['file://', true]];
  for (const [o, want] of cases) if ((await tryOrigin(o)) !== want) return `origem ${o}: ${want ? 'recusada' : 'aceita'}`;
  return null;
}

async function main() {
  console.log('Teste da página "Assistir no celular"...');
  const errors = [];
  try { require('child_process').execSync('node scripts/web-sync.js --check', { cwd: ROOT, stdio: 'inherit' }); } catch { errors.push('docs/assistir com sdp.js/sfu.js desatualizados'); }
  const room = await roomServer();
  const site = await siteServer();
  const bad = await originCheck(room.port);
  if (bad) errors.push(`sites liberados: ${bad}`);
  else console.log('  sites liberados ok (só o do Tela Amigos e o app)');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-web-'));
  const fileA = path.join(dir, 'a.js');
  fs.writeFileSync(fileA, scriptA(room.port));
  const envA = { ...process.env, TELA_PROFILE: 'webtest-a', TELA_PORT: '47911', TELA_TEST_SCRIPT: fileA, TELA_TEST_HIDDEN: '1', ELECTRON_ENABLE_LOGGING: '' };
  delete envA.ELECTRON_RUN_AS_NODE;
  const a = collect(spawn(electronPath, ['.'], { cwd: ROOT, env: envA, stdio: ['ignore', 'pipe', 'pipe'] }), 'PC');
  await new Promise((r) => setTimeout(r, 6000));

  const filePhone = path.join(dir, 'celular.js');
  fs.writeFileSync(filePhone, scriptPhone);
  const url = `http://127.0.0.1:${site.port}/assistir/?servidor=${encodeURIComponent(`ws://127.0.0.1:${room.port}`)}#${CODE}`;
  const envP = { ...process.env, TELA_WEB_URL: url, TELA_WEB_SCRIPT: filePhone };
  delete envP.ELECTRON_RUN_AS_NODE;
  const p = collect(spawn(electronPath, [path.join(ROOT, 'scripts', 'web-phone.js')], { cwd: ROOT, env: envP, stdio: ['ignore', 'pipe', 'pipe'] }), 'celular');

  let timer;
  const timedOut = new Promise((r) => { timer = setTimeout(() => r('timeout'), TIMEOUT_MS); });
  const result = await Promise.race([Promise.all([a.done, p.done]), timedOut]);
  clearTimeout(timer);
  for (const x of [a, p]) if (x.child.exitCode == null) { try { x.child.kill(); } catch {} } // só as cópias de teste
  room.close();
  site.close();
  const all = [...a.lines, ...p.lines];
  errors.push(...all.filter((l) => /ERRO|FALHOU/.test(l)));
  if (result === 'timeout') errors.push('tempo esgotado');
  if (!a.lines.some((l) => /A OK/.test(l))) errors.push('o PC não chegou ao fim');
  if (!p.lines.some((l) => /CELULAR OK/.test(l))) errors.push('o celular não chegou ao fim');
  if (errors.length) { console.log(`\nFALHOU:\n  ${errors.join('\n  ')}`); process.exit(1); }
  console.log('\nTudo certo: a página do celular assiste, conversa e se recupera como um amigo no app.');
}
main().catch((e) => { console.error(e); process.exit(1); });
