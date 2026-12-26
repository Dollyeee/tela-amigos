// "Uso do PC": um quadrinho por cima da sala com quanto a transmissão e o app estão usando de processador, memória e
// placa de vídeo, e o PC inteiro para comparar. Liga em Opções; dá para arrastar pelo título (o lugar fica guardado).
// Quem mede é o auxiliar (audio-helper/Usage.cs), a cada 2 s e só com o quadrinho à vista: com a janela minimizada, na
// bandeja ou fora da sala ninguém pede nada, e ele larga os contadores do Windows.
// Transmissão = o auxiliar (captura e codificação). No modo adaptativo e no Chromium o vídeo de cada amigo é codificado
// dentro do app: essa parte entra na linha do app, e o quadrinho avisa.
window.Uso = (() => {
  const EVERY = 2000;
  const read = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  let env = { seen: () => true, sharing: () => false, inApp: () => false };
  let on = false, card = null, timer = null, run = 0, last = null, err = false;

  const n1 = (v) => (v < 10 ? (Math.round(v * 10) / 10).toFixed(1) : String(Math.round(v))).replace('.', ',');
  const pct = (v) => (v == null ? '…' : `${n1(v)}%`);
  const gb = (mb) => n1(mb / 1024);
  const mem = (mb) => (mb == null ? '–' : mb >= 1000 ? `${gb(mb)} GB` : `${Math.round(mb)} MB`);
  const of = (mb, total) => (mb == null ? '–' : total ? `${gb(mb)} de ${gb(total)} GB` : mem(mb));

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

  function build() {
    card = el('section', 'uso'); card.id = 'uso-card'; card.setAttribute('aria-label', 'Uso do PC');
    const head = el('header', 'uso-head'); head.title = 'Arraste para mudar de lugar';
    const x = el('button', 'uso-x', '×'); x.type = 'button'; x.title = 'Esconder (volta em Opções → Uso do PC)'; x.onclick = () => set(false);
    head.append(el('b', '', 'Uso do PC'), x);
    card.append(head, el('div', 'uso-body'));
    document.body.appendChild(card);
    place(saved());
    head.addEventListener('pointerdown', (e) => {
      if (e.button || e.target === x) return;
      const r = card.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top;
      try { head.setPointerCapture(e.pointerId); } catch {}
      const move = (m) => place({ x: m.clientX - dx, y: m.clientY - dy });
      const up = () => {
        head.removeEventListener('pointermove', move); head.removeEventListener('pointerup', up); head.removeEventListener('pointercancel', up);
        const b = card.getBoundingClientRect(); write('usoPos', JSON.stringify({ x: Math.round(b.left), y: Math.round(b.top) }));
      };
      head.addEventListener('pointermove', move); head.addEventListener('pointerup', up); head.addEventListener('pointercancel', up);
    });
  }
  function saved() { try { const p = JSON.parse(read('usoPos') || 'null'); return p && Number.isFinite(p.x) && Number.isFinite(p.y) ? p : null; } catch { return null; } }
  // sem lugar guardado: canto de cima, à direita (style.css). Nunca sai da janela
  function place(p) {
    if (!card || !p) return;
    const w = card.offsetWidth || 320, h = card.offsetHeight || 140;
    card.style.left = `${Math.max(4, Math.min(innerWidth - w - 4, p.x))}px`;
    card.style.top = `${Math.max(4, Math.min(innerHeight - h - 4, p.y))}px`;
    card.style.right = 'auto';
  }
  window.addEventListener('resize', () => place(saved()));

  function paint() {
    if (!card) return;
    const body = card.querySelector('.uso-body');
    body.textContent = '';
    if (!last) { body.appendChild(el('p', 'uso-note', err ? 'Não deu para medir neste PC.' : 'Medindo...')); return; }
    const u = last.u, t = el('div', 'uso-table');
    const row = (cls, name, title, cells) => { const r = el('div', `uso-row ${cls}`); r.title = title; r.append(el('span', 'uso-name', name), ...cells.map((c) => el('span', '', c))); t.appendChild(r); };
    row('uso-cols', '', 'Placa: a parte mais ocupada dela (3D, codificar ou decodificar vídeo), como no Gerenciador de Tarefas. VRAM: a memória da placa.', ['CPU', 'RAM', 'Placa', 'VRAM']);
    const cells = (r) => [pct(r.cpu), mem(r.ram), pct(r.gpu), mem(r.vram)];
    row(env.sharing() ? 'uso-live' : 'uso-live uso-off', 'Transmissão', 'A captura e a codificação da sua tela (e o som)', cells(u.live));
    row('uso-app', 'App', 'A janela do app e as telas dos amigos', cells(u.app));
    body.appendChild(t);
    // o PC inteiro vai em duas linhas de texto: "27,8 de 31,9 GB" não cabe nas colunas
    const pc = el('p', 'uso-pc'); pc.title = u.card || '';
    pc.append(el('b', '', 'PC inteiro'), ` CPU ${pct(u.pc.cpu)} · RAM ${of(u.pc.ram, u.ramTotal)}`, el('br'), `Placa ${pct(u.pc.gpu)} · VRAM ${of(u.pc.vram, u.vramTotal)}`);
    body.appendChild(pc);
    if (env.sharing() && env.inApp()) body.appendChild(el('p', 'uso-note', 'Neste modo, o vídeo de cada amigo é codificado pelo App.'));
  }

  const visible = () => on && env.seen() && !document.querySelector('#room').classList.contains('hidden');
  async function tick(mine) {
    timer = null;
    if (!on || mine !== run) return;
    if (visible()) {
      let m = null;
      try { m = await window.Helper.usage(await window.native.appPids()); } catch {}
      if (!on || mine !== run) return;
      if (m && m.type === 'usage') { last = { at: Date.now(), u: m.usage }; err = false; } else { err = true; last = null; }
      paint();
    }
    // a primeira leitura ainda não tem os números "por segundo": a segunda vem logo
    timer = setTimeout(tick, last && last.u.pc.cpu == null ? 1000 : EVERY, mine);
  }

  function set(want) {
    want = !!want;
    write('uso', want ? '1' : '0');
    const sw = document.querySelector('#opt-uso');
    if (sw) sw.checked = want;
    if (want === on) return;
    on = want; run++;
    clearTimeout(timer); timer = null;
    if (on) { last = null; err = false; build(); paint(); place(saved()); tick(run); }
    else if (card) { card.remove(); card = null; }
  }

  function init(o) {
    env = { ...env, ...o };
    const sw = document.querySelector('#opt-uso');
    sw.onchange = () => set(sw.checked);
    set(read('uso') === '1');
  }

  // a última leitura (até 1 min atrás), para o diagnóstico
  return { init, set, last: () => (last && Date.now() - last.at < 60000 ? last.u : null) };
})();
