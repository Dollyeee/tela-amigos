// Confere o envio de erros e uso: a limpeza do texto (src/reports.js), o servidor (online-server/src/relatos.js, com um
// banco SQLite na memória no lugar do D1) e o app de verdade (src/renderer/relatos.js), com uma cópia escondida que
// aceita, manda, fecha, abre de novo e é derrubada. Sem vídeo e sem som; leva uns 30 s.
//   node scripts/relatos-test.js                tudo
//   node scripts/relatos-test.js --so-texto     a limpeza e o servidor, sem abrir o app (menos de 1 s)
//   node scripts/relatos-test.js --so-app       só o app
const { spawn } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { DatabaseSync } = require('node:sqlite');
const { clean, cleanReport } = require('../src/reports');

const ROOT = path.join(__dirname, '..');
let failed = 0, passed = 0;
const check = (name, ok, extra) => {
  if (ok) passed++; else failed++;
  console.log(`${ok ? 'ok    ' : 'FALHOU'} ${name}${extra && !ok ? ` [${extra}]` : ''}`);
};

// ---------------------------------------------------------------- 1) o que nunca pode sair
function textChecks() {
  const o = { codes: ['ABC234'], titles: ['Minha planilha secreta - Excel'], games: ['RDR2.exe'], users: ['fulano'] };
  const cases = [
    ['pasta com espaço, até os dois-pontos', 'falha ao abrir C:\\Users\\fulano\\Meus Vídeos\\festa.mp4: disco cheio', 'falha ao abrir <arquivo>: disco cheio'],
    ['o resto da frase depois do arquivo fica', 'gravando D:\\coisas\\a b\\filme.mkv (sem espaço)', 'gravando <arquivo> (sem espaço)'],
    ['dois caminhos na mesma frase', 'copiar C:\\a b\\x.txt para D:\\c\\y z.txt', 'copiar <arquivo> para <arquivo>'],
    ['pasta com ponto no nome', 'em C:\\Meus.docs antigos\\segredo.txt', 'em <arquivo>'],
    ['só a pasta', 'sem acesso a C:\\Users\\fulano\\Documentos', 'sem acesso a <pasta>'],
    ['pasta de rede', 'lendo \\\\servidor\\fotos\\praia.jpg', 'lendo <arquivo>'],
    ['código do app: só o arquivo e a linha', 'TypeError: x\n    at f (file:///C:/Users/fulano/AppData/Local/Programs/Tela%20Amigos/resources/app.asar/src/renderer/app.js:3414:20)', 'TypeError: x\n    at f (app.js:3414:20)'],
    ['processo principal', 'at Object.<anonymous> (C:\\Users\\fulano\\app\\src\\main.js:33:11)', 'at Object.<anonymous> (main.js:33:11)'],
    ['peça do Windows continua', 'peça que falhou C:\\Windows\\System32\\nvwgf2umx.dll, exceção 0xc0000005', 'peça que falhou nvwgf2umx.dll, exceção 0xc0000005'],
    ['arquivo pessoal numa URL', 'file:///C:/Users/fulano/Videos/meu%20video.mp4 não abriu', '<arquivo> não abriu'],
    ['IP do Radmin e porta', 'sem resposta de 26.14.200.3:47800', 'sem resposta de <ip>'],
    ['IPv6', 'candidato fdfd::1a0e:c803:12 e 2804:14c:5b:8d00::1', 'candidato <ip> e <ip>'],
    ['nome local do WebRTC', 'candidate 3f2a1b4c-0d1e-4f2a-9b8c-7d6e5f4a3b2c.local', 'candidate <ip>'],
    ['código da sala, solto e no endereço', 'sala ABC234: wss://x.workers.dev/sala/ZZZ999 caiu', 'sala <sala>: wss://x.workers.dev/sala/<código> caiu'],
    ['nome de janela', 'não capturou "Minha planilha secreta - Excel"', 'não capturou "<janela>"'],
    ['e-mail', 'conta fulano.silva@exemplo.com.br', 'conta <email>'],
    ['usuário do Windows', 'perfil de Fulano', 'perfil de <usuário>'],
    ['o jogo e o app ficam, outro programa não', 'RDR2.exe, AudioHelper.exe e segredo.exe', 'RDR2.exe, AudioHelper.exe e <programa>'],
    ['chave comprida', `token ${'aB3_'.repeat(16)}`, 'token <...>'],
    ['horário, versão do Windows e do driver continuam', '12:34:56 Windows 10.0.26300 driver 32.0.16.2147', '12:34:56 Windows 10.0.26300 driver 32.0.16.2147'],
    ['frase comum não muda', 'Failed to execute \'setLocalDescription\': Called in wrong state: stable', 'Failed to execute \'setLocalDescription\': Called in wrong state: stable'],
  ];
  for (const [name, from, want] of cases) { const got = clean(from, o); check(`texto: ${name}`, got === want, got); }
  const r = cleanReport({ nome: os.userInfo().username, erros: [{ t: `C:\\Users\\${os.userInfo().username}\\a.txt e ${os.userInfo().username}`, n: 2 }] }, {});
  check('relatório: o apelido fica, o usuário do Windows sai do texto', r.nome === os.userInfo().username && r.erros[0].t === '<arquivo> e <usuário>' && r.erros[0].n === 2, JSON.stringify(r));
}

