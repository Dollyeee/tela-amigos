// Novidades: a tela que conta o que mudou em cada versão (os textos ficam em changelog.js).
// - Abre sozinha UMA vez depois de cada atualização: o app guarda a última versão cujas novidades a pessoa já
//   fechou e, ao abrir, mostra só as entradas mais novas que ela.
// - Instalação nova não abre nada: para quem acabou de chegar não há "o que mudou".
// - Fica sempre à mão em "Novidades", no rodapé da tela de entrada (aí mostra todas as versões).
(() => {
  const KEY = 'newsSeen'; // última versão cujas novidades a pessoa já fechou
  const LOG = window.CHANGELOG || [];
  const read = (k) => { try { return localStorage.getItem(k) || ''; } catch { return ''; } };
  const write = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
  const modal = () => document.getElementById('news-modal');
  const body = () => document.getElementById('news-body');

  // compara "1.0.9" com "1.0.10" pelos números, não pelas letras
  const cmp = (a, b) => {
    const x = String(a).split('.').map((n) => parseInt(n, 10) || 0);
    const y = String(b).split('.').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0);
    return 0;
  };

  // O que mostrar ao abrir o app.
  //   seen: a última versão vista (vazio = este PC nunca fechou a tela de novidades)
  //   known: a pessoa já usava o app antes (tem nome guardado); sem isso é instalação nova
  function pending(log, seen, current, known) {
    const have = log.filter((e) => cmp(e.v, current) <= 0); // nunca a novidade de uma versão mais nova que o app
    if (!seen) return known ? have : [];
    return have.filter((e) => cmp(e.v, seen) > 0);
  }

  // texto simples; "**assim**" vira negrito
  function fill(el, str) {
    String(str).split('**').forEach((part, i) => {
      if (!part) return;
      if (i % 2) { const b = document.createElement('b'); b.textContent = part; el.appendChild(b); }
      else el.appendChild(document.createTextNode(part));
    });
    return el;
  }
  const make = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) fill(el, text);
    return el;
  };

  // galeria de temas (a mesma da janela "Escolher tema", em tema-escolha.js): clicar troca o tema na hora
  const gallery = () => window.ThemePicker.gallery();
  function markTheme() {
    const b = body();
    if (b && window.ThemePicker) window.ThemePicker.mark(b);
  }

  // passo a passo de uma mecânica: um print por passo, com o lugar de clicar marcado (scripts/news-prints.js)
  function howTo(h) {
    const box = make('div', 'news-how');
    box.appendChild(make('h4', 'news-how-title', h.title));
    const steps = make('div', 'news-steps');
    h.steps.forEach((s, i) => {
      const fig = make('figure', 'news-step');
      fig.title = 'Clique para aumentar ou diminuir';
      fig.onclick = () => fig.classList.toggle('big');
      const img = document.createElement('img');
      img.src = `news/${s.img}.jpg`;
      img.alt = s.text.replace(/\*\*/g, '');
      img.loading = 'lazy';
      img.draggable = false;
      img.onerror = () => img.remove(); // sem o print, fica o texto do passo
      const cap = make('figcaption');
      cap.append(make('span', 'news-step-n', String(i + 1)), make('span', '', s.text));
      fig.append(img, cap);
      steps.appendChild(fig);
    });
    box.appendChild(steps);
    return box;
  }

  // a galeria de temas aparece uma vez só, mesmo quando mais de uma versão pede (quem pulou versões)
  let galleryShown = false;
  function entry(e) {
    const s = make('section', 'news-entry');
    s.appendChild(make('p', 'news-kicker', `Versão ${e.v}`));
    s.appendChild(make('h3', 'news-title', e.title));
    if (e.text) s.appendChild(make('p', 'news-text', e.text));
    if (e.themes && !galleryShown && window.Themes && window.Themes.list.length > 1) { galleryShown = true; s.appendChild(gallery()); }
    const list = (items) => {
      const ul = make('ul', 'news-list');
      for (const it of items) ul.appendChild(make('li', '', it));
      if (items.length) s.appendChild(ul);
    };
    const items = e.items || [];
    if (e.how && e.how.length) { // o último item ('toddy bucha') continua fechando a versão, depois do passo a passo
      list(items.slice(0, -1));
      for (const h of e.how) s.appendChild(howTo(h));
      s.appendChild(make('p', 'news-how-note', 'Os prints são do tema Clássico. No seu tema, a cara e o lugar dos botões podem mudar um pouco.'));
      list(items.slice(-1));
    } else list(items);
    return s;
  }

  let version = '';        // versão do app (o init pergunta ao processo principal)
  let markOnClose = false; // aberta sozinha depois de atualizar: ao fechar, fica como vista
  const isOpen = () => { const m = modal(); return !!m && !m.classList.contains('hidden'); };

  // list: as entradas a mostrar (sem nada: todas). auto: aberta sozinha depois de uma atualização
  function open({ list = LOG, auto = false } = {}) {
    const m = modal();
    const b = body();
    if (!m || !b) return;
    b.textContent = '';
    if (!list.length) b.appendChild(make('p', 'news-text', 'Nenhuma novidade registrada ainda.'));
    galleryShown = false;
    for (const e of list) b.appendChild(entry(e));
    markTheme();
    markOnClose = auto;
    m.classList.remove('hidden');
    b.scrollTop = 0;
    const ok = document.getElementById('news-ok');
    if (ok) ok.focus({ preventScroll: true }); // Enter fecha
  }
  function close() {
    if (!isOpen()) return;
    modal().classList.add('hidden');
    if (markOnClose && version) write(KEY, version);
    markOnClose = false;
  }

  // Ao abrir o app: mostra o que há de novo desde a última vez (ou só anota a versão, se não há nada a mostrar).
  // Devolve as entradas mostradas.
  function check({ known, current = version } = {}) {
    version = current;
    if (!version) return [];
    const seen = read(KEY);
    const list = pending(LOG, seen, version, known);
    if (list.length) open({ list, auto: true });
    else if (seen !== version) write(KEY, version);
    return list;
  }

  async function init() {
    const m = modal();
    if (!m) return;
    const known = !!read('name'); // lido antes de qualquer espera: quem nunca entrou numa sala é instalação nova
    const ok = document.getElementById('news-ok');
    if (ok) ok.onclick = close;
    m.addEventListener('mousedown', (e) => { if (e.target === m) close(); });
    const link = document.getElementById('btn-news');
    if (link) link.onclick = () => open();
    if (window.Themes) window.Themes.onChange(markTheme);
    let testing = false;
    try {
      [version, testing] = await Promise.all([window.native.appVersion(), window.native.testing()]);
    } catch (e) { console.warn('novidades:', e && e.message); return; }
    // cópia aberta por um script de teste: nada de abrir sozinha por cima do que o teste confere
    if (!testing) check({ known });
  }

  window.News = { init, open, close, isOpen, check, pending, cmp, KEY };
})();
