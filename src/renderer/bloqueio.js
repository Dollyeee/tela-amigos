// "Bloquear sons": os programas que NÃO vão no "Todo o som do PC" (além do Discord, que nunca vai).
// - A lista mostra quem está com som aberto agora; ligar a chave bloqueia. Fica guardada pelo nome do .exe e vale nas
//   próximas transmissões (por isso o programa bloqueado continua na lista mesmo fechado).
// - Vale na hora, inclusive com a transmissão no ar: o auxiliar para de capturar o programa (não é volume zero).
// - Abre pela janela de compartilhar e por Ajustes, durante a transmissão. "Pronto", Esc ou clique fora fecham.
window.SoundBlock = (() => {
  const KEY = 'audioBlock'; // [{ exe, name }]
  const el = (id) => document.getElementById(id);
  const isOpen = () => !el('block-modal').classList.contains('hidden');
  let changed = () => {}; // quem mostra a lista em outro lugar (aviso e resumo da janela de compartilhar)
  let timer = null, asked = 0;

  function list() {
    try {
      const l = JSON.parse(localStorage.getItem(KEY));
      return Array.isArray(l) ? l.filter((x) => x && typeof x.exe === 'string' && x.exe) : [];
    } catch { return []; }
  }
  const exes = () => list().map((x) => x.exe);
  const nameOf = (x) => x.name || x.exe.replace(/\.exe$/i, '');

  function set(exe, name, on) {
    const l = list().filter((x) => x.exe !== exe);
    if (on) { l.push({ exe, name }); window.Relatos.did('bloqueio'); }
    localStorage.setItem(KEY, JSON.stringify(l));
    window.Helper.audioBlock(exes());
    paintButtons();
    changed();
  }

  function paintButtons() {
    const n = list().length;
    for (const id of ['btn-block', 'adj-block']) el(id).textContent = n ? `Bloquear sons (${n})` : 'Bloquear sons';
  }

  // "Discord, Chrome e Spotify" (para o aviso da janela de compartilhar)
  function summary() {
    const names = ['Discord', ...list().map(nameOf)];
    if (names.length > 4) return `${names.slice(0, 3).join(', ')} e mais ${names.length - 3}`;
    return names.length > 1 ? `${names.slice(0, -1).join(', ')} e ${names[names.length - 1]}` : names[0];
  }

  // os que tocam som agora + os bloqueados que estão fechados; os que nunca vão ficam por último
  function rowsFrom(sources) {
    const open = sources.map((s) => ({ exe: s.exe, name: s.name, never: !!s.never, opened: s.opened || '' }));
    const closed = list().filter((x) => !open.some((s) => s.exe === x.exe)).map((x) => ({ exe: x.exe, name: nameOf(x), closed: true }));
    const rows = [...open.filter((s) => !s.never), ...closed].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    return [...rows, ...open.filter((s) => s.never)];
  }

  function paintRows(rows) {
    const box = el('block-list');
    const blocked = new Set(exes());
    const key = JSON.stringify(rows);
    if (box.dataset.key === key) { // nada mudou: só confere as chaves (não refaz a lista embaixo do mouse)
      for (const i of box.querySelectorAll('input')) i.checked = i.disabled || blocked.has(i.dataset.exe);
      return;
    }
    const focus = box.contains(document.activeElement) ? document.activeElement.dataset.exe : '';
    box.dataset.key = key;
    box.textContent = '';
    if (!rows.length) {
      const p = document.createElement('p');
      p.className = 'muted';
      p.textContent = 'Nenhum programa com som aberto agora.';
      box.appendChild(p);
    }
    for (const r of rows) {
      const row = document.createElement('label');
      row.className = 'sound-toggle switch block-row';
      row.title = r.exe;
      const text = document.createElement('span');
      const name = document.createElement('b');
      name.textContent = r.name;
      text.appendChild(name);
      const why = r.never ? 'nunca vai' : r.closed ? 'fechado agora' : r.opened ? `também não vai: foi ele que abriu ${r.opened}` : '';
      if (why) {
        const note = document.createElement('small');
        note.className = 'muted';
        note.textContent = why;
        text.appendChild(note);
      }
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.dataset.exe = r.exe;
      input.disabled = !!r.never;
      input.checked = !!r.never || blocked.has(r.exe);
      input.onchange = () => { set(r.exe, r.name, input.checked); refresh(250); };
      row.append(text, input);
      box.appendChild(row);
      if (focus && focus === r.exe) input.focus();
    }
  }

  // programas abrem, fecham e começam a tocar: a lista se atualiza enquanto a janela está aberta
  function refresh(wait = 0) {
    clearTimeout(timer);
    timer = setTimeout(async () => {
      const mine = ++asked;
      const res = await window.Helper.audioSources();
      if (mine !== asked || !isOpen()) return; // fechou, ou outro pedido saiu depois deste
      if (res.type === 'audio-sources') paintRows(rowsFrom(res.sources || []));
      else if (!el('block-list').dataset.key) el('block-list').textContent = 'Não deu para ver os programas agora. Tentando de novo...';
      refresh(3000);
    }, wait);
  }

  function open() {
    const box = el('block-list');
    delete box.dataset.key;
    box.textContent = 'Procurando os programas com som...';
    el('block-clips').classList.toggle('hidden', localStorage.getItem('clipSys') === '0');
    el('block-modal').classList.remove('hidden');
    refresh();
  }
  function close() {
    clearTimeout(timer);
    asked++;
    el('block-modal').classList.add('hidden');
  }

  function init(onChange) {
    changed = onChange || changed;
    el('btn-block').onclick = open;
    el('adj-block').onclick = open;
    el('block-ok').onclick = close;
    el('block-modal').addEventListener('mousedown', (e) => { if (e.target === el('block-modal')) close(); });
    paintButtons();
  }

  return { init, open, close, isOpen, list, exes, summary };
})();