// ---------------------------------------------------------------- 2) o servidor
// o pedaço do D1 que o servidor usa, em cima do SQLite do Node
function fakeD1() {
  const db = new DatabaseSync(':memory:');
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) || null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => db.prepare(sql).run(...args),
  });
  return { prepare: (sql) => stmt(sql), batch: async (l) => Promise.all(l.map((s) => s.run())), raw: db };
}
const uuid = () => require('crypto').randomUUID();
const sample = (o) => ({ v: 1, inst: uuid(), ses: uuid(), nome: 'Fulano', app: '1.0.81', ini: 1, fim: 2, como: 'aberto', pc: {}, uso: {}, tela: [], viu: [], fez: {}, op: {}, erros: [], mais: 0, ...o });

async function serverChecks(srv) {
  const DB = fakeD1(), env = { DB }, ctx = { waitUntil() {} };
  const post = (body, headers = {}) => srv.receberRelato(new Request('https://x/relatos', { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) }), env, ctx).then((r) => r.status);
  const rows = () => DB.raw.prepare('SELECT * FROM relatos').all();
  const d = sample({ erros: [{ nv: 'erro', t: 'quebrou', n: 3, p: 1, u: 2, q: 'na sala', extra: 'x' }], segredo: 'não pode ficar', uso: { online: 60, outra: 5 } });
  check('servidor: aceita um relatório', (await post(d)) === 200 && rows().length === 1);
  const saved = JSON.parse(rows()[0].dados);
  check('servidor: guarda só os campos conhecidos', !('segredo' in saved) && !('extra' in saved.erros[0]) && !('outra' in saved.uso) && saved.uso.online === 60 && saved.erros[0].n === 3, rows()[0].dados);
  check('servidor: a mesma sessão logo em seguida espera', (await post(d)) === 429);
  DB.raw.exec('UPDATE relatos SET rec = rec - 60000');
  check('servidor: a mesma sessão depois troca a linha, sem repetir', (await post({ ...d, erros: [{ nv: 'erro', t: 'quebrou', n: 5 }] })) === 200 && rows().length === 1 && JSON.parse(rows()[0].dados).erros[0].n === 5);
  DB.raw.exec('UPDATE relatos SET rec = rec - 60000');
  check('servidor: outra instalação não mexe na sessão de ninguém', (await post({ ...d, inst: uuid(), nome: 'Intruso' })) === 403 && rows()[0].nome === 'Fulano');
  check('servidor: recusa o que não é relatório', (await post('oi')) === 400 && (await post({ ...sample(), ses: 'x' })) === 400 && (await post({ ...sample(), nome: '' })) === 400 && (await post(sample({ v: 2 }))) === 400);
  check('servidor: recusa o que é grande demais e o que vem de um site', (await post(sample({ lixo: 'x'.repeat(50000) }))) === 413 && (await post(sample(), { Origin: 'https://site.com' })) === 403);
  const cheio = srv.validar(sample({ erros: Array.from({ length: 90 }, () => ({ nv: 'erro', t: 'x'.repeat(900), n: 1 })), tela: Array.from({ length: 40 }, () => ({ modo: 'm' })) }));
  check('servidor: corta listas e textos compridos', cheio.erros.length === 40 && cheio.erros[0].t.length === 500 && cheio.tela.length === 12);
  DB.raw.exec('UPDATE dias SET n = 200');
  check('servidor: tem limite de sessões novas por dia', (await post(sample())) === 429 && rows().length === 1);
  DB.raw.exec(`DELETE FROM dias; UPDATE relatos SET rec = ${Date.now() - 46 * 86400000}`);
  await post(sample());
  check('servidor: no primeiro do dia, joga fora os vencidos', rows().length === 1 && rows()[0].ses !== d.ses);
  check('servidor: sem banco (ou com o banco fora), responde 503 e as salas nem ficam sabendo', (await srv.receberRelato(new Request('https://x/relatos', { method: 'POST', body: JSON.stringify(sample()) }), {}, ctx)).status === 503 &&
    (await srv.receberRelato(new Request('https://x/relatos', { method: 'POST', body: JSON.stringify(sample()) }), { DB: { prepare() { throw new Error('limite'); }, batch: async () => {} } }, ctx)).status === 503);
}

