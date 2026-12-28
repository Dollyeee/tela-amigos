// Teste de quem entra e quem fica fora do som transmitido ("Todo o som do PC, exceto Discord" + "Bloquear sons").
// Roda o AudioHelper com árvores de programas de mentira (--selftest-audio-roots): nenhum som é capturado, nada é aberto.
//   node scripts/audio-roots-test.js      (leva menos de 1 s; precisa do helper-bin: npm run build:helper)
// Rodar depois de mexer em ProcTree/AudioApps/AudioBlock, no audio-helper/Program.cs.
const { execFileSync } = require('child_process');
const path = require('path');
const exe = path.join(__dirname, '..', 'helper-bin', 'AudioHelper.exe');
const r = JSON.parse(execFileSync(exe, ['--selftest-audio-roots'], { encoding: 'utf8', timeout: 20000, windowsHide: true }));
let bad = 0;
const check = (name, got, want) => {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) bad++;
  console.log(`${ok ? 'ok    ' : 'FALHOU'} ${name}${ok ? '' : `\n         veio: ${JSON.stringify(got)}\n         era:  ${JSON.stringify(want)}`}`);
};
const WV = 'msedgewebview2.exe';
check('sem bloqueio: Discord, programa de microfone, explorer e este app ficam de fora', r.capture, 'jogo.exe:20,spotify.exe:40');
check('programa de microfone aberto fora do explorer: também fora', r.captureAmpAlone, 'spotify.exe:40');
check('lista "Só: ...": sem o programa de microfone', r.list, 'jogo.exe:20,discord.exe:30,spotify.exe:40,audiohelper.exe:51');
check('sem bloqueio: a Steam leva os jogos dela (uma captura só, sem som dobrado)', r.blockNone, `spotify.exe:40,steam.exe:60,${WV}:71,${WV}:81`);
check('bloquear um programa: só ele sai (maiúscula no nome não importa)', r.blockSpotify, `steam.exe:60,${WV}:71,${WV}:81`);
check('bloquear a Steam: os jogos abertos por ela continuam indo', r.blockSteam, `spotify.exe:40,jogo1.exe:61,jogo2.exe:62,${WV}:71,${WV}:81`);
check('bloquear um jogo: a Steam (que levaria ele junto) sai, o outro jogo continua', r.blockGame, `spotify.exe:40,jogo2.exe:62,${WV}:71,${WV}:81`);
check('bloquear o WhatsApp (toca pelo WebView2): o outro programa com WebView2 continua', r.blockWhats, `spotify.exe:40,steam.exe:60,${WV}:81`);
check('janela "Bloquear sons": cada programa pelo dono, Discord e microfone travados, sem o explorer e sem este app', r.sources,
  'amplificadormic.exe!,discord.exe!,spotify.exe,steam.exe,jogo1.exe,jogo2.exe,whatsapp.root.exe,outro.exe');
check('janela "Bloquear sons": diz que a Steam saiu porque abriu o jogo bloqueado', r.sourcesGame,
  'amplificadormic.exe!,discord.exe!,spotify.exe,steam.exe>jogo1.exe,jogo1.exe,jogo2.exe,whatsapp.root.exe,outro.exe');
console.log(bad ? `\n${bad} FALHARAM` : '\nTudo certo');
process.exit(bad ? 1 : 0);
