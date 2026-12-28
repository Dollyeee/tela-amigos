// Envio de erros e uso: ajuda quem faz o app a achar os problemas sem precisar pedir diagnóstico para cada pessoa.
// - Só com permissão: uma janela pergunta uma vez; depois a chave fica em Opções. Sem o "sim", nada é juntado nem enviado.
// - Vai: erros e avisos do registro (juntos e contados), versão, peças do PC, jogo aberto, tempo e qualidade das
//   transmissões, o que foi usado no app, com o apelido. O app aberto uma vez = um relatório ("sessão").
// - Nunca vai: imagem, som, chat, IP, código da sala, nome de janela, pasta. A limpeza do texto é no processo principal
//   (src/reports.js), logo antes do envio. Amigo que não aceitou enviar aparece como "amigo", sem o apelido.
// - Vai de 10 em 10 minutos, sempre com o total da sessão (repetir não conta nada duas vezes). O que não foi por falta de
//   internet, ou porque o app fechou ou caiu, vai na próxima vez que abrir.
// Quem recebe: online-server/src/relatos.js.
window.Relatos = (() => {
  const KEY = 'relatos'; // '1' aceitou, '0' não quis; sem nada = ainda não respondeu
  const ID = 'relatosId';
  const TICK = 10000, FIRST = 90000, EVERY = 600000, SAVE = 60000;
  const LONG = 12 * 3600000; // app aberto direto (na bandeja): começa outra sessão, senão uma só juntaria semanas
  const MAX_ERRORS = 40, MAX_TEXT = 500, MAX_ROWS = 12, MAX_QUEUE = 5;
  const el = (id) => document.getElementById(id);
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch {} };
  const parse = (s, d) => { try { return JSON.parse(s) || d; } catch { return d; } };

  let env = null;      // o que o app.js conta sobre o momento (init)
  let version = '', pc = null;
  let cur = null;      // a sessão de agora
  let queue = [];      // sessões anteriores que ainda não foram entregues
  let ready = false;   // já buscou o que sobrou da última vez (antes disso não grava por cima)
  let last = null;     // o último retrato do momento (env.now())
  let lastTick = 0, lastSave = 0, lastSend = 0, sentRev = -1, sending = false, saveSoon = null;

  const on = () => read(KEY) === '1';
  const answered = () => read(KEY) != null;
  const fresh = () => ({ ses: crypto.randomUUID(), ini: Date.now(), fim: Date.now(), rev: 0, como: 'aberto', uso: {}, tela: {}, viu: {}, fez: {}, erros: {}, mais: 0, nomes: {}, codes: [], titles: [], jogos: [] });
  function installId() {
    let id = read(ID);
    if (!/^[0-9a-f-]{36}$/.test(id || '')) { id = crypto.randomUUID(); write(ID, id); }
    return id;
  }

  // ---------------------------------------------------------------- juntar
  // aviso ou erro do registro (o console do app.js chama): iguais contam juntos, mesmo com números diferentes
  function log(level, text) {
    if (!cur) return;
    let t = String(text).replace(/file:\/\/\S*\/([\w.-]+\.js)/g, '$1'); // "app.js:123:45" em vez do caminho inteiro
    if (t.length > MAX_TEXT) t = `${t.slice(0, MAX_TEXT).replace(/\S*$/, '')}...`; // (sem cortar uma palavra no meio)
    const key = `${level}|${t.replace(/\d+/g, '#').slice(0, 200)}`, now = Date.now();
    let e = cur.erros[key];
    if (!e) {
      if (Object.keys(cur.erros).length >= MAX_ERRORS) { cur.mais++; touch(); return; }
      e = cur.erros[key] = { nv: level === 'error' ? 'erro' : 'aviso', t, n: 0, p: now, u: now, q: where() };
    }
    e.n++; e.u = now;
    names();
    touch();
  }
  function touch() {
    cur.rev++; cur.fim = Date.now();
    if (!saveSoon) saveSoon = setTimeout(save, 2000); // se o app cair logo depois de um erro, ele não se perde
  }
  // o que a pessoa estava fazendo na hora do erro
  function where() {
    const s = last;
    if (!s) return '';
    return [s.sala ? `sala ${s.sala}` : 'fora da sala', s.tela && `transmitindo (${s.tela.modo})`, s.viu.length && `assistindo ${s.viu.length}`, s.jogo].filter(Boolean).join(' · ');
  }
  const keep = (list, v, max) => { if (v && !list.includes(v)) { list.push(v); if (list.length > max) list.shift(); } };
  // quem é quem: o apelido de um amigo só vai se ele também aceitou; os códigos e as janelas são para apagar do texto
  function names() {
    if (!cur || !env) return;
    let n;
    try { n = env.names(); } catch { return; }
    for (const [name, ok] of n.friends) if (name && (name in cur.nomes || Object.keys(cur.nomes).length < 60)) cur.nomes[name] = !!ok;
    for (const c of n.codes) keep(cur.codes, c, 30);
    for (const t of n.titles) keep(cur.titles, t, 60);
  }
  function did(what) {
    if (!cur) return;
    cur.fez[what] = (cur.fez[what] || 0) + 1;
    touch();
  }
  const row = (map, key, init) => map[key] || (Object.keys(map).length < MAX_ROWS ? (map[key] = init) : null);

  function tick() {
    const now = Date.now(), sec = Math.min(30, (now - lastTick) / 1000), since = lastTick; // PC suspenso não conta como uso
    lastTick = now;
    if (!cur || !env) return;
    let s;
    try { s = env.now(since); } catch { return; }
    last = s;
    if (s.jogo) keep(cur.jogos, s.jogo, 20);
    names();
    const add = (k, v) => { cur.uso[k] = (cur.uso[k] || 0) + v; };
    add('aberto', sec);
    if (s.sala) { add(s.sala, sec); cur.uso.amigos = Math.max(cur.uso.amigos || 0, s.amigos); cur.rev++; cur.fim = now; }
    if (s.tela) {
      add('transm', sec);
      const t = s.tela, r = row(cur.tela, [t.modo, t.via, t.res, t.pede, t.cod, t.enc, s.jogo].join('|'), { modo: t.modo, via: t.via, res: t.res, pede: t.pede, cod: t.cod, enc: t.enc, placa: t.placa, cap: t.cap, jogo: s.jogo, s: 0, n: 0, fps: 0, fpsMin: 1e6, mbps: 0, perdidos: 0 });
      if (r) {
        r.s += sec; r.cap = t.cap || r.cap;
        if (t.fps != null) { r.n++; r.fps += t.fps; r.fpsMin = Math.min(r.fpsMin, t.fps); r.mbps += t.mbps || 0; r.perdidos += t.perdidos || 0; }
      }
    }
    if (s.viu.length) add('assist', sec);
    for (const v of s.viu) {
      const r = row(cur.viu, `${v.quem}|${v.via}`, { quem: v.quem, via: v.via, s: 0, n: 0, fps: 0, trav: 0, perda: 0, ping: 0, pn: 0, alt: 0, ruim: 0, mot: {} });
      if (!r) continue;
      r.s += sec; r.alt = v.alt || r.alt;
      for (const p of v.pontos) { // um ponto a cada 2 s (o mesmo do gráfico de qualidade)
        r.n++; r.fps += p.fps; r.trav += p.fz; r.perda += p.loss;
        if (p.rtt != null) { r.pn++; r.ping += p.rtt; }
        if (p.level === 'bad') r.ruim++;
        if (p.short && (p.short in r.mot || Object.keys(r.mot).length < 12)) r.mot[p.short] = (r.mot[p.short] || 0) + 1;
      }
    }
    if (!s.sala && cur.rev && now - cur.ini > LONG) { stamp(); cur.como = 'normal'; queue = [...queue, cur].slice(-MAX_QUEUE); cur = null; begin(); }
    if (now - lastSave >= SAVE) { mainErrors(); save(); }
    if (now - lastSend >= EVERY) send();
  }
  // erros do processo principal (a interface que caiu, a placa de vídeo que reiniciou...)
  async function mainErrors() {
    try { for (const e of await window.native.reportErrors()) log(e.level, `principal: ${e.text}`); } catch {}
  }

  // ---------------------------------------------------------------- guardar e enviar
  function save() {
    clearTimeout(saveSoon); saveSoon = null;
    lastSave = Date.now();
    if (cur && ready && on()) window.native.keepReport(JSON.stringify({ cur, queue })); // vai para um arquivo (src/reports.js)
  }
  const avg = (sum, n, d = 1) => (n ? Math.round((sum / n) * 10 ** d) / 10 ** d : 0);

  // o relatório como ele sai daqui (falta só a limpeza do texto)
  function build(c) {
    const hide = Object.entries(c.nomes).filter(([, ok]) => !ok).map(([n]) => n).sort((a, b) => b.length - a.length);
    const re = hide.length ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${hide.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})(?![\\p{L}\\p{N}])`, 'gu') : null;
    const anon = (s) => (re ? String(s).replace(re, 'amigo') : s);
    return {
      v: 1, inst: installId(), ses: c.ses, nome: c.nome || 'sem nome', app: c.app || version, ini: c.ini, fim: c.fim, como: c.como, pc: c.pc || pc || {},
      uso: Object.fromEntries(Object.entries(c.uso).map(([k, v]) => [k, Math.round(v)])),
      tela: Object.values(c.tela).map(({ n, ...r }) => ({ ...r, s: Math.round(r.s), fps: avg(r.fps, n), fpsMin: n ? r.fpsMin : 0, mbps: avg(r.mbps, n), perdidos: avg(r.perdidos, n) })),
      viu: Object.values(c.viu).map(({ n, pn, mot, ...r }) => ({
        ...r, quem: c.nomes[r.quem] ? r.quem : 'amigo', s: Math.round(r.s), fps: avg(r.fps, n), perda: avg(r.perda * 100, n), ping: avg(r.ping, pn, 0), ruim: avg(r.ruim * 100, n, 0),
        mot: Object.entries(mot).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, x]) => `${anon(k)} (${x})`).join(', '),
      })),
      fez: c.fez, op: c.op || {},
      erros: Object.values(c.erros).map((e) => ({ ...e, t: anon(e.t) })), mais: c.mais,
    };
  }
  // 'ok' = entregue; 'drop' = o servidor nunca vai aceitar este; 'keep' = tenta mais tarde
  async function deliver(c) {
    const games = [...new Set(Object.values(c.tela).map((t) => t.jogo).filter(Boolean).concat(c.jogos || []))]; // (os únicos .exe que podem ir)
    let st = 0;
    try { st = await window.native.sendReport(env.server(), build(c), { codes: c.codes, titles: c.titles, games }); } catch { return 'keep'; }
    return st >= 200 && st < 300 ? 'ok' : [400, 403, 413].includes(st) ? 'drop' : 'keep';
  }
  async function send() {
    if (sending || !on() || !env) return;
    sending = true;
    lastSend = Date.now();
    try {
      while (queue.length) { // primeiro os que ficaram para trás
        const first = queue[0];
        if (await deliver(first) === 'keep') return;
        queue = queue.filter((x) => x !== first);
        save();
      }
      await mainErrors();
      if (!cur || cur.rev === sentRev) return;
      stamp();
      const rev = cur.rev;
      if (await deliver(cur) !== 'keep') sentRev = rev;
    } finally { sending = false; if (!on()) forget(); } // desligou no meio de um envio
  }
  // o que descreve a sessão inteira (fica junto, para o caso de ela só ir na próxima vez que o app abrir)
  function stamp() {
    if (!cur || !env) return;
    cur.nome = env.name(); cur.app = version; cur.pc = pc; cur.op = env.options();
  }

  // ---------------------------------------------------------------- ligar, desligar e perguntar
  function begin() {
    if (cur) return;
    cur = fresh(); sentRev = -1; lastTick = Date.now();
  }
  // a sessão anterior: se o app não fechou direito, isso também é informação. Vai mais uma vez, agora completa
  async function recoverLast() {
    let left = null;
    try { left = await window.native.leftReport(); } catch {}
    const kept = parse(left && left.cur, {}), old = kept.cur, valid = (x) => !!(x && x.ses && x.erros && x.nomes && x.tela && x.viu && x.uso);
    ready = true;
    if (!on()) return;
    if (valid(old)) old.como = left.normal ? 'normal' : 'caiu';
    queue = [...(Array.isArray(kept.queue) ? kept.queue : []), old].filter(valid).slice(-MAX_QUEUE);
    save();
  }
  function forget() { cur = null; queue = []; clearTimeout(saveSoon); saveSoon = null; window.native.keepReport(null); }

  function set(yes) {
    write(KEY, yes ? '1' : '0');
    if (yes) {
      window.native.reportErrors().catch(() => {}); // o que o processo principal anotou antes do "sim" não conta
      ready = true; begin(); stamp();
      lastSend = Date.now() - EVERY + FIRST;
    } else forget();
    paint();
    if (env) env.changed(yes);
  }
  function paint() { const o = el('opt-relatos'); if (o) o.checked = on(); }
  const isOpen = () => !el('relatos-modal').classList.contains('hidden');
  function open() { el('relatos-modal').classList.remove('hidden'); }
  function answer(yes) { el('relatos-modal').classList.add('hidden'); set(yes); }

  // a pergunta espera a vez dela: nunca por cima de outra janela, do tour, de um jogo ou com a transmissão no ar
  function askWhenFree() {
    const t = setInterval(() => {
      if (answered()) { clearInterval(t); return; }
      if (isOpen() || !env.free()) return;
      clearInterval(t);
      open();
    }, 1500);
  }

  async function init(e) {
    env = e;
    el('relatos-yes').onclick = () => answer(true);
    el('relatos-no').onclick = () => answer(false);
    el('opt-relatos').onchange = () => set(el('opt-relatos').checked);
    paint();
    let testing = true;
    try { [version, testing] = await Promise.all([window.native.appVersion(), window.native.testing()]); } catch {}
    try { pc = await window.native.pcInfo(); } catch {}
    if (cur) stamp();
    if (!testing && !answered()) askWhenFree();
  }

  if (on()) { recoverLast(); begin(); } // já na abertura: um erro ao carregar a página também conta
  lastSend = Date.now() - EVERY + FIRST;
  setInterval(tick, TICK);
  window.addEventListener('pagehide', () => { if (cur) { stamp(); save(); } }); // o que juntou desde a última cópia

  return { init, log, did, on, answered, set, open, answer, isOpen, send, tick, build, current: () => cur, queue: () => queue, save };
})();
