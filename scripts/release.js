// npm run release            -> sobe a versão (patch), compila e publica no GitHub
// npm run release -- minor   -> 1.2.3 -> 1.3.0
// Os apps dos amigos baixam a nova versão sozinhos.
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const run = (cmd, env) => execSync(cmd, { cwd: root, stdio: 'inherit', env: { ...process.env, ...env } });
const out = (cmd) => execSync(cmd, { cwd: root, encoding: 'utf8' }).trim();

const bump = process.argv.find((a) => ['patch', 'minor', 'major'].includes(a)) || 'patch';
const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));
const [ma, mi, pa] = pkg.version.split('.').map(Number);
const next = bump === 'major' ? `${ma + 1}.0.0` : bump === 'minor' ? `${ma}.${mi + 1}.0` : `${ma}.${mi}.${pa + 1}`;
const skipBump = process.argv.includes('--no-bump');

// antes de tudo, as novidades: o que os amigos leem na primeira vez que abrem o app atualizado. Sem a entrada
// desta versão no topo de src/renderer/changelog.js nada é publicado. "--no-notes" publica sem ela (a tela de
// novidades simplesmente não abre nessa versão).
const target = skipBump ? pkg.version : next;
try { run(`node scripts/news-test.js${process.argv.includes('--no-notes') ? '' : ` --para=${target}`}`); } catch {
  console.error(`\nNovidades: a conferência acima falhou. Conte o que mudou na versão ${target} numa entrada nova no topo de\nsrc/renderer/changelog.js e rode de novo. Versão NÃO publicada.`);
  process.exit(1);
}

// O "git add -A" lá embaixo leva tudo o que está na pasta para o repositório público: mudança no servidor das salas que
// ainda não foi publicada nem commitada para aqui (guarde com "git stash" ou faça o commit antes).
const serverClean = () => {
  const dirty = out('git status --porcelain online-server');
  if (!dirty) return;
  console.error(`\nHá mudanças não commitadas em online-server:\n${dirty}\nGuarde ou faça o commit delas antes. Versão NÃO publicada.`);
  process.exit(1);
};
serverClean();

// a página "Assistir no celular" (docs/assistir) usa cópias do sdp.js e do sfu.js do app: atualiza antes de testar e publicar
run('node scripts/web-sync.js');

// depois: compila o helper e roda o teste automático (duas cópias do app conectando e
// transmitindo). Se falhar, nada é publicado. "--skip-test" pula (só em emergência).
run('npm run build:helper');
if (!process.argv.includes('--skip-test')) {
  // (primeiro o controle de bitrate numa rede simulada: é rápido e não abre o app)
  // (por último a página "Assistir no celular": ela fala o mesmo protocolo do app e quebra junto se ele mudar)
  try { run('node scripts/netctl-test.js'); run('node scripts/relatos-test.js'); run('node scripts/smoke-test.js'); run('node scripts/web-test.js'); } catch {
    console.error('\nO teste automático falhou: versão NÃO publicada.');
    process.exit(1);
  }
}

serverClean(); // de novo: o teste demora, e dá tempo de mexer
if (!skipBump) {
  pkg.version = next;
  fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');
}
console.log(`\n=== Publicando Tela Amigos v${pkg.version} ===\n`);

// o GitHub exige que a tag exista antes de publicar a release
run('git add -A');
run(`git commit -m "v${pkg.version}" --allow-empty`);
run(`git tag -f v${pkg.version}`);
run('git push origin HEAD');
run(`git push -f origin v${pkg.version}`);

const tag = `v${pkg.version}`;
// só compila; o envio é feito pelo gh (o envio do electron-builder falhava/corria em paralelo)
run('npx electron-builder --win nsis --publish never');

// o latest.yml é o que o atualizador lê: gerado aqui a partir do instalador desta versão
const { writeLatestYml } = require('./latest-yml');
writeLatestYml(root, pkg.version);
const installer = [`TelaAmigos-Setup-${pkg.version}.exe`, `TelaAmigos-Setup-${pkg.version}.exe.blockmap`];
const files = ['latest.yml', ...installer];

// A versão nova fica como RASCUNHO (invisível para o atualizador dos amigos) até todos os arquivos subirem, e o
// latest.yml (que diz "tem versão nova") sobe por último. Antes ela já nascia publicada e o latest.yml subia primeiro:
// na 1.0.74 o app do Doge viu a versão nova enquanto o instalador (160 MB) ainda subia e deu "404" ao baixar.
let exists = true;
try { out(`gh release view ${tag} --json name`); } catch { exists = false; }
// o texto da versão no GitHub é o das Novidades (scripts/release-notes.js)
const notes = require('./release-notes').notesFile(pkg.version);
if (!exists) run(`gh release create ${tag} --title ${pkg.version} --notes-file "${notes}" --draft`);
else run(`gh release edit ${tag} --notes-file "${notes}"`);
const upload = (list) => {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      run(`gh release upload ${tag} ${list.map((n) => `"dist/${n}"`).join(' ')} --clobber`);
      return;
    } catch (e) {
      if (attempt === 3) throw e;
      console.warn(`Falha no envio (tentativa ${attempt}), tentando de novo...`);
    }
  }
};
upload(installer);
upload(['latest.yml']);

// confere: arquivos presentes e latest.yml apontando para esta versão
const have = out(`gh release view ${tag} --json assets --jq "[.assets[].name] | join(\\",\\")"`).split(',');
const missing = files.filter((n) => !have.includes(n));
if (missing.length) throw new Error(`Release incompleta, faltando: ${missing.join(', ')}`);
// tudo no lugar: agora sim publica (e marca como a mais recente)
run(`gh release edit ${tag} --draft=false --latest`);
const remoteYml = out(`gh release download ${tag} -p latest.yml -O -`);
if (!remoteYml.startsWith(`version: ${pkg.version}`)) throw new Error(`latest.yml no GitHub não é da ${pkg.version}`);
console.log(`\nPronto! v${pkg.version} publicada. Os amigos recebem a atualização ao abrir o app.\n`);
