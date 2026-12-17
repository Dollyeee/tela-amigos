// A página "Assistir no celular" (docs/assistir/, servida pelo GitHub Pages) usa os mesmos sdp.js e sfu.js do app.
// O GitHub Pages só publica a pasta docs/, então eles vão copiados para lá:
//   node scripts/web-sync.js           copia (o release roda antes de publicar)
//   node scripts/web-sync.js --check   só confere (sai com erro se alguma cópia estiver diferente)
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const FILES = ['sdp.js', 'sfu.js'];
const check = process.argv.includes('--check');

let stale = 0;
for (const f of FILES) {
  const src = path.join(ROOT, 'src', 'renderer', f);
  const dst = path.join(ROOT, 'docs', 'assistir', f);
  const a = fs.readFileSync(src);
  const b = fs.existsSync(dst) ? fs.readFileSync(dst) : null;
  if (b && a.equals(b)) continue;
  if (check) { console.error(`docs/assistir/${f} está diferente de src/renderer/${f} (rode node scripts/web-sync.js)`); stale++; continue; }
  fs.writeFileSync(dst, a);
  console.log(`docs/assistir/${f} atualizado`);
}
if (stale) process.exit(1);