// ---------------------------------------------------------------- 3) o app
/* eslint-disable no-undef */
const common = () => {
  window.T = {
    wait: (ms) => new Promise((r) => setTimeout(r, ms)),
    until: async (f, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { try { if (await f()) return true; } catch {} await window.T.wait(100); } return false; },
    check: (name, ok, extra) => console.log(`RT ${JSON.stringify({ name, ok: !!ok, extra: String(extra == null ? '' : extra).slice(0, 600) })}`),
    end: () => { console.log('RT FIM'); setTimeout(() => window.close(), 300); },
  };
};
// 1ª vez: a pergunta, o "não", o "sim", juntar e mandar
const page1 = async () => {
  const { check, wait, end } = window.T, R = window.Relatos;
  const shown = (id) => !document.getElementById(id).classList.contains('hidden');
  try {
    localStorage.clear();
    localStorage.setItem('name', 'Fulano'); localStorage.setItem('onlineServer', SERVER); localStorage.setItem('recentRooms', '[{"ip":"ABC234"}]');
    R.set(false); localStorage.removeItem('relatos');
    await wait(1800);
    check('app: em teste a pergunta não abre sozinha', !R.isOpen() && !R.answered());
    R.open();
    document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    check('app: Esc não responde por acidente', shown('relatos-modal') && !R.answered());
    console.error('antes do sim', new Error('não pode ir'));
    document.getElementById('relatos-no').click();
    check('app: "Não enviar" fecha e não junta nada', !R.isOpen() && localStorage.getItem('relatos') === '0' && !R.current() && !document.getElementById('opt-relatos').checked);
    await R.send();
    document.getElementById('opt-relatos').click();
    check('app: a chave em Opções liga', R.on() && !!R.current());
    // o motivo do erro no registro
    let e1 = null;
    try { await new RTCPeerConnection().setLocalDescription({ type: 'answer', sdp: 'v=0' }); } catch (e) { e1 = e; }
    console.error('sdp', e1);
    console.warn('tentativa 1 de abrir C:\\Users\\alguem\\Área de Trabalho\\x.mp4: falhou'); console.warn('tentativa 2 de abrir C:\\Users\\alguem\\Área de Trabalho\\x.mp4: falhou');
    check('app: o erro do WebRTC leva o motivo', e1 instanceof DOMException && appLog[appLog.length - 3].includes(`sdp ${e1.name}: ${e1.message}`), appLog[appLog.length - 3]);
    const errs = () => Object.values(R.current().erros);
    check('app: avisos iguais contam juntos', errs().length === 2 && errs()[1].n === 2, JSON.stringify(errs()));

    // uma sala de mentira: um amigo que aceitou e um que não; eu transmitindo pelo servidor de vídeo e para um deles direto
    const keep = { share: state.share, ip: state.hostIp, ns: state.nativeStats, pc: window.Sfu.pc, pub: window.Sfu.pubSender, sat: window.Uso };
    const stats = (kbps) => ({ getStats: async () => new Map([['o', { type: 'outbound-rtp', kind: 'video', id: 'o', mid: '0', bytesSent: performance.now() * kbps / 8, packetsSent: 1, nackCount: 0, pliCount: 0 }]]) });
    const friend = (id, name, reports, o) => ({ id, name, reports, sharing: true, sourceName: 'Janela do banco', routePath: 'net', vT: { sender: { track: {} }, mid: '0' }, pc: { connectionState: 'connected', ...stats(5000) }, ...o });
    state.hostIp = 'ABC234';
    state.peers.set(91, friend(91, 'Beltrano', true)); state.peers.set(92, friend(92, 'Sicrano', false, { sfuPulling: true, vT: { sender: { track: null } } }));
    state.share = { direct: true, native: true, sfu: {}, videoLight: {}, sourceName: 'Meu jogo secreto', source: { type: 'window', name: 'Meu jogo secreto' }, settings: { fps: 60, bitrate: 20 }, width: 1920, height: 1080, codec: 'hevc', encoder: 'NVENC H.265', adapter: 'Placa X' };
    state.nativeStats = { fps: 58, captureFps: 60, kbps: 9000, dropped: 0, capture: 'wgc' };
    state.gaming = true; state.gamingExe = 'RDR2.exe'; state.nativeKbps = 9000;
    $('#room').classList.remove('hidden');
    window.Sfu.pc = () => stats(9000); window.Sfu.pubSender = () => ({});
    let boom = '';
    window.__testNet = () => ({ loss: 0, rtt: 0.03, bwe: 2e7 });
    try { await adaptNativeBitrate(); } catch (e) { boom = e.stack; }
    window.__testNet = null;
    check('app: o ajuste do bitrate não quebra com o servidor de vídeo no meio', !boom, boom);
    window.Sfu.pc = keep.pc; window.Sfu.pubSender = keep.pub;
    const t = Date.now();
    for (const n of ['Beltrano', 'Sicrano']) state.hist.set(n, [{ t: t + 5, fps: 60, mbps: 8, rtt: 30, loss: 0, fz: 0, level: 'good', short: '', h: 1080 }, { t: t + 6, fps: 20, mbps: 2, rtt: 90, loss: 0.1, fz: 2, level: 'bad', short: n === 'Sicrano' ? 'PC de Sicrano' : 'rede', h: 1080 }]);
    console.warn('conexão com Beltrano caiu: reiniciando'); console.warn('conexão com Sicrano caiu: reiniciando (sala ABC234)');
    console.warn('captura de "Janela do banco" e "Meu jogo secreto" parou; 26.1.2.3 não respondeu');
    await wait(300);
    R.tick();
    console.warn('ajuste para RDR2.exe não deu; conversa.exe continua aberto');
    R.did('clipe');
    state.peers.delete(91); state.peers.delete(92); state.share = keep.share; state.nativeStats = keep.ns; state.gaming = false; state.hostIp = keep.ip;
    $('#room').classList.add('hidden'); state.hist.clear();
    await R.send();
    // a pergunta espera a vez
    check('app: a pergunta não abre por cima de outra janela', (() => { const free = () => !document.querySelector('.modal:not(.hidden)'); $('#news-modal').classList.remove('hidden'); const a = free(); $('#news-modal').classList.add('hidden'); return !a && free(); })());
  } catch (e) { check('app: a página do teste chegou ao fim', false, e.stack); }
  end();
};
// 2ª vez: a sessão anterior fechou direito. Depois é derrubada (o teste mata esta cópia)
const page2 = async () => {
  const { check, until, wait } = window.T, R = window.Relatos;
  await until(() => R.queue().length);
  check('app: abriu de novo já juntando, com a sessão anterior na fila', R.on() && !!R.current() && R.queue().length === 1 && R.queue()[0].como === 'normal', JSON.stringify(R.queue().map((q) => q.como)));
  console.warn('último aviso antes da queda');
  await wait(2600); // a cópia sai 2 s depois do aviso
  console.log('RT DERRUBE');
};
// 3ª vez: a anterior caiu; manda tudo; e desligar apaga o que estava guardado
const page3 = async () => {
  const { check, until, end } = window.T, R = window.Relatos;
  await until(() => R.queue().some((q) => q.como === 'caiu'));
  check('app: a sessão derrubada aparece como queda', R.queue().some((q) => q.como === 'caiu' && JSON.stringify(q.erros).includes('antes da queda')), JSON.stringify(R.queue().map((q) => q.como)));
  await R.send();
  check('app: a fila esvaziou depois de mandar', R.queue().length === 0, JSON.stringify(R.queue().length));
  localStorage.setItem('onlineServer', 'ws://127.0.0.1:9'); // porta fechada: como sem internet
  R.queue().push(JSON.parse(JSON.stringify(R.current())));
  await R.send();
  check('app: sem internet, o relatório fica guardado', R.queue().length === 1);
  R.set(false); R.set(true); R.current().rev = 1; R.current().ini -= 13 * 3600000;
  R.tick();
  check('app: aberto direto por muito tempo, começa outra sessão', R.queue().length === 1 && R.queue()[0].como === 'normal' && Date.now() - R.current().ini < 5000);
  document.getElementById('opt-relatos').click();
  check('app: desligar em Opções apaga o que estava guardado', !R.on() && !R.current() && R.queue().length === 0);
  R.set(true); R.set(false);
  end();
};
/* eslint-enable no-undef */

