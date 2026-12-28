// Relatórios de erros e uso, lado do processo principal: as peças do PC, a limpeza do texto e o envio. Quem junta os
// dados e pede a permissão é a página (renderer/relatos.js); sem o "sim" da pessoa nada disto é chamado.
// O envio sai daqui porque a página só pode abrir WebSocket (Content-Security-Policy do index.html).
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');

const OUR_EXES = ['audiohelper.exe', 'tela amigos.exe', 'electron.exe'];
const CODE_FILE = /\.(js|cjs|mjs|html|css|dll|node|sys|exe)$/i; // arquivos do app e do Windows: o nome ajuda a achar o erro
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const word = (s) => new RegExp(`(?<![\\p{L}\\p{N}])${esc(s)}(?![\\p{L}\\p{N}])`, 'giu');

// Tira do texto o que nunca pode sair: pastas (fica só o nome do arquivo, quando é do app ou do Windows), IP, código da
// sala, nome de janela, e-mail, usuário do Windows e outros programas abertos. Na dúvida, tira.
//   opts.codes / opts.titles   códigos de sala e nomes de janela que apareceram nesta sessão
//   opts.games                 .exe dos jogos (esses vão no relatório)
//   opts.users                 nome de usuário e do PC
function clean(text, opts = {}) {
  const base = (p) => { const b = p.replace(/%20/g, ' ').split(/[\\/]/).pop(); return CODE_FILE.test(b) ? b : '<arquivo>'; };
  let s = String(text == null ? '' : text);
  for (const t of opts.titles || []) if (String(t).trim().length >= 3) s = s.split(t).join('<janela>');
  s = s.replace(/\/sala\/[A-Za-z0-9]+/g, '/sala/<código>');
  for (const c of opts.codes || []) if (c) s = s.replace(word(String(c)), '<sala>');
  s = s.replace(/file:\/\/[^\s)"'<>]*\/([^\s)"'<>/:]*)/g, (_m, b) => base(b));
  // C:\pasta com espaço\arquivo.ext e \\servidor\pasta: até aspas, dois-pontos ou o fim da linha (caminho pode ter espaço),
  // parando antes se começar outro caminho. O que sobra depois da extensão é o resto da frase e fica
  s = s.replace(/(?:(?<![A-Za-z])[A-Za-z]:|\\\\[\w.-]+)[\\/](?:(?!\s[A-Za-z]:[\\/])[^\n\r:"<>|*?])*/g, (m) => {
    const cut = Math.max(m.lastIndexOf('\\'), m.lastIndexOf('/')) + 1;
    const tail = m.slice(cut), ext = /^.*?\.[A-Za-z0-9]{2,5}(?=[\s,;)\]']|$)/.exec(tail);
    return ext ? base(ext[0]) + tail.slice(ext[0].length) : '<pasta>';
  });
  s = s.replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '<email>');
  s = s.replace(/[0-9a-f]{8}-[0-9a-f-]{20,}\.local/gi, '<ip>');
  s = s.replace(/\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b(?::\d+)?/g, '<ip>');
  s = s.replace(/(?<![\w:])(?=[0-9a-f:]*[a-f:]{2})(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])/gi, '<ip>');
  const ok = new Set([...OUR_EXES, ...(opts.games || []).map((g) => String(g).toLowerCase())]);
  s = s.replace(/(Tela Amigos|[^\s\\/:"'<>|*?(]+)\.exe\b/gi, (m) => (ok.has(m.toLowerCase()) ? m : '<programa>'));
  for (const u of opts.users || []) if (u && u.length >= 3) s = s.replace(word(u), '<usuário>');
  return s.replace(/[A-Za-z0-9+/_=-]{48,}/g, '<...>'); // chaves, impressões digitais e afins
}

function users() {
  const out = [os.hostname()];
  try { out.push(os.userInfo().username); } catch {}
  return out;
}

// limpa o relatório inteiro. O apelido fica como a pessoa escreveu (é por ele que ela aparece), e os dos amigos também
// (a página só põe os de quem aceitou enviar)
function cleanReport(d, opts) {
  const all = { ...opts, users: users() };
  const walk = (v, key) => {
    if (typeof v === 'string') return key === 'nome' || key === 'quem' ? v : clean(v, key === 't' ? all : opts);
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  // o nome da placa de vídeo também mora numa chave "nome": sem problema, é nome de peça
  return walk(d, '');
}

// nome e versão do driver das placas de vídeo, do registro do Windows (o Chromium só dá os números delas)
function gpuNames() {
  const KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}';
  const ask = (value) => new Promise((resolve) => {
    execFile('reg.exe', ['query', KEY, '/s', '/v', value], { windowsHide: true, timeout: 5000 }, (_e, out) => {
      const found = {};
      let at = '';
      for (const l of String(out || '').split(/\r?\n/)) {
        const k = /\\(\d{4})\s*$/.exec(l), v = /REG_SZ\s+(.+?)\s*$/.exec(l);
        if (k) at = k[1]; else if (v && at) found[at] = v[1];
      }
      resolve(found);
    });
  });
  return Promise.all([ask('DriverDesc'), ask('DriverVersion')])
    .then(([names, vers]) => Object.keys(names).map((k) => ({ nome: names[k], driver: vers[k] || '' })), () => []);
}

let pc = null; // não muda com o app aberto (só as telas)
async function pcInfo() {
  const { screen } = require('electron');
  const cpus = os.cpus();
  if (!pc) pc = { win: os.release(), cpu: ((cpus[0] && cpus[0].model) || '').trim(), nucleos: cpus.length, ram: Math.round(os.totalmem() / 2 ** 30), placas: await gpuNames() };
  const telas = screen.getAllDisplays().map((d) =>
    `${Math.round(d.size.width * d.scaleFactor)}x${Math.round(d.size.height * d.scaleFactor)} ${Math.round(d.displayFrequency || 0)} Hz ${Math.round(d.scaleFactor * 100)}%`);
  return { ...pc, telas };
}

// devolve o número da resposta (0 = não chegou lá: sem internet, servidor fora)
async function send(server, report, opts = {}) {
  const url = new URL(server);
  const local = process.env.TELA_TEST_SCRIPT && url.hostname === '127.0.0.1';
  if (url.protocol !== 'https:' && !local) throw new Error('endereço inválido');
  const body = JSON.stringify(cleanReport(report, opts));
  try {
    const r = await require('electron').net.fetch(`${url.origin}/relatos`, {
      method: 'POST', body, headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000), credentials: 'omit',
    });
    return r.status;
  } catch { return 0; }
}

// A sessão de agora, num arquivo deste PC: é o que sobra se o app cair. O localStorage da página não serve, porque só vai
// para o disco alguns segundos depois (uma queda perdia o último erro, e fechar direito parecia uma queda).
function keeper(file) {
  let kept = null;   // a última cópia que a página mandou
  let left;          // a sessão que terminou antes desta página: { cur, normal }
  const store = (normal) => { try { fs.writeFileSync(file, JSON.stringify({ cur: kept, normal })); } catch {} };
  const fromDisk = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
  return {
    // cur null: a pessoa desligou o envio (apaga tudo)
    keep(cur, normal) {
      if (left === undefined) left = fromDisk();
      kept = cur;
      if (cur) store(normal); else { left = null; try { fs.rmSync(file, { force: true }); } catch {} }
    },
    // a página acabou de abrir e pergunta se sobrou uma sessão (só responde uma vez)
    left() {
      if (left === undefined) left = fromDisk();
      const r = left || (kept ? { cur: kept, normal: true } : null); // (só recarregou a página)
      left = null; kept = null;
      return r && r.cur ? r : null;
    },
    crashed() { if (kept) { left = { cur: kept, normal: false }; kept = null; } }, // só a interface caiu: o app continua aberto
    closing() { if (kept) store(true); },
  };
}

module.exports = { clean, cleanReport, pcInfo, send, keeper };
