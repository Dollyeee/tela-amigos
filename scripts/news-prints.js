// Prints do passo a passo das Novidades (campo "how" do src/renderer/changelog.js): abre uma cópia escondida do app numa
// sala com amigos de mentira (o theme-shots), arruma cada cena, marca onde clicar com um contorno e recorta em volta.
// Nada do PC aparece: os programas, as telas e os amigos são inventados.
//   node scripts/news-prints.js 1.0.80        lê scripts/news-prints/1.0.80.js e grava src/renderer/news/<file>.jpg
// Cada cena: { file, mark (onde clicar: seletor, função ou uma lista deles), w (largura do recorte, em pontos da tela), at (o que tem de
// aparecer; sem isso, o recorte fica em volta do mark), go (o que fazer antes; as cenas rodam em ordem na mesma sala) }.
const path = require('path');
const fs = require('fs');
const ROOT = path.join(__dirname, '..');
const RAW = path.join(ROOT, 'design', 'capturas');
const OUT = path.join(ROOT, 'src', 'renderer', 'news');
const ZOOM = 1.25, ASPECT = 5 / 8, WIDTH = 800; // 800 px: o dobro do tamanho em que aparece

/* eslint-disable no-undef */
// ---- roda dentro da página do app (vai como texto; os nomes soltos são do app.js) ----
async function page(STEPS, CFG) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  window.Helper.audioBlock = () => {};
  const P = {
    wait,
    // a janela de compartilhar, com a tela de um dos amigos de mentira no lugar das telas do PC
    async openShare() {
      const pic = (v) => { const c = document.createElement('canvas'); c.width = 480; c.height = 270; c.getContext('2d').drawImage(v, 0, 0, 480, 270); return c.toDataURL('image/jpeg', 0.85); };
      const vids = [...document.querySelectorAll('.tile video')].filter((v) => v.videoWidth);
      await openShareModal();
      sources = vids.slice(0, 2).map((v, i) => ({ id: `screen:${i + 1}:0`, name: `Tela ${i + 1}`, type: 'screen', displayId: String(i), thumbnail: pic(v), size: { width: 1920, height: 1080 } }));
      sourcesLoaded = { screen: true, window: true, device: true };
      selectedSource = sources[0];
      $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option><option value="all-except" selected>Todo o som do PC, exceto Discord</option>';
      renderSources(); updateRegionUi(); updateAudioNote(); paintShareSum(); window.Themes.syncSelects();
      $('#btn-start-share').disabled = false;
      await wait(300);
    },
    // programas de mentira na janela "Bloquear sons": [exe, nome, nunca vai], e os já bloqueados
    fakeSounds(list, blocked) {
      window.Helper.audioSources = async () => ({ type: 'audio-sources', sources: list.map(([exe, name, never]) => ({ exe, name, never: !!never, opened: '' })) });
      localStorage.setItem('audioBlock', JSON.stringify(list.filter((x) => blocked.includes(x[0])).map(([exe, name]) => ({ exe, name }))));
      window.SoundBlock.init(updateAudioNote);
    },
    // como quem está transmitindo: os botões da barra e Ajustes, com o volume de cada programa
    async openAdjust(apps) {
      $('#btn-share').textContent = 'Trocar tela';
      for (const id of ['btn-stop', 'btn-adjust', 'btn-share2']) $('#' + id).classList.remove('hidden');
      openAdjust();
      $('#mixer').classList.remove('hidden');
      $('#mixer-list').innerHTML = apps.map(([n, v]) => `<label class="mixer-row"><span class="mixer-name">${n}</span><input type="range" min="0" max="1.5" step="0.05" value="${v}"><span class="mixer-pct">${Math.round(v * 100)}%</span></label>`).join('');
      window.Themes.paintRanges();
      await wait(300);
    },
  };
  const find = (m) => (typeof m === 'function' ? m() : document.querySelector(m));
  const out = [];
  for (const s of STEPS) {
    if (s.go) await s.go(P);
    await wait(350);
    const marks = [].concat(s.mark).map((q) => {
      const el = find(q), r = el && el.getBoundingClientRect();
      if (!r || !r.width) throw new Error(`${s.file}: "${q}" não está à vista`);
      return r;
    });
    const rings = marks.map((r) => {
      const ring = document.createElement('div');
      ring.style.cssText = `position:fixed;z-index:999;pointer-events:none;box-sizing:border-box;left:${r.left - 7}px;top:${r.top - 7}px;width:${r.width + 14}px;height:${r.height + 14}px;` +
        'border:3px solid #ff3d6e;border-radius:12px;box-shadow:0 0 0 2px rgba(0,0,0,.55),0 0 18px 2px rgba(255,61,110,.6);';
      document.body.appendChild(ring);
      return ring;
    });
    const m = { left: Math.min(...marks.map((r) => r.left)), right: Math.max(...marks.map((r) => r.right)), top: Math.min(...marks.map((r) => r.top)), bottom: Math.max(...marks.map((r) => r.bottom)) };
    // recorte: em volta do que tem de aparecer, sem passar da janela e sempre com a marca dentro
    const boxes = (s.at || []).map((q) => find(q).getBoundingClientRect());
    const all = boxes.length ? boxes : [m];
    const cx = (Math.min(...all.map((b) => b.left)) + Math.max(...all.map((b) => b.right))) / 2;
    const cy = (Math.min(...all.map((b) => b.top)) + Math.max(...all.map((b) => b.bottom))) / 2;
    const w = Math.min(s.w, innerWidth), h = w * CFG.aspect;
    const fit = (c, size, lo, hi, max) => Math.max(0, Math.min(max - size, Math.min(lo - 14, Math.max(hi + 14 - size, c - size / 2))));
    const x = fit(cx, w, m.left, m.right, innerWidth), y = fit(cy, h, m.top, m.bottom, innerHeight);
    await wait(150);
    console.log(`SHOT ${CFG.raw}/print-${s.file}.png`);
    await wait(1100);
    for (const ring of rings) ring.remove();
    out.push({ file: s.file, x, y, w, h, vw: innerWidth });
  }
  localStorage.removeItem('audioBlock');
  return out;
}
/* eslint-enable no-undef */