function launch(fn, server) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-relatos-')), file = path.join(dir, 'pagina.js');
  fs.writeFileSync(file, `const SERVER = ${JSON.stringify(server)};\n(${common})();\n(${fn})();\n`);
  const env = { ...process.env, TELA_PROFILE: 'relatos-teste', TELA_PORT: '47913', TELA_TEST_SCRIPT: file, TELA_TEST_HIDDEN: '1', ELECTRON_ENABLE_LOGGING: '' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(require('electron'), ['.'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'ignore'] });
  const out = [];
  let rest = '', end = false;
  child.stdout.on('data', (b) => {
    rest += b;
    const parts = rest.split(/\r?\n/); rest = parts.pop();
    for (const l of parts) {
      out.push(l);
      const m = /RT (\{.*\})$/.exec(l);
      if (m) { const c = JSON.parse(m[1]); check(c.name, c.ok, c.extra); }
      if (l.endsWith('RT FIM')) end = true;
      if (l.endsWith('RT DERRUBE')) { end = true; child.kill('SIGKILL'); } // só esta cópia de teste
    }
  });
  const limit = setTimeout(() => child.kill(), 45000);
  return new Promise((r) => child.on('exit', () => { clearTimeout(limit); if (!end) check(`a cópia do teste (${fn.name}) chegou ao fim`, false, out.slice(-3).join(' | ')); r(out); }));
}

(async () => {
  // o código do Worker é um módulo ES e o projeto é CommonJS: o Node só abre com o nome .mjs
  const mjs = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tela-relatos-')), 'relatos.mjs');
  fs.copyFileSync(path.join(ROOT, 'online-server', 'src', 'relatos.js'), mjs);
  const srv = await import(pathToFileURL(mjs).href);
  if (!process.argv.includes('--so-app')) { textChecks(); await serverChecks(srv); }
  if (!process.argv.includes('--so-texto')) {
    // o servidor de verdade (a mesma função do Worker) atrás de um HTTP local
    const DB = fakeD1(), got = [];
    const web = http.createServer((req, res) => {
      let body = '';
      req.on('data', (b) => { body += b; }).on('end', async () => {
        got.push(body);
        const r = await srv.receberRelato(new Request(`http://127.0.0.1${req.url}`, { method: req.method, headers: Object.entries(req.headers).filter(([, v]) => typeof v === 'string'), body }), { DB }, { waitUntil() {} });
        res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(await r.text());
      });
    });
    await new Promise((r) => web.listen(0, '127.0.0.1', r));
    // (o servidor cria as tabelas só uma vez, e pode já ter criado no banco da outra parte: neste, cria aqui)
    DB.raw.exec('CREATE TABLE IF NOT EXISTS relatos (ses TEXT PRIMARY KEY, inst TEXT NOT NULL, nome TEXT, app TEXT, rec INTEGER, dados TEXT) WITHOUT ROWID; CREATE TABLE IF NOT EXISTS dias (d TEXT PRIMARY KEY, n INTEGER) WITHOUT ROWID');
    const rows = () => DB.raw.prepare('SELECT * FROM relatos ORDER BY rec').all().map((r) => ({ ...r, dados: JSON.parse(r.dados) }));
    const url = `ws://127.0.0.1:${web.address().port}`;

    const out = await launch(page1, url);
    check('registro: nenhum "[object DOMException]"', !out.some((l) => l.includes('[object DOMException]')) && out.some((l) => /\[page\] sdp \w+: \S/.test(l)));
    const r = rows(), d = r[0] && r[0].dados, all = got.join('\n');
    check('enviado: chegou uma sessão, com o apelido', r.length === 1 && r[0].nome === 'Fulano', JSON.stringify(r.map((x) => x.nome)));
    if (d) {
      check('enviado: peças do PC', d.pc.cpu && d.pc.ram > 0 && d.pc.placas.length > 0 && d.pc.telas.length > 0, JSON.stringify(d.pc));
      const t = d.tela[0] || {};
      check('enviado: a transmissão (modo, jogo, tamanho, fps)', t.modo === 'Nativa direta' && t.via === 'servidor' && t.jogo === 'RDR2.exe' && t.res === '1920x1080' && t.fps === 58 && t.mbps === 9, JSON.stringify(d.tela));
      const b = d.viu.find((v) => v.quem === 'Beltrano') || {};
      check('enviado: o que assistiu (média, travadas, motivo)', b.fps === 40 && b.trav === 2 && b.perda === 5 && b.ping === 60 && b.ruim === 50 && b.mot === 'rede (1)', JSON.stringify(d.viu));
      check('enviado: o que usou', d.fez.clipe === 1 && d.op.tema && d.uso.online >= 0, JSON.stringify([d.fez, d.op, d.uso]));
      check('enviado: em que momento foi o erro', d.erros.length >= 5 && d.erros.every((e) => e.n >= 1 && e.u >= e.p), JSON.stringify(d.erros));
    }
    check('enviado: o motivo das travadas não entrega o apelido de quem não aceitou', !d || d.viu.some((v) => v.quem === 'amigo' && v.mot === 'PC de amigo (1)'), d && JSON.stringify(d.viu));
    const leaks = ['Sicrano', 'ABC234', 'Janela do banco', 'Meu jogo secreto', '26.1.2.3', 'alguem', 'Área de Trabalho', 'x.mp4', 'não pode ir', os.userInfo().username + '\\\\', os.hostname()].filter((x) => all.includes(x));
    check('enviado: nada que não podia (amigo que não aceitou, sala, janela, IP, pasta, o que veio antes do "sim")', got.length === 1 && !leaks.length, `${got.length} envios; ${leaks.join(', ')}`);
    check('enviado: o nome do jogo fica, o de outro programa não', all.includes('ajuste para RDR2.exe não deu; <programa> continua'));
    check('enviado: amigo que aceitou aparece; o que não aceitou vira "amigo"', all.includes('conexão com Beltrano caiu') && all.includes('conexão com amigo caiu: reiniciando (sala <sala>)'));

    DB.raw.exec('UPDATE relatos SET rec = rec - 60000');
    await launch(page2, url);
    await launch(page3, url);
    const profile = path.join(process.env.APPDATA, 'Tela Amigos', 'relatos-teste', 'relato-atual.json');
    check('app: desligado, não sobra cópia no disco', !fs.existsSync(profile), profile);
    const como = rows().map((x) => x.dados.como).sort().join();
    check('enviado: no fim, uma sessão normal, uma queda e a de agora', como === 'aberto,caiu,normal', como);
    web.close();
  }
  console.log(`\n${passed} conferências passaram, ${failed} falharam`);
  process.exit(failed ? 1 : 0);
})();