if (process.versions.electron) {
  // 2ª parte (aberta por este mesmo script): recorta e grava
  const { app, nativeImage } = require('electron');
  app.disableHardwareAcceleration();
  app.whenReady().then(() => {
    let bad = 0;
    for (const r of JSON.parse(fs.readFileSync(process.env.TELA_PRINTS, 'utf8'))) {
      const img = nativeImage.createFromPath(path.join(RAW, `print-${r.file}.png`));
      if (img.isEmpty()) { console.log(`FALTA a captura ${r.file}`); bad++; continue; }
      const k = img.getSize().width / r.vw;
      const cut = img.crop({ x: Math.round(r.x * k), y: Math.round(r.y * k), width: Math.round(r.w * k), height: Math.round(r.h * k) });
      const jpg = cut.resize({ width: WIDTH, height: Math.round(WIDTH * ASPECT), quality: 'best' }).toJPEG(84);
      fs.writeFileSync(path.join(OUT, `${r.file}.jpg`), jpg);
      console.log(`${r.file}: ${Math.round(jpg.length / 1024)} KB`);
    }
    app.exit(bad ? 1 : 0);
  });
} else {
  const { spawnSync } = require('child_process');
  const os = require('os');
  const v = process.argv[2] || require('../package.json').version;
  const steps = fs.readFileSync(path.join(__dirname, 'news-prints', `${v}.js`), 'utf8').replace(/^\s*\/\/.*$/gm, '').trim().replace(/;$/, '');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-prints-'));
  const file = path.join(dir, 'cenas.js'), rects = path.join(dir, 'recortes.json');
  fs.writeFileSync(file, `(${page})(${steps}, ${JSON.stringify({ aspect: ASPECT, raw: RAW.replace(/\\/g, '/') })})`);
  // tema Clássico (o de quem nunca trocou), sem as capturas de sempre (--cenas=nenhuma), numa janela ampliada: letra nítida
  const r = spawnSync(process.execPath, [path.join(__dirname, 'theme-shots.js'), 'classico', `--eval=${file}`, '--eval-sala', '--cenas=nenhuma', `--size=${1280 * ZOOM}x${800 * ZOOM}`, `--zoom=${ZOOM}`],
    { cwd: ROOT, encoding: 'utf8', maxBuffer: 1 << 26 });
  const m = /EVAL (\[.*\])/.exec(r.stdout || '');
  if (!m) { console.log((r.stdout || '').slice(-1500) + (r.stderr || '').slice(-500)); console.log('NÃO TERMINOU DIREITO'); process.exit(1); }
  fs.writeFileSync(rects, m[1]);
  const env = { ...process.env, TELA_PRINTS: rects };
  delete env.ELECTRON_RUN_AS_NODE;
  const c = spawnSync(require(path.join(ROOT, 'node_modules', 'electron')), [__filename], { cwd: ROOT, env, encoding: 'utf8' });
  process.stdout.write((c.stdout || '').trim() + '\n');
  process.exit(c.status || 0);
}
