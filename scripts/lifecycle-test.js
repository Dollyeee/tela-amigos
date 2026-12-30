// Teste do "ciclo de vida" da transmissão: o que acontece quando as coisas se atropelam. Duas cópias
// escondidas do app numa sala de teste; a captura é FALSA (quadros gerados aqui mesmo, sem placa de
// vídeo e sem som), então o que se mede é só a lógica do app:
//  - "Parar" ou "Sair" enquanto a captura ainda abria: a transmissão não pode entrar no ar depois;
//  - área da tela escolhida + captura nativa falhando: não pode cair para a tela inteira;
//  - reinício automático mantém as configurações do que está no ar (não as do modal);
//  - troca de codec pedida com outro reinício em andamento: espera, não trava a interface;
//  - replay/clipe seguem a tela quando a trilha troca; câmera com dois cliques; atraso do som.
//   node scripts/lifecycle-test.js        (-v mostra tudo)
// Rodar depois de mexer em startShare/stopShare/leaveRoom, em clips.js ou no native-video.js.
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ROOT = path.join(__dirname, '..');
const electronPath = require(path.join(ROOT, 'node_modules', 'electron'));
const { createSignalingServer } = require(path.join(ROOT, 'src', 'signaling'));
const PORT = 47911;
const VERBOSE = process.argv.includes('-v');

/* eslint-disable no-undef */
// ---- o que roda dentro das páginas (vai como texto; os nomes soltos são do app.js) ----
function pageCommon() {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const clock = () => ((Date.now() % 1000000) / 1000).toFixed(2);
  const log = (m) => console.log('SMOKE ' + clock() + ' ' + m);
  window.addEventListener('error', (e) => log('ERRO ' + e.message));
  window.addEventListener('unhandledrejection', (e) => log('ERRO promessa: ' + ((e.reason && e.reason.message) || e.reason)));
  async function until(fn, ms, what) {
    const end = Date.now() + ms;
    while (Date.now() < end) { try { if (await fn()) return; } catch {} await sleep(100); }
    throw new Error('tempo esgotado: ' + what);
  }
  const check = (name, ok, extra) => log('CHECK ' + (ok ? 'ok' : 'FALHOU') + ' ' + name + (extra ? ' [' + extra + ']' : ''));
  async function join(name) {
    for (const k of ['clipSys', 'mediactl', 'gamehide', 'autoMeasure']) localStorage.setItem(k, '0');
    await sleep(800);
    $('#name').value = name; checkName();
    joinRoom('127.0.0.1');
    await until(() => !$('#room').classList.contains('hidden'), 15000, 'entrar na sala');
  }
  // vídeo e som gerados aqui (nenhum dispositivo: nem tela, nem placa de som)
  function fakeVideo(color) {
    const gen = new MediaStreamTrackGenerator({ kind: 'video' });
    const w = gen.writable.getWriter();
    const c = new OffscreenCanvas(640, 360);
    const g = c.getContext('2d');
    let n = 0;
    const timer = setInterval(() => {
      g.fillStyle = color; g.fillRect(0, 0, 640, 360);
      g.fillStyle = '#fff'; g.fillRect((n * 7) % 600, 100, 40, 40);
      const f = new VideoFrame(c, { timestamp: n * 33333 }); // cada trilha com o relógio dela, do zero
      n++;
      w.write(f).catch(() => f.close());
    }, 33);
    return { track: gen, stop() { clearInterval(timer); try { w.close().catch(() => {}); } catch {} try { gen.stop(); } catch {} } };
  }
  function fakeAudio() {
    const gen = new MediaStreamTrackGenerator({ kind: 'audio' });
    const w = gen.writable.getWriter();
    let n = 0;
    const timer = setInterval(() => {
      const frames = 480, data = new Float32Array(frames * 2);
      for (let i = 0; i < frames; i++) { const v = Math.sin(((n * frames + i) * 2 * Math.PI * 440) / 48000) * 0.1; data[i] = v; data[frames + i] = v; }
      const ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: frames, numberOfChannels: 2, timestamp: n * 10000, data });
      n++;
      w.write(ad).catch(() => ad.close());
    }, 10);
    return { track: gen, stop() { clearInterval(timer); try { w.close().catch(() => {}); } catch {} try { gen.stop(); } catch {} } };
  }
  // uma imagem qualquer, desenhada aqui, como se fosse escolhida no PC (para a foto de perfil)
  async function photoFile(a, b) {
    const c = document.createElement('canvas');
    c.width = 300; c.height = 200;
    const g = c.getContext('2d');
    g.fillStyle = a; g.fillRect(0, 0, 300, 200);
    g.fillStyle = b; g.fillRect(100, 0, 100, 200);
    const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
    return new File([blob], 'foto.png', { type: 'image/png' });
  }
  window.T = { sleep, log, until, check, join, fakeVideo, fakeAudio, photoFile };
}

async function pageA() {
  const { sleep, log, until, check, join, fakeVideo, fakeAudio } = window.T;
  const fakes = [];
  try {
    for (const k of ['codecBad:H265', 'codecBad:AV1']) localStorage.removeItem(k);
    localStorage.setItem('av1', '0'); localStorage.setItem('autoJoin', '0'); localStorage.setItem('autoDirect', '0'); localStorage.setItem('smartRes', '0');

    // ---------------------------------------------------------------- 0) Novidades: uma vez depois de cada atualização
    {
      await sleep(600);
      const N = window.News, K = N.KEY, LOG = window.CHANGELOG;
      const keep = { seen: localStorage.getItem(K), theme: window.Themes.current };
      const open = () => !$('#news-modal').classList.contains('hidden');
      const entries = () => document.querySelectorAll('#news-body .news-entry').length;
      check('novidades: numa cópia de teste não abre sozinha', !open());
      localStorage.removeItem(K);
      check('novidades: instalação nova não abre nada e já fica em dia', N.check({ known: false, current: '9.9.9' }).length === 0 && !open() && localStorage.getItem(K) === '9.9.9');
      localStorage.removeItem(K);
      const first = N.check({ known: true, current: '9.9.9' });
      check('novidades: quem já usava o app vê tudo na primeira vez', first.length === LOG.length && open() && entries() === LOG.length, 'entradas=' + entries());
      check('novidades: só conta como vista depois de fechar', localStorage.getItem(K) === null);
      const cards = [...document.querySelectorAll('#news-body .news-theme')];
      const on = () => cards.filter((c) => c.classList.contains('on')).map((c) => c.dataset.id).join(',');
      check('novidades: galeria com todos os temas (dia e noite num cartão só) e o atual marcado', cards.length === window.ThemePicker.groups().length && on() === window.Themes.current, cards.length + ' cartões; marcado=' + on());
      await Promise.all(cards.map((c) => c.querySelector('img')).filter(Boolean).map((im) => im.decode().catch(() => {})));
      const noImg = cards.filter((c) => { const im = c.querySelector('img'); return !im || !im.naturalWidth; }).map((c) => c.dataset.id);
      check('novidades: a miniatura de cada tema carregou', noImg.length === 0, noImg.join(','));
      const other = cards.find((c) => !c.classList.contains('on'));
      other.click();
      check('novidades: clicar num tema troca na hora e marca o novo', window.Themes.current === other.dataset.id && on() === other.dataset.id && document.documentElement.dataset.theme === other.dataset.id);
      window.Themes.set(keep.theme);
      check('novidades: trocar o tema por fora também acerta a marca', on() === keep.theme);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      check('novidades: Esc fecha e a versão fica como vista', !open() && localStorage.getItem(K) === '9.9.9');
      check('novidades: não abre de novo na mesma versão', N.check({ known: true, current: '9.9.9' }).length === 0 && !open());
      localStorage.setItem(K, '0.0.1');
      check('novidades: versão nova mostra o que veio depois da última vista', N.check({ known: true, current: '9.9.9' }).length === LOG.length && open());
      $('#news-ok').click();
      check('novidades: "Entendi" fecha e marca', !open() && localStorage.getItem(K) === '9.9.9');
      localStorage.setItem(K, '0.0.1');
      $('#btn-news').click();
      check('novidades: o link do rodapé abre todas as versões', open() && entries() === LOG.length);
      $('#news-modal').dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      check('novidades: clicar fora fecha; aberta pelo rodapé não mexe no que já foi visto', !open() && localStorage.getItem(K) === '0.0.1');
      // volta ao que estava: a versão de verdade e o que este perfil de teste tinha guardado
      const real = await window.native.appVersion();
      localStorage.setItem(K, real);
      N.check({ known: true, current: real });
      if (keep.seen === null) localStorage.removeItem(K); else localStorage.setItem(K, keep.seen);
    }

    // ---------------------------------------------------------------- 0a) "Escolher tema": a lista de tema abre a galeria
    {
      const T = window.Themes, P = window.ThemePicker, keep = T.current;
      const isOpen = () => !$('#theme-modal').classList.contains('hidden');
      const cards = () => [...document.querySelectorAll('#theme-body .news-theme')];
      const md = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
      $('#theme-pick').dispatchEvent(md);
      check('escolher tema: clicar na lista de tema (rodapé) abre a galeria, sem a lista', isOpen() && md.defaultPrevented);
      const groups = P.groups();
      check('escolher tema: um cartão por tema, dia e noite juntos (3 linhas de 5 com os 15)', cards().length === groups.length && groups.length === T.list.length - groups.filter((g) => g.items.length > 1).reduce((n, g) => n + g.items.length - 1, 0),
        `${cards().length} cartões de ${T.list.length} temas`);
      const cols = getComputedStyle(document.querySelector('#theme-body .news-themes')).gridTemplateColumns.split(' ').length;
      check('escolher tema: 5 por linha', cols === 5, String(cols));
      const two = cards().find((c) => c.querySelector('.nt-vars b'));
      if (two) {
        const night = [...two.querySelectorAll('.nt-vars b')].pop();
        night.click();
        check('escolher tema: "noite" no cartão troca para a versão da noite e marca o cartão', T.current === night.dataset.v && two.classList.contains('on') && two.dataset.id === night.dataset.v,
          `${T.current} · cartão ${two.dataset.id}`);
        const plain = cards().find((c) => !c.querySelector('.nt-vars') && !c.classList.contains('on'));
        plain.click();
        check('escolher tema: clicar num cartão troca na hora e a janela fica aberta', T.current === plain.dataset.id && plain.classList.contains('on') && !two.classList.contains('on') && isOpen());
      } else check('escolher tema: há cartão com dia e noite', false);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      check('escolher tema: Esc fecha', !isOpen());
      $('#opt-theme').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
      check('escolher tema: Enter na lista de tema das Opções também abre', isOpen());
      $('#theme-ok').click();
      check('escolher tema: "Pronto" fecha', !isOpen());
      T.set(keep);
    }

    // ---------------------------------------------------------------- 0f) botão "Opções" (Taverna: abria um clique sim, outro não)
    {
      const keep = window.Themes.current, det = $('#side-opts'), room = $('#room'), bo = $('#btn-options');
      const keepOpen = det.open;
      window.Themes.set('taverna');
      det.open = false;
      bo.click();
      const a1 = det.open;
      bo.click();
      const a2 = det.open;
      det.open = true; // aberta pela própria lista
      bo.click();
      const a3 = det.open;
      bo.click();
      check('opções (tema sem painel, Taverna): o botão abre e fecha a lista da barra lateral, mesmo depois de mexer nela pela própria lista',
        a1 === true && a2 === false && a3 === false && det.open === true && !room.classList.contains('opts-open'), [a1, a2, a3, det.open].join(','));
      window.Themes.set('fliperama');
      bo.click();
      const p1 = room.classList.contains('opts-open') && det.open;
      bo.click();
      check('opções (tema com painel, Fliperama): o botão abre e fecha o painel', p1 && !room.classList.contains('opts-open'));
      window.Themes.set(keep);
      det.open = keepOpen;
    }

    // ---------------------------------------------------------------- 0d) salas favoritas (a estrela na lista de salas)
    {
      const keep = { fav: localStorage.getItem('favRooms'), recent: localStorage.getItem('recentRooms'), disc: discovered };
      localStorage.removeItem('favRooms'); localStorage.removeItem('recentRooms');
      discovered = [{ ip: '26.1.1.1', hostName: 'Ana', members: 1, names: ['Ana'] }, { ip: '26.2.2.2', hostName: 'Beto', members: 2, names: ['Beto', 'Caio'] }];
      renderRooms();
      const titles = () => [...document.querySelectorAll('#rooms li .room-title')].map((x) => x.textContent).join('|');
      check('favoritas: sem favorita, a ordem é a da procura', titles() === 'Sala de Ana|Sala de Beto', titles());
      [...document.querySelectorAll('#rooms li')][1].querySelector('.room-fav').click();
      check('favoritas: a estrela põe a sala no topo e fica guardada', titles() === 'Sala de Beto|Sala de Ana' && /26\.2\.2\.2/.test(localStorage.getItem('favRooms') || '') &&
        document.querySelector('#rooms li .room-fav').classList.contains('on'), titles());
      discovered = [discovered[0]];
      renderRooms();
      const closed = [...document.querySelectorAll('#rooms li')].find((l) => /Beto/.test(l.textContent));
      check('favoritas: fechada, continua na lista com a estrela', !!closed && closed.classList.contains('offline') && /favorita/.test(closed.textContent) && !!closed.querySelector('.room-fav.on'),
        closed ? closed.textContent : 'sumiu');
      closed.querySelector('.room-fav').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      check('favoritas: tirar a estrela (também pelo teclado) tira a sala fechada da lista', !/Beto/.test(titles()) && !/26\.2\.2\.2/.test(localStorage.getItem('favRooms') || ''), titles());
      for (const [k, v] of [['favRooms', keep.fav], ['recentRooms', keep.recent]]) { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); }
      discovered = keep.disc; renderRooms();
    }

    // ---------------------------------------------------------------- 0e) foto de perfil, tamanho da interface e tour (na entrada)
    {
      const F = window.Foto;
      const src = await F.fromFile(await window.T.photoFile('#e84', '#26a'));
      const dims = await new Promise((r) => { const im = new Image(); im.onload = () => r(`${im.width}x${im.height}`); im.onerror = () => r('?'); im.src = src; });
      check('foto: a imagem escolhida vira um quadrado de 160x160 em WebP, pequeno para ir pela sala', F.valid(src) && src.startsWith('data:image/webp') && src.length < 40000 && dims === '160x160', `${dims} ${src.length}`);
      let why = '';
      try { await F.fromFile(new File(['oi'], 'a.txt', { type: 'text/plain' })); } catch (e) { why = e.message; }
      check('foto: arquivo que não é imagem é recusado com aviso', /imagem/i.test(why), why);
      $('#name').value = 'VIDA A';
      $('#name').dispatchEvent(new Event('input'));
      F.setMine('');
      check('foto: sem foto, o botão da entrada mostra a inicial e o "+"', !$('#lobby-photo').classList.contains('has') && $('#lobby-photo .avatar').textContent.startsWith('V') && !$('#lobby-photo .av-photo'));
      F.setMine(src);
      check('foto: escolhida, aparece no botão da entrada e nas Opções, e fica guardada', $('#lobby-photo').classList.contains('has') && !!$('#lobby-photo .av-photo') && !!$('#opt-photo .av-photo') &&
        !$('#opt-photo-clear').classList.contains('hidden') && localStorage.getItem('photo') === src);
      check('foto: todo avatar com o meu nome ganha a foto', !!avatar('VIDA A').querySelector('.av-photo') && !avatar('Outro').querySelector('.av-photo'));
      F.setFriend('Fulano', 'data:image/png;base64,AAAA")');
      F.setFriend('Fulano', 'javascript:alert(1)');
      check('foto: o que não é foto de verdade é ignorado', F.of('Fulano') === '');
      // tamanho da interface
      await setUiZoom(1);
      await sleep(300);
      const w0 = innerWidth;
      await setUiZoom(1.25);
      await sleep(400);
      check('tamanho da interface: 125% aumenta tudo (a página fica com menos pixels de largura) e as listas mostram o valor',
        Math.abs(innerWidth - w0 / 1.25) < 3 && document.documentElement.classList.contains('zoom-x') && $('#opt-zoom').value === '1.25' && $('#theme-zoom').value === '1.25', `${w0} -> ${innerWidth}`);
      const z3 = await window.native.uiZoom(3);
      check('tamanho da interface: valor fora da lista é ignorado', z3 === 1.25, String(z3));
      await setUiZoom(1);
      await sleep(400);
      check('tamanho da interface: volta a 100%', Math.abs(innerWidth - w0) < 3 && !document.documentElement.classList.contains('zoom-x'), `${innerWidth}`);
      // tour da entrada
      const TU = window.Tour;
      check('tour: nunca abre sozinho numa cópia de teste', !document.getElementById('tour'));
      TU.start('entrada');
      const cur = () => TU.current();
      check('tour: abre no primeiro passo (o nome e a foto), com a contagem', !!cur() && cur().target === document.querySelector('.lobby-card > .field') && /^1 de \d/.test($('#tour .tour-count').textContent),
        $('#tour .tour-count') ? $('#tour .tour-count').textContent : 'sem tour');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
      check('tour: a seta para a direita vai para o próximo (Hospedar)', cur() && cur().target.id === 'btn-host');
      $('#tour .tour-back').click();
      check('tour: "Voltar" volta', cur() && cur().at === 0);
      let n = 0;
      while (TU.isOpen() && n++ < 10) $('#tour .tour-next').click();
      check('tour: "Próximo" até o fim fecha no último ("Entendi")', !TU.isOpen() && !document.getElementById('tour') && n >= 4, String(n));
      TU.start('entrada');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      check('tour: Esc fecha', !TU.isOpen());
      check('tour: quem já viu (ou já usava o app) não vê sozinho de novo', TU.auto('entrada', true) === false && TU.auto('sala', false) === false && TU.seen('sala'));
    }

    // ---------------------------------------------------------------- 0b) Troca de tema com a animação de instalação
    {
      const T = window.Themes, root = document.documentElement;
      const keepTheme = T.current;
      const clean = () => !root.classList.contains('vt-on') && !root.classList.contains('vt-run') && !root.dataset.vt && !T.transition
        && getComputedStyle($('#vt-hud')).display === 'none' && getComputedStyle($('#vt-fx')).display === 'none';
      T.set('classico');
      await T.pick('arena');
      check('troca de tema numa cópia de teste: na hora, sem animação', T.current === 'arena' && root.dataset.theme === 'arena' && clean());
      if (document.startViewTransition) {
        const p = T.pick('neon', { force: true });
        let vt = null;
        for (let i = 0; i < 200 && !(vt = T.transition); i++) await sleep(5);
        if (vt) await vt.ready;
        check('troca com animação: a plaquinha e os efeitos aparecem enquanto o tema se instala', !!vt && root.classList.contains('vt-on') && root.dataset.vt === 'neon'
          && getComputedStyle($('#vt-hud')).display !== 'none' && $('#vt-hud .vt-name').textContent === 'Neon');
        const t0 = performance.now();
        await p;
        const dur = performance.now() - t0;
        check('troca com animação: termina no tema novo, sem nada sobrando na tela', T.current === 'neon' && root.dataset.theme === 'neon' && clean(), Math.round(dur) + ' ms');
        // duas trocas seguidas: a segunda corta a primeira e vale a última
        const p1 = T.pick('fliperama', { force: true });
        await sleep(120);
        const p2 = T.pick('tocafitas', { force: true });
        await Promise.all([p1, p2]);
        check('duas trocas seguidas: vale a última, sem restos', T.current === 'tocafitas' && root.dataset.theme === 'tocafitas' && clean());
        check('dissolução do Fliperama: os quadros foram montados', !!root.style.getPropertyValue('--vt-px12'));
      } else log('CHECK pulado troca com animação (sem transição de tela neste Chromium)');
      T.set(keepTheme);
    }

    await join('VIDA A');
    const peer = () => [...state.peers.values()][0];
    await until(() => peer() && peer().pc.connectionState === 'connected' && peer().h265 !== undefined, 30000, 'conectar ao amigo');
    log('conectado');

    // ---------------------------------------------------------------- 0c) Vida dos temas (vida.js): as marcas no uso
    // Uma pessoa de mentira (o servidor da sala ignora recados para ela) entra, entra no ar, manda mensagem e sai, pelos
    // mesmos caminhos das mensagens de verdade. Sem som e sem notificação do Windows ("fulano começou a compartilhar",
    // que aparece com a janela sem foco): os dois ficam desligados durante este trecho.
    {
      const V = window.Vida, root = document.documentElement;
      const sfx = Sfx.play, Notif = window.Notification;
      Sfx.play = () => {};
      window.Notification = function () { return {}; };
      await sleep(2600); // passa o tempo de "acabou de entrar na sala" (quem já estava não ganha festa)
      const liOf = (id) => { const p = state.peers.get(id); return p && p.personEl; };
      check('vida: numa cópia de teste fica tudo parado', !root.classList.contains('vivo') && !root.classList.contains('foco'));
      onSignal({ type: 'peer-joined', id: '7771', name: 'Vida Teste' });
      check('vida: parada, quem entra não ganha marca', !liOf('7771').dataset.ev && !$('#room').dataset.ev && !$('#anuncio').dataset.ev);
      onSignal({ type: 'peer-left', id: '7771' });
      // a regra (a janela desta cópia está escondida: confere a regra e se ela lê o estado do app)
      const base = { testing: false, hidden: false, motion: false, gaming: false, light: false };
      check('vida: a regra anima no uso normal e para com jogo, modo leve, janela escondida e sem animações do Windows',
        V.regra(base) && !V.regra({ ...base, gaming: true }) && !V.regra({ ...base, light: true }) && !V.regra({ ...base, hidden: true }) && !V.regra({ ...base, motion: true }) && !V.regra({ ...base, testing: true }));
      const g0 = state.gaming, l0 = state.lightMode;
      state.gaming = true; state.lightMode = false;
      const a1 = V.agora();
      state.gaming = false; state.lightMode = true;
      const a2 = V.agora();
      state.gaming = g0; state.lightMode = l0;
      check('vida: a regra enxerga o jogo em tela cheia e o modo leve do app', a1.gaming === true && a1.light === false && a2.gaming === false && a2.light === true && a1.testing === true);
      V.force(true);
      check('vida: ligada, as marcas de animar e de janela em uso aparecem', root.classList.contains('vivo') && root.classList.contains('foco'));
      const n0 = $('#people').children.length;
      onSignal({ type: 'peer-joined', id: '7772', name: 'Vida Teste' });
      const li = liOf('7772');
      check('vida: quem entra chega marcado na lista, com o número dele no aviso', !!li && li.dataset.ev === 'entrou' && $('#room').dataset.ev === 'entrou'
        && $('#anuncio').dataset.ev === 'entrou' && $('#anuncio').dataset.n === li.dataset.n && $('#anuncio').dataset.nome === 'Vida Teste', li && li.dataset.n);
      check('vida: a contagem de pessoas ganha a marca de "mais um"', $('#people').children.length === n0 + 1 && $('#people-count').dataset.ev === 'mais');
      render(); // a lista é refeita: a marca continua, com o tempo andando
      const li2 = liOf('7772');
      check('vida: a lista refeita mantém a marca e o tempo dela', li2 !== li && li2.dataset.ev === 'entrou' && parseFloat(li2.style.getPropertyValue('--ev-t')) <= 0, li2.style.getPropertyValue('--ev-t'));
      onRelay('7772', { kind: 'state', sharing: true, audio: false, sourceName: 'Jogo' });
      const t7 = state.peers.get('7772').tile;
      check('vida: quem entra no ar ganha a marca na lista e na tela', liOf('7772').dataset.ev === 'aovivo' && !!t7 && t7.el.dataset.ev === 'aovivo' && $('#room').dataset.ev === 'aovivo');
      addChat('Vida Teste', 'oi, cheguei');
      const msg = $('#chat-log').lastElementChild;
      check('vida: mensagem nova chega marcada, com o tamanho para "digitar"', msg.dataset.ev === 'novo' && msg.style.getPropertyValue('--len') === String('Vida Teste oi, cheguei'.length));
      await sleep(V.EV_MS + 300);
      check('vida: alguns segundos depois as marcas somem sozinhas', !liOf('7772').dataset.ev && !t7.el.dataset.ev && !$('#room').dataset.ev && !$('#anuncio').dataset.ev && !msg.dataset.ev && !$('#people-count').dataset.ev);
      const nLeft = liOf('7772').dataset.n;
      onSignal({ type: 'peer-left', id: '7772' });
      check('vida: quem sai aparece no aviso e a contagem ganha a marca de "menos um"', $('#anuncio').dataset.ev === 'saiu' && $('#anuncio').dataset.n === nLeft && $('#people-count').dataset.ev === 'menos');
      V.force(false);
      check('vida: parar no meio limpa tudo na hora (nada fica marcado para recomeçar depois)', !root.classList.contains('vivo') && !document.querySelector('[data-ev]'));
      V.force(null);
      $('#chat-log').lastElementChild.remove();
      Sfx.play = sfx;
      window.Notification = Notif;
    }

    const src = { id: 'screen:9999:0', name: 'Tela de teste', type: 'screen', displayId: '0', size: { width: 1280, height: 720 } };
    $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option>'; $('#opt-audio').value = 'none'; // nunca captura som
    const setOpts = (engine, res, fps) => { $('#opt-engine').value = engine; $('#opt-res').value = res; $('#opt-fps').value = String(fps); $('#opt-mode').value = 'motion'; $('#opt-codec').value = 'auto'; $('#opt-bitrate').value = 9; };
    let delay = 0, failNative = false, onNative = null;
    const nativeCalls = [];
    window.__testNative = async (o) => {
      nativeCalls.push(o.codec);
      if (onNative) { const f = onNative; onNative = null; f(o); }
      await sleep(delay);
      if (failNative) throw new Error('falha de teste');
      const v = fakeVideo('#246'); fakes.push(v);
      return { track: v.track, preview: new MediaStream([v.track]), width: 1280, height: 720, encoder: 'teste', codec: o.codec, minQp: 0 };
    };
    let gum = 0, gumDelay = 0;
    const gumStreams = [];
    navigator.mediaDevices.getUserMedia = async () => { gum++; await sleep(gumDelay); const v = fakeVideo('#642'); fakes.push(v); const s = new MediaStream([v.track]); gumStreams.push(s); return s; };
    const toasts = () => [...document.querySelectorAll('#toasts .toast')].map((t) => t.textContent);
    const clearToasts = () => document.querySelectorAll('#toasts .toast').forEach((t) => t.remove());
    // "a interface não travou": um contador de 50 em 50 ms tem que continuar andando
    let beats = 0;
    setInterval(() => { beats++; }, 50);

    // ---------------------------------------------------------------- 1) Parar durante o início
    setOpts('native', '720', 30);
    selectedSource = src; delay = 700;
    let p = startShare();
    await sleep(200);
    await stopShare();
    await p; await sleep(300);
    check('parar enquanto a captura abria: não entra no ar', state.share === null && $('#btn-stop').classList.contains('hidden'), 'share=' + !!state.share);
    check('parar enquanto a captura abria: o botão de transmitir volta', $('#btn-start-share').disabled === false);

    // ---------------------------------------------------------------- 2) Sair durante o início
    selectedSource = src; delay = 700;
    p = startShare();
    await sleep(200);
    await leaveRoom();
    await p; await sleep(300);
    check('sair da sala enquanto a captura abria: nada fica transmitindo no lobby', state.share === null && !$('#lobby').classList.contains('hidden'));
    selectedSource = src; delay = 0;
    await startShare();
    check('fora de uma sala o pedido de transmitir é recusado', state.share === null);
    check('sair da sala fecha o modal de compartilhar', $('#share-modal').classList.contains('hidden'));
    joinRoom('127.0.0.1');
    await until(() => !$('#room').classList.contains('hidden') && peer() && peer().pc.connectionState === 'connected' && peer().h265 !== undefined, 30000, 'voltar para a sala');

    // ---------------------------------------------------------------- 3) Área da tela + nativa falhando
    gum = 0; failNative = true; delay = 0;
    selectedSource = { ...src, crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 } };
    clearToasts();
    await startShare();
    check('área escolhida e captura nativa falhando: NÃO transmite a tela inteira', state.share === null && gum === 0, 'capturas do Chromium=' + gum);
    check('área escolhida e captura nativa falhando: avisa', toasts().some((t) => /só a área escolhida/.test(t)));
    selectedSource = src;
    await startShare();
    check('tela inteira e captura nativa falhando: cai para a captura do Chromium (como antes)', !!state.share && !state.share.native && gum === 1, 'capturas=' + gum);
    await stopShare();
    failNative = false;

    // ---------------------------------------------------------------- 4) Reinício automático x modal
    setOpts('native', '720', 30);
    selectedSource = src;
    await startShare();
    check('transmissão de teste começou (adaptativa)', !!state.share && state.share.native && !state.share.direct && state.share.settings.res === '720');
    const first = state.share;
    setOpts('native', '1440', 60); // a pessoa abriu o modal, mexeu e não confirmou
    await recoverShare('teste');
    check('reinício automático: mantém as configurações do que está no ar', !!state.share && state.share !== first && state.share.settings.res === '720' && state.share.settings.fps === 30 && state.share.settings.audio === 'none',
      state.share ? state.share.settings.res + '/' + state.share.settings.fps + '/' + state.share.settings.audio : 'sem transmissão');
    check('reinício automático: não grava o que estava no modal como preferência', state.settings.res === '720', state.settings.res);
    // "Aplicar" nos Ajustes: vale o que foi ajustado; o som continua o da transmissão
    $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option><option value="all-except">Todo o som</option>'; $('#opt-audio').value = 'all-except';
    $('#adj-res').value = '1080'; $('#adj-fps').value = '60'; $('#adj-mode').value = 'detail'; $('#adj-engine').value = 'native'; $('#adj-bitrate').value = 12;
    await applyAdjust();
    check('Ajustes > Aplicar: vale o que foi ajustado e o som não muda', !!state.share && state.share.settings.res === '1080' && state.share.settings.fps === 60 && state.share.settings.mode === 'detail' &&
      state.share.settings.bitrate === 12 && state.share.settings.audio === 'none' && !state.share.audio, state.share ? JSON.stringify(state.share.settings) : 'sem transmissão');
    check('Ajustes > Aplicar: fica guardado para a próxima', state.settings.res === '1080' && state.settings.fps === 60 && $('#opt-res').value === '1080');
    $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option>'; $('#opt-audio').value = 'none';

    // ---------------------------------------------------------------- 4a) PC no limite: a troca automática para a Nativa direta
    // (o aperto é de mentira: as estatísticas do auxiliar dizendo que ele descarta quadros)
    {
      const sw = $('#opt-autodirect'), warns = [], realWarn = console.warn;
      let squeeze = false;
      const press = setInterval(() => { if (squeeze) state.nativeStats = { dropped: 40, late: 3, captureFps: 60 }; }, 50);
      const relax = async () => { squeeze = false; await sleep(80); state.nativeStats = null; state.lightMode = false; cpuStrikes = 0; };
      const setAdj = (o) => { openAdjust(); if ($('#adjust-panel').classList.contains('hidden')) openAdjust(); for (const [k, v] of Object.entries(o)) $('#adj-' + k).value = v; return applyAdjust(); };
      console.warn = (...a) => { warns.push(a.join(' ')); realWarn(...a); };
      try {
        check('PC no limite: desligada nas Opções, o botão mostra desligado', sw.checked === false);
        const before = state.share;
        squeeze = true;
        await until(() => state.lightMode || state.share !== before, 12000, 'reação ao aperto').catch(() => {});
        await sleep(2500);
        check('PC no limite, troca desligada: a captura escolhida fica e entra o modo leve', state.share === before && !before.direct && state.lightMode, `direta=${!!state.share.direct} leve=${state.lightMode}`);
        await relax();
        sw.click();
        check('PC no limite: ligar nas Opções fica guardado', localStorage.getItem('autoDirect') === '1');
        squeeze = true;
        await until(() => state.share && state.share.direct, 12000, 'troca automática').catch(() => {});
        await relax();
        check('PC no limite, troca ligada: passa para a direta sem mudar a escolha guardada', !!state.share && state.share.direct && state.share.autoDirect && state.settings.engine === 'native', state.settings.engine);
        check('PC no limite: o registro diz o motivo', warns.some((w) => /trocando para nativa direta \(auxiliar em 1 s: 40 quadros descartados, 3 atrasados/.test(w)), warns.filter((w) => /limite/.test(w)).join(' | '));
        await setAdj({ bitrate: 11 }); // mexeu só na qualidade, com a direta (automática) no ar
        check('Ajustes depois da troca automática: a direta segue no ar, mas não vira a escolha guardada',
          !!state.share && state.share.direct && state.share.settings.bitrate === 11 && state.settings.engine === 'native' && state.settings.bitrate === 11 && $('#opt-engine').value === 'native', state.settings.engine);
        await setAdj({ engine: 'native', bitrate: 12 }); // voltou por conta própria
        const back = state.share;
        check('Ajustes depois da troca automática: dá para voltar para a adaptativa', !!back && !back.direct);
        squeeze = true;
        await until(() => state.lightMode || state.share !== back, 12000, 'reação ao aperto').catch(() => {});
        await sleep(2500);
        check('voltou nos Ajustes: o app não troca de novo nesta transmissão', state.share === back && !back.direct && state.lightMode, `direta=${!!state.share.direct} leve=${state.lightMode}`);
        await relax();
        await setAdj({ engine: 'native-direct' }); // agora é escolha da pessoa
        check('Ajustes: escolher a direta na mão continua ficando guardado', state.share.direct && state.settings.engine === 'native-direct', state.settings.engine);
        await setAdj({ engine: 'native' });
      } finally {
        clearInterval(press);
        console.warn = realWarn;
        await relax();
        if (sw.checked) sw.click();
        for (const q of state.peers.values()) applySendParams(q);
      }
    }

    // ---------------------------------------------------------------- 4b) quem codifica a transmissão adaptativa, medido de verdade
    // Normal: a placa de vídeo, sem aviso. Com TELA_TEST_ARGS=--disable-accelerated-video-encode (o Chromium sem a
    // placa, como no PC do Toddy no diagnóstico de 2026-11-12): percebe, avisa e conta para o amigo (conferido no B).
    {
      const sw = !!window.SW_MODE;
      // (na Nativa adaptativa o Chromium não diz o nome do encoder: vale o estado da placa no Chromium; espera 3 medidas)
      await until(() => state.share && state.share.encSeen && state.share.gpuEnc && (!sw || state.share.soft), 20000, 'medida de quem codifica').catch(() => {});
      if (!sw) await sleep(5000);
      const sh = state.share;
      const got = sh ? `${sh.soft || 'sem aviso'} · placa no Chromium: ${sh.gpuEnc} · ${sh.encSeen || 'sem medida'}` : 'sem transmissão';
      if (sw) check('placa sem codificar (Chromium sem a placa): percebe e avisa', !!sh && sh.soft === 'placa' && toasts().some((x) => /placa de vídeo parou de codificar/.test(x)), got);
      else check('quem codifica a transmissão adaptativa: placa ligada no Chromium, sem aviso', !!sh && sh.gpuEnc === 'enabled' && !sh.soft, got);
    }

    // ---------------------------------------------------------------- 4c) emote, mãozinha e risco no tema de QUEM FEZ
    {
      const cur = window.Themes.current;
      check('tema de quem fez: tema que existe vale; desconhecido ou ausente (versão antiga) vira o meu',
        senderTheme('gibi') === 'gibi' && senderTheme('tema-que-nao-existe') === cur && senderTheme(undefined) === cur);
      const sent = [];
      const realSend = sendRelay;
      sendRelay = (to, msg) => { sent.push(msg); };
      try {
        const btn = meTile && meTile.el.querySelector('.react-bar button');
        if (btn) btn.click();
        check('tema de quem fez: o emote que eu mando leva o meu tema', sent.some((m) => m.kind === 'react' && m.th === cur), sent.map((m) => `${m.kind}:${m.th}`).join(' '));
      } finally { sendRelay = realSend; }
      if (meTile) meTile.el.querySelectorAll('.float-emoji').forEach((e) => e.remove());
      const now = performance.now();
      const plain = window.ThemeFx.drawEach(document.createElement('canvas').getContext('2d'), 'classico',
        [{ x1: 0, y1: 0, x2: 1, y2: 1, color: '#f00', t: now, th: 'gibi' }, { x1: 0, y1: 0, x2: 1, y2: 1, color: '#f00', t: now }], now, { x: 0, y: 0, w: 10, h: 10 }, { pen: 4, trail: 5 });
      check('tema de quem fez: cada risco no tema dele (o de tema sem risco próprio fica com o de sempre)', plain.length === 1 && !plain[0].th);
    }

    // ---------------------------------------------------------------- 4d) foto do amigo chega pela sala; tour da sala
    {
      const F = window.Foto;
      await until(() => F.of('VIDA B'), 20000, 'foto do B').catch(() => {});
      const rowB = () => [...document.querySelectorAll('#people li')].find((l) => /VIDA B/.test(l.textContent));
      const fb = F.of('VIDA B');
      check('foto: a do amigo chega pela sala e aparece na lista de pessoas', F.valid(fb) && !!rowB() && !!rowB().querySelector('.avatar .av-photo'));
      onRelay(peer().id, { kind: 'photo', img: 'data:image/png;base64,AAAA")' });
      check('foto: mensagem com algo que não é foto não muda nada', F.of('VIDA B') === fb);
      onRelay(peer().id, { kind: 'photo', img: '' });
      check('foto: amigo tirou a foto, volta a inicial na hora', F.of('VIDA B') === '' && !!rowB() && !rowB().querySelector('.av-photo'));
      onRelay(peer().id, { kind: 'photo', img: fb });
      const TU = window.Tour;
      state.layout = 'focus'; render();
      TU.start('sala');
      check('tour da sala: começa em "Compartilhar tela"', !!TU.current() && TU.current().target.id === 'btn-share');
      document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true, cancelable: true }));
      check('tour da sala: as teclas da sala esperam o tour acabar (G não troca para a grade)', state.layout === 'focus', state.layout);
      TU.stop();
      check('tour da sala: fecha sem sobrar nada na tela', !document.getElementById('tour'));
      state.layout = 'grid'; render();
    }

    // ---------------------------------------------------------------- 4e) captura travada no jogo: refaz só a captura
    // (2026-11-22, o Doge: reiniciar a captura inteira travou a placa ao desligar o encoder, e a 2ª vez já ia para o
    // Chromium, tela preta no jogo; o Tarrasque: captura chegando e o encoder sem entregar nada, sem ninguém perceber)
    {
      if (!state.share || !state.share.native) { setOpts('native', '720', 30); selectedSource = src; await startShare(); }
      const sh0 = state.share;
      const recaps = [], recovers = [];
      const realRecover = recoverShare;
      let recapFails = false;
      window.__testRecapture = async (mode) => { recaps.push(mode); if (recapFails) throw new Error('falha de teste'); return mode === 'other' ? 'dxgi' : 'wgc'; };
      recoverShare = async (reason, forceChromium) => { recovers.push([reason, !!forceChromium]); };
      const keepGame = [state.gaming, state.gamingExe];
      capStalls.length = 0; encStalls.length = 0;
      const stall = async () => { // 0 fps com o jogo aberto por mais de 6 s
        const z = { fps: 30, captureFps: 0 };
        captureStallWatch(z); capZero.since -= 7000; captureStallWatch(z);
        await sleep(30);
      };
      try {
        state.gaming = true; state.gamingExe = 'rdr2.exe';
        await stall();
        check('captura travada no jogo, 1ª vez: refaz só a captura (o encoder e a transmissão continuam)',
          recaps.join() === 'same' && recovers.length === 0 && state.share === sh0 && sh0.capture === 'wgc', `${recaps} ${JSON.stringify(recovers)}`);
        await stall();
        check('2ª vez em até 3 min: refaz pelo outro método do Windows (ainda sem Chromium)',
          recaps.join() === 'same,other' && recovers.length === 0 && sh0.capture === 'dxgi', `${recaps} ${JSON.stringify(recovers)}`);
        await stall();
        check('3ª vez: aí sim a captura do Chromium', recovers.length === 1 && recovers[0][1] === true && recaps.length === 2, JSON.stringify(recovers));
        recovers.length = 0; recapFails = true;
        await stall();
        check('refazer a captura não deu: reinicia a transmissão como antes', recovers.length === 1 && recovers[0][1] === false, JSON.stringify(recovers));
        // programas que ficam em tela cheia sem desenhar o tempo todo
        const notGames = ['steamwebhelper.exe', 'whatsapp.root.exe', 'WhatsApp.exe', 'Tela Amigos.exe'].filter((exe) => { state.gamingExe = exe; return gameDrawing(); });
        state.gamingExe = 'rdr2.exe';
        check('Steam e WhatsApp em tela cheia não contam como jogo', notGames.length === 0 && gameDrawing(), notGames.join());
        // codificador parado com a captura chegando (o caso do Tarrasque)
        recovers.length = 0; encStalls.length = 0;
        const silent = { fps: 0, captureFps: 44.5, kbps: 0, convOk: false };
        encoderStallWatch(silent); encZero.since -= 3000; encoderStallWatch(silent);
        check('codificador parado: espera 6 s antes de agir', recovers.length === 0);
        encZero.since -= 4000; encoderStallWatch(silent);
        check('codificador parado há 6 s: reinicia a transmissão (encoder novo)', recovers.length === 1 && recovers[0][1] === false && /codificador/.test(recovers[0][0]), JSON.stringify(recovers));
        encoderStallWatch(silent); encZero.since -= 7000; encoderStallWatch(silent);
        check('codificador parado de novo em até 3 min: captura do Chromium', recovers.length === 2 && recovers[1][1] === true, JSON.stringify(recovers));
        recovers.length = 0;
        encoderStallWatch({ fps: 30, captureFps: 44 }); encoderStallWatch({ fps: 0, captureFps: 0 });
        check('tela parada (nada capturado) ou encoder entregando: o vigia do codificador não age', encZero === null && recovers.length === 0);
      } finally {
        recoverShare = realRecover;
        delete window.__testRecapture;
        [state.gaming, state.gamingExe] = keepGame;
        capStalls.length = 0; encStalls.length = 0; capZero = null; encZero = null;
      }
    }

    // ---------------------------------------------------------------- 4f) placa de captura (console, outro PC)
    // Para o Windows a placa é uma câmera: só o Chromium abre (mesmo com "Nativa" escolhida) e o som vem da
    // entrada de som da placa, sem o tratamento de voz do microfone. Aqui tudo é de mentira (nenhum aparelho).
    {
      const card = { id: 'device:placa1', type: 'device', deviceId: 'placa1', groupId: '', name: 'USB3.0 HD Video' };
      const inputs = [{ deviceId: 'a1', groupId: '', name: 'Digital Audio Interface (USB3.0 HD Audio)' }, { deviceId: 'mic', groupId: 'gm', name: 'Microfone (Realtek(R) Audio)' }];
      const realGum = navigator.mediaDevices.getUserMedia, realHelperStart = window.HelperAudio.start;
      const calls = [];
      let failVideo = null, failAudio = null, helperStarts = 0, prevCardTrack = null, prevEndedAtReopen = null;
      navigator.mediaDevices.getUserMedia = async (c) => {
        calls.push(c);
        if (c.audio) {
          if (failAudio) { const e = failAudio; failAudio = null; throw e; }
          const a = fakeAudio(); fakes.push(a); return new MediaStream([a.track]);
        }
        if (failVideo) { const e = failVideo; failVideo = null; throw e; }
        if (prevCardTrack) prevEndedAtReopen = prevCardTrack.readyState === 'ended';
        const v = fakeVideo('#264'); fakes.push(v); prevCardTrack = v.track; return new MediaStream([v.track]);
      };
      window.HelperAudio.start = async () => { helperStarts++; throw new Error('teste: o som do PC não pode ser capturado'); };
      const keepAudioSetting = state.settings.audio;
      try {
        // qual entrada de som é da placa
        const pick = (s, list) => { const r = cardAudioInput(s, list); return r ? r.deviceId : null; };
        check('som da placa: acha a entrada pelo nome ("USB3.0 HD Video" -> "Digital Audio Interface (USB3.0 HD Audio)")', pick(card, inputs) === 'a1', pick(card, inputs));
        check('som da placa: o mesmo aparelho para o Chromium (groupId) vale mais que o nome', pick({ ...card, groupId: 'gm' }, inputs) === 'mic');
        check('som da placa: Elgato ("Game Capture HD60 S+")', pick({ ...card, name: 'Game Capture HD60 S+' }, [inputs[1], { deviceId: 'el', groupId: '', name: 'Game Capture HD60 S+ Audio' }]) === 'el');
        check('som da placa: nome genérico ("USB Video") não pega o microfone', pick({ ...card, name: 'USB Video' }, [inputs[1]]) === null);
        // escolher a placa no modal troca o som para a entrada dela; voltar para uma tela devolve o de antes
        $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option><option value="all-except">Todo o som</option>' +
          inputs.map((d) => `<option value="in:${d.deviceId}">Entrada: ${d.name}</option>`).join('');
        state.audioInputs = inputs; audioBeforeCard = null;
        $('#opt-audio').value = 'all-except';
        selectedSource = card; applyCardAudio();
        const onCard = $('#opt-audio').value;
        selectedSource = src; applyCardAudio();
        check('modal: escolher a placa troca o som para a entrada dela e voltar para uma tela devolve o som de antes',
          onCard === 'in:a1' && $('#opt-audio').value === 'all-except', onCard + ' -> ' + $('#opt-audio').value);

        // transmitir a placa com "Nativa" escolhida
        setOpts('native', '720', 30);
        $('#opt-audio').value = 'in:a1';
        selectedSource = card; calls.length = 0;
        const nBefore = nativeCalls.length;
        await startShare();
        const vc = (calls.find((c) => c.video) || {}).video || {}, ac = (calls.find((c) => c.audio) || {}).audio || {};
        check('placa: abre pelo Chromium, nunca pela captura nativa', !!state.share && !state.share.native && state.share.source === card && nativeCalls.length === nBefore,
          'share=' + !!state.share + ' nativas=' + (nativeCalls.length - nBefore));
        check('placa: pede a placa certa no tamanho/FPS escolhidos', vc.deviceId && vc.deviceId.exact === 'placa1' && vc.width.max === 1280 && vc.height.max === 720 && vc.frameRate.ideal === 30, JSON.stringify(vc));
        check('placa: o som é a entrada dela, sem cancelar eco/ruído nem nivelar', ac.deviceId && ac.deviceId.exact === 'a1' && ac.echoCancellation === false && ac.noiseSuppression === false &&
          ac.autoGainControl === false && !!state.share.audio && state.share.audioIn && helperStarts === 0, JSON.stringify(ac) + ' helper=' + helperStarts);
        check('placa: o som escolhido fica guardado com a placa (a próxima tela continua com o som de sempre)',
          state.settings.audio === keepAudioSetting && (state.settings.cardAudio || {}).placa1 === 'in:a1' && state.share.settings.audio === 'in:a1',
          state.settings.audio + ' / ' + JSON.stringify(state.settings.cardAudio));
        // reinício da mesma transmissão (Ajustes, rede...): solta a placa antes de abrir de novo
        const sh1 = state.share, a1 = sh1.audio;
        await startShare({ keep: true });
        check('placa: reiniciar solta a imagem e o som de antes e abre de novo com o mesmo som',
          !!state.share && state.share !== sh1 && prevEndedAtReopen === true && a1.readyState === 'ended' && state.share.audioIn && state.share.audio.readyState === 'live',
          'soltou antes=' + prevEndedAtReopen + ' somAntigo=' + a1.readyState);
        // parar: a placa e a entrada de som são soltas (outro programa pode usar)
        const sh2 = state.share;
        await stopShare();
        check('placa: parar solta a placa e a entrada de som', !state.share && sh2.video.readyState === 'ended' && sh2.audio.readyState === 'ended');
        // placa ocupada (OBS aberto com ela)
        clearToasts();
        failVideo = new DOMException('Could not start video source', 'NotReadableError');
        selectedSource = card; await startShare();
        check('placa ocupada por outro programa: não entra no ar e diz para fechar o OBS', !state.share && toasts().some((t) => /placa de captura/.test(t) && /OBS/.test(t)), toasts().join(' | '));
        // a entrada de som não abre: a imagem vai mesmo assim, e quem assiste vê o motivo
        clearToasts();
        failAudio = new DOMException('Could not start audio source', 'NotReadableError');
        selectedSource = card; await startShare();
        check('entrada de som da placa não abriu: a imagem vai sem som, com aviso', !!state.share && !state.share.audio && /entrada de som/.test(state.share.audioWhy) && toasts().some((t) => /Áudio indisponível/.test(t)),
          state.share ? state.share.audioWhy : 'sem transmissão');
        // placa desligada do USB no meio
        clearToasts();
        state.share.video.dispatchEvent(new Event('ended'));
        await until(() => !state.share, 3000, 'parar quando a placa sai').catch(() => {});
        check('placa desligada no meio: a transmissão para e avisa', !state.share && toasts().some((t) => /placa de captura parou/.test(t)), toasts().join(' | '));
      } finally {
        navigator.mediaDevices.getUserMedia = realGum;
        window.HelperAudio.start = realHelperStart;
        if (state.share) await stopShare();
        state.settings.audio = keepAudioSetting; delete state.settings.cardAudio; saveSettings();
        state.audioInputs = []; audioBeforeCard = null;
        $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option>'; $('#opt-audio').value = 'none';
        setOpts('native', '720', 30); selectedSource = src; await startShare(); // volta como estava (transmitindo a tela de teste)
      }
    }

    // ---------------------------------------------------------------- 4g) teste de captura com jogo (o Doge, 2026-11-26)
    // Um amigo de mentira pede o teste pela sala (os dois lados nesta cópia: quem pede e quem faz). O auxiliar não roda
    // nada de verdade: o resultado é o do PC do Doge (a tela congela, com uma janela por cima anda, o DXGI cai).
    {
      const sent = [];
      const realSend = sendRelay, realSfx = Sfx.play;
      const saved = [];
      sendRelay = (to, msg) => { sent.push({ to, ...msg }); };
      // (window.native vem do preload e não aceita troca: o app usa este gancho)
      window.__testSaveDiag = async (text, opts) => { saved.push({ text, opts }); return `C:\\teste\\TelaAmigos-diagnostico-${opts && opts.name}.txt`; };
      Sfx.play = () => {};
      const dogeRep = {
        ok: true, secsPerStep: 5, game: { exe: 'rdr2.exe', width: 3840, height: 2160, monitorWidth: 3840, monitorHeight: 2160, coversMonitor: true, borderless: true },
        steps: [
          { method: 'wgc-monitor', label: 'tela pelo Windows (o que o app usa)', frames: 1, changed: 1, fps: 0.2, maxGapMs: 5000, frontPct: 100, size: '3840x2160' },
          { method: 'wgc-window', label: 'só a janela do jogo pelo Windows', frames: 0, changed: 0, fps: 0, maxGapMs: 5000, frontPct: 100 },
          { method: 'wgc-monitor+tiny', label: 'tela, com uma janelinha do app num canto por cima do jogo', frames: 300, changed: 290, fps: 58, maxGapMs: 40, overlay: 'ok', frontPct: 100 },
          { method: 'wgc-monitor+full', label: 'tela, com uma janela transparente do app cobrindo o jogo', frames: 300, changed: 288, fps: 57.6, maxGapMs: 45, overlay: 'ok', frontPct: 100 },
          { method: 'dxgi', label: 'tela pela duplicação da área de trabalho (DXGI, o outro método)', crashed: true, exitCode: '0xC0000005',
            crash: { module: 'nvwgf2umx.dll', moduleVersion: '32.0.16.2124', exception: '0xc0000005', offset: '0x00000000001a2b3c', dotnet: 'Exception Info: System.AccessViolationException\n   at AcquireNextFrame' } },
        ],
        system: { windows: '25H2 build 26300.1', mpoOverlayTestMode: null, hagsHwSchMode: 2, directxUserGlobal: 'SwapEffectUpgradeEnable=1;VRROptimizeEnable=0;' },
        monitors: [{ name: '\\\\.\\DISPLAY1', width: 3840, height: 2160, hz: 120, adapter: 'NVIDIA GeForce RTX 4070 SUPER', mpo: true, hdr: false, game: true }],
        programs: ['steam', 'discord'],
      };
      let capCalls = 0;
      window.__testCapTest = async () => { capCalls++; await sleep(50); return { type: 'captest', report: dogeRep }; };
      try {
        onSignal({ type: 'peer-joined', id: '7790', name: 'Doge Teste' });
        const fp = state.peers.get('7790');
        render();
        // quem pede: o 🩺 do amigo abre o menu com as duas opções
        const db = fp.personEl && fp.personEl.querySelector('.person-diag');
        db.click();
        const menu = document.querySelector('.menu-pop');
        const items = menu ? [...menu.querySelectorAll('button')].map((b) => b.textContent) : [];
        check('teste de captura: o 🩺 do amigo oferece o diagnóstico e o teste com jogo', items.length === 2 && /diagnóstico/.test(items[0]) && /captura com jogo/.test(items[1]), items.join(' | '));
        menu.querySelectorAll('button')[1].click();
        check('teste de captura: o pedido vai pela sala (sem conexão direta com ele)', sent.some((m) => m.to === '7790' && m.kind === 'captest-req') && capTestIn.has('7790'), JSON.stringify(sent));
        // quem faz: o pedido chega, pergunta antes (nada roda sem o "Começar")
        sent.length = 0;
        onRelay('7790', { kind: 'captest-req' });
        const modal = $('#captest-modal');
        check('teste de captura: o amigo vê o pedido e o que vai acontecer, e nada roda antes do "Começar"',
          !modal.classList.contains('hidden') && /Doge Teste pediu/.test($('#captest-body').textContent) && /Nenhuma imagem/.test($('#captest-body').textContent)
          && capCalls === 0 && sent.some((m) => m.kind === 'captest-status' && m.phase === 'asked'), sent.map((m) => m.kind + ':' + m.phase).join(' '));
        onRelay('7790', { kind: 'captest-status', phase: 'asked' }); // (de volta para quem pediu)
        $('#captest-start').click();
        await until(() => sent.some((m) => m.kind === 'captest-part'), 5000, 'resultado do teste').catch(() => {});
        const parts = sent.filter((m) => m.kind === 'captest-part');
        const text = parts.sort((a, b) => a.i - b.i).map((p) => p.data).join('');
        check('teste de captura: "Começar" roda o teste uma vez e avisa quem pediu', capCalls === 1 && sent.some((m) => m.kind === 'captest-status' && m.phase === 'started'));
        check('teste de captura: o resultado diz que é a otimização do Windows (com janela por cima anda)', /RESULTADO: É a otimização do Windows/.test(text) && /janelinha no canto e janela cobrindo a tela/.test(text), text.split('\n')[3]);
        check('teste de captura: cada jeito com o resultado dele (congelou, andou, caiu com a peça que falhou)',
          /CONGELOU\s+tela pelo Windows/.test(text) && /ANDOU\s+tela, com uma janelinha/.test(text) && /CAIU\s+tela pela duplica/.test(text) && /nvwgf2umx\.dll 32\.0\.16\.2124/.test(text) && /AccessViolation/.test(text));
        check('teste de captura: configurações e monitores no relatório', /agendamento de GPU por hardware: ligado/.test(text) && /otimizações para jogos em janela ligado/.test(text) && /3840x2160 120 Hz/.test(text) && /MPO sim/.test(text) && /dados=\{/.test(text));
        await until(() => /Pronto!/.test($('#captest-progress').textContent), 3000, 'fim do teste').catch(() => {});
        check('teste de captura: a pessoa vê que acabou e para onde foi', /Pronto!/.test($('#captest-progress').textContent) && /foi para Doge Teste/.test($('#captest-progress').textContent), $('#captest-progress').textContent);
        check('teste de captura: o resultado também entra no diagnóstico de quem fez', /último teste de captura com jogo/.test(await buildRendererDiag()));
        // quem pediu: as partes chegam e viram um arquivo
        for (const p of parts) onRelay('7790', { kind: 'captest-part', i: p.i, n: p.n, data: p.data });
        await until(() => saved.length > 0, 3000, 'salvar o teste').catch(() => {});
        check('teste de captura: chega para quem pediu e é salvo com o nome do amigo', saved.length === 1 && saved[0].opts.name === 'teste-captura-Doge Teste' && saved[0].text === text && !capTestIn.has('7790'),
          saved.map((s) => s.opts.name).join());
        $('#captest-close').click();
        // recusou
        sent.length = 0; clearToasts();
        requestCapTest(fp);
        onRelay('7790', { kind: 'captest-status', phase: 'declined' });
        check('teste de captura: o amigo recusou: avisa e para de esperar', !capTestIn.has('7790') && toasts().some((t) => /preferiu não/.test(t)), toasts().join(' | '));
        // quem faz fecha sem começar: quem pediu fica sabendo
        sent.length = 0;
        onRelay('7790', { kind: 'captest-req' });
        $('#captest-close').click();
        check('teste de captura: fechar sem começar avisa quem pediu', modal.classList.contains('hidden') && sent.some((m) => m.kind === 'captest-status' && m.phase === 'declined') && capCalls === 1);
        // as outras conclusões
        const mk = (o) => capTestVerdict({ ...dogeRep, steps: dogeRep.steps.map((s) => ({ ...s, ...(o[s.method] || {}) })) }).code;
        const moving = { frames: 300, changed: 290, maxGapMs: 40 }, frozen = { frames: 0, changed: 0, maxGapMs: 5000 };
        check('teste de captura: conclusões (não aconteceu, só a janela, todos congelados, jogo saiu da frente, sem jogo)',
          mk({ 'wgc-monitor': moving }) === 'no-repro' && mk({ 'wgc-window': moving, 'wgc-monitor+tiny': frozen, 'wgc-monitor+full': frozen }) === 'window'
          && mk({ 'wgc-monitor+tiny': frozen, 'wgc-monitor+full': frozen }) === 'all-frozen' && mk({ 'wgc-monitor': { skipped: 'o jogo não estava na frente' } }) === 'inconclusive'
          && capTestVerdict({ ok: false, error: 'nenhum jogo' }).code === 'no-game');
      } finally {
        sendRelay = realSend; Sfx.play = realSfx;
        delete window.__testCapTest; delete window.__testSaveDiag;
        $('#captest-modal').classList.add('hidden');
        capTestIn.clear(); lastCapTest = null;
        onSignal({ type: 'peer-left', id: '7790' });
      }
    }

    // ---------------------------------------------------------------- 4h) o auxiliar caiu: código, últimas linhas e o registro do Windows
    {
      const keepGame = [state.gaming, state.gamingExe];
      const realRecover = recoverShare;
      const recaps = [];
      window.__testCrashInfo = async (pid, since) => ({ type: 'crash-info', info: { module: 'nvwgf2umx.dll', moduleVersion: '32.0.16.2124', exception: '0xc0000005', offset: '0x1a2b', dotnet: 'Exception Info: System.AccessViolationException\n   at AcquireNextFrame', pid, since } });
      window.__testRecapture = async (mode) => { recaps.push(mode); return mode === 'other' ? 'dxgi' : 'wgc'; };
      recoverShare = async () => {};
      try {
        localStorage.removeItem('recapOtherCrash');
        state.gaming = true; state.gamingExe = 'rdr2.exe';
        capStalls.length = 0;
        await recaptureShare('teste', 'other'); // o outro método... e o auxiliar cai logo depois
        const n0 = appLog.length;
        onHelperExitLog({ type: 'helper-exit', code: 3221225477, pid: 4321, at: Date.now(), tail: ['[video] captura refeita (other): dxgi', '[video] quadro DXGI'] });
        await sleep(1900);
        const logged = appLog.slice(n0).join('\n');
        check('auxiliar caiu: o código em hexadecimal e o que ele quer dizer', /código 3221225477 = 0xC0000005, acesso inválido/.test(logged), logged.slice(0, 200));
        check('auxiliar caiu: as últimas linhas dele vão para o registro', /últimas linhas do auxiliar[\s\S]*captura refeita \(other\)/.test(logged));
        check('auxiliar caiu: o registro do Windows diz qual peça falhou', /peça que falhou nvwgf2umx\.dll 32\.0\.16\.2124, exceção 0xc0000005 em 0x1a2b/.test(logged) && /AccessViolation/.test(logged));
        check('auxiliar caiu logo depois do outro método com o jogo: fica guardado', otherMethodCrashed('rdr2.exe') && !otherMethodCrashed('outro.exe'));
        recaps.length = 0;
        const z = { fps: 30, captureFps: 0 };
        // (o vigia de jogo de verdade pode ter mudado o "jogando" nesse meio tempo: quem usa o PC trocou de janela)
        for (let i = 0; i < 2; i++) { state.gaming = true; state.gamingExe = 'rdr2.exe'; captureStallWatch(z); capZero.since -= 7000; captureStallWatch(z); await sleep(30); }
        check('com esse jogo a 2ª travada refaz pelo mesmo método (não derruba o auxiliar de novo)', recaps.join() === 'same,same', recaps.join());
        const n1 = appLog.length;
        onHelperExitLog({ type: 'helper-exit', code: 0, pid: 4321, at: Date.now() });
        await sleep(50);
        check('auxiliar fechou normal: sem registro de queda', appLog.slice(n1).length === 1 && /código 0\)/.test(appLog[n1]));
      } finally {
        recoverShare = realRecover;
        delete window.__testCrashInfo; delete window.__testRecapture;
        localStorage.removeItem('recapOtherCrash');
        [state.gaming, state.gamingExe] = keepGame;
        capStalls.length = 0; capZero = null; lastOtherRecapture = null;
      }
    }

    // ---------------------------------------------------------------- 4i) Vulkan + NVIDIA: o app muda o ajuste do driver só para o jogo
    // (o Doge, 2026-11-26: RDR2 em Vulkan, tudo congelado com o jogo na frente). O driver não é tocado aqui: o auxiliar
    // responde de mentira.
    {
      const sh = state.share;
      const keep = [state.gaming, state.gamingExe, sh && sh.adapter];
      const realRecover = recoverShare;
      const calls = [];
      let mode = 'normal';
      window.__testRecapture = async (m) => (m === 'other' ? 'dxgi' : 'wgc');
      recoverShare = async () => {};
      window.__testNvPresent = async (exe, action, elevate) => {
        calls.push(`${exe}:${action}${elevate ? ':admin' : ''}`);
        if (action === 'get') return { result: { exe, nvidia: true, profile: 'Red Dead Redemption 2', value: mode === 'layered' ? 1 : null, layered: mode === 'layered' } };
        if (mode === 'admin' && !elevate) return { result: { exe, ok: false, needAdmin: true, status: -137, error: 'não deu para salvar (código -137)' } };
        return { result: { exe, ok: true, profile: 'Red Dead Redemption 2', before: null, after: 1, elevated: !!elevate } };
      };
      const stall = async () => {
        state.gaming = true; state.gamingExe = 'RDR2.exe';
        const z = { fps: 30, captureFps: 0 };
        captureStallWatch(z); capZero.since -= 7000; captureStallWatch(z); await sleep(60);
      };
      try {
        localStorage.removeItem('nvFixed'); localStorage.removeItem('recapOtherCrash');
        nvFixTried.clear(); capStalls.length = 0; clearToasts();
        sh.adapter = 'NVIDIA GeForce RTX 4070 SUPER';
        await stall();
        check('Vulkan/NVIDIA: na 1ª travada só refaz a captura (não mexe no driver)', calls.length === 0, calls.join());
        await stall(); await sleep(100);
        check('Vulkan/NVIDIA: travou de novo com o jogo na frente: lê e liga "em camadas no DXGI" só para o jogo',
          calls.join() === 'rdr2.exe:get,rdr2.exe:on' && !!nvFixed()['rdr2.exe'] && toasts().some((t) => /feche o jogo e abra de novo/.test(t)), `${calls} | ${toasts().join(' | ')}`);
        check('Vulkan/NVIDIA: fica no diagnóstico', /ajuste da NVIDIA feito pelo app[^\n]*rdr2\.exe/.test(await buildRendererDiag()));
        await stall(); await sleep(100);
        check('Vulkan/NVIDIA: uma vez só por jogo', calls.length === 2, calls.join());
        // ainda congela depois do ajuste (o jogo não foi reaberto): avisa para reabrir
        nvFixTried.clear(); calls.length = 0; mode = 'layered'; clearToasts(); capStalls.length = 0;
        await stall(); await stall(); await sleep(100);
        check('Vulkan/NVIDIA: já ajustado e ainda congela: pede para reabrir o jogo, sem mexer de novo', calls.join() === 'rdr2.exe:get' && toasts().some((t) => /Feche o jogo e abra de novo/.test(t)), `${calls} | ${toasts().join(' | ')}`);
        // placa que não é NVIDIA: nada
        nvFixTried.clear(); calls.length = 0; mode = 'normal'; capStalls.length = 0; localStorage.removeItem('nvFixed');
        sh.adapter = 'AMD Radeon(TM) Graphics';
        await stall(); await stall(); await sleep(100);
        check('Vulkan/NVIDIA: placa AMD/Intel: não mexe em nada', calls.length === 0, calls.join());
        // o driver pede administrador: espera sair do jogo para o Windows perguntar
        sh.adapter = 'NVIDIA GeForce RTX 4070 SUPER';
        nvFixTried.clear(); calls.length = 0; mode = 'admin'; capStalls.length = 0; clearToasts();
        await stall(); await stall(); await sleep(2300);
        check('Vulkan/NVIDIA: pede administrador com o jogo na frente: ainda não pergunta', calls.join() === 'rdr2.exe:get,rdr2.exe:on' && !!nvFixPending, calls.join());
        state.gaming = false;
        await until(() => calls.length === 3, 5000, 'pedir a permissão').catch(() => {});
        await sleep(100);
        check('Vulkan/NVIDIA: saiu do jogo: aí sim pede a permissão do Windows e liga', calls[2] === 'rdr2.exe:on:admin' && !!nvFixed()['rdr2.exe'] && !nvFixPending, `${calls} | ${toasts().join(' | ')}`);
      } finally {
        recoverShare = realRecover;
        delete window.__testRecapture; delete window.__testNvPresent;
        if (nvFixPending) { clearInterval(nvFixPending.timer); nvFixPending = null; }
        nvFixTried.clear(); localStorage.removeItem('nvFixed');
        [state.gaming, state.gamingExe] = keep;
        if (sh) sh.adapter = keep[2];
        capStalls.length = 0; capZero = null;
      }
    }

    // ---------------------------------------------------------------- 4j) saída "CABLE Input": aviso de que a voz vai junto
    // (2026-12-12: o AMP//MIX toca a voz tratada no CABLE Input e o Discord usa o CABLE Output como microfone)
    {
      const keepDevs = state.audioDevices, keepHtml = $('#opt-audio').innerHTML, keepVal = $('#opt-audio').value, keepSrc = selectedSource;
      try {
        selectedSource = src;
        state.audioDevices = [{ id: 'cabo', name: 'CABLE Input (VB-Audio Virtual Cable)', isDefault: false, self: false },
          { id: 'jogo', name: 'Voicemeeter AUX Input (VB-Audio Voicemeeter VAIO)', isDefault: false, self: false }];
        $('#opt-audio').innerHTML = '<option value="dev:cabo">x</option><option value="dev:jogo">y</option>';
        $('#opt-audio').value = 'dev:cabo'; updateAudioNote();
        const cabo = $('#share-note').textContent;
        $('#opt-audio').value = 'dev:jogo'; updateAudioNote();
        const jogo = $('#share-note').textContent;
        check('saída "CABLE Input": avisa que a voz do microfone iria para a transmissão (outra saída não)',
          /cabo virtual de microfone/.test(cabo) && /exceto Discord/.test(cabo) && !/cabo virtual/.test(jogo), `${cabo} | ${jogo}`);
      } finally {
        state.audioDevices = keepDevs; $('#opt-audio').innerHTML = keepHtml; $('#opt-audio').value = keepVal; selectedSource = keepSrc;
      }
    }

    // ---------------------------------------------------------------- 4k) "Bloquear sons": a janela, o que fica guardado e o que vai para o auxiliar
    // (programas de mentira; nenhum som é capturado: o início do som é trocado por um que só anota o pedido)
    {
      const H = window.Helper, B = window.SoundBlock, real = { src: H.audioSources, block: H.audioBlock, start: window.HelperAudio.start };
      const keepHtml = $('#opt-audio').innerHTML, keepVal = $('#opt-audio').value, keepSrc = selectedSource, keepNote = $('#share-note').textContent;
      const app = (exe, name, o) => ({ exe, name, never: false, opened: '', ...o });
      let apps = [app('chrome.exe', 'Google Chrome'), app('discord.exe', 'Discord', { never: true }), app('jogo.exe', 'Jogo'), app('spotify.exe', 'Spotify')];
      const sent = [], started = [];
      H.audioSources = async () => ({ type: 'audio-sources', sources: apps });
      H.audioBlock = (l) => { sent.push(l.join(',')); };
      window.HelperAudio.start = async (...a) => { started.push(a); throw new Error('teste: o som do PC não pode ser capturado'); };
      const row = (exe) => document.querySelector(`#block-list input[data-exe="${exe}"]`);
      const btn = $('#btn-block'), shown = (e) => !e.classList.contains('hidden');
      try {
        localStorage.removeItem('audioBlock');
        $('#opt-audio').innerHTML = '<option value="none">Sem áudio</option><option value="all-except">Todo o som</option><option value="app:1">Só: Jogo</option>';
        $('#share-modal').classList.remove('hidden');
        const seen = [];
        for (const v of ['none', 'app:1', 'all-except']) { $('#opt-audio').value = v; updateAudioNote(); seen.push(shown(btn)); }
        check('bloquear sons: o botão só aparece com "Todo o som do PC"', seen.join() === 'false,false,true', seen.join());
        btn.click();
        await until(() => row('jogo.exe'), 3000, 'lista de programas');
        check('bloquear sons: lista os programas com som, o Discord por último e travado',
          [...document.querySelectorAll('#block-list input')].map((i) => i.dataset.exe).join() === 'chrome.exe,jogo.exe,spotify.exe,discord.exe' &&
          row('discord.exe').disabled && row('discord.exe').checked && !row('chrome.exe').checked);
        row('chrome.exe').click(); row('spotify.exe').click();
        check('bloquear sons: vai para o auxiliar na hora e fica guardado', sent.join(' | ') === 'chrome.exe | chrome.exe,spotify.exe' && B.exes().join() === 'chrome.exe,spotify.exe', sent.join(' | '));
        check('bloquear sons: o botão conta e o aviso diz o que não vai', /\(2\)/.test(btn.textContent) && /\(2\)/.test($('#adj-block').textContent) &&
          /Discord, Google Chrome e Spotify/.test($('#share-note').textContent), btn.textContent + ' | ' + $('#share-note').textContent);
        apps = [app('discord.exe', 'Discord', { never: true }), app('jogo.exe', 'Jogo'), app('steam.exe', 'Steam', { opened: 'Google Chrome' })];
        await until(() => row('steam.exe'), 6000, 'a lista se atualizar sozinha');
        check('bloquear sons: programa bloqueado e fechado continua na lista, para poder liberar', !!row('spotify.exe') && row('spotify.exe').checked &&
          /fechado/.test(row('spotify.exe').closest('label').textContent));
        check('bloquear sons: explica quem saiu junto por ter aberto um bloqueado', /também não vai.*Google Chrome/.test(row('steam.exe').closest('label').textContent) && !row('steam.exe').checked);
        row('spotify.exe').click();
        check('bloquear sons: desligar a chave libera o programa', sent[sent.length - 1] === 'chrome.exe' && B.exes().join() === 'chrome.exe', sent[sent.length - 1]);
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        check('bloquear sons: Esc fecha só esta janela', !B.isOpen() && shown($('#share-modal')));
        $('#share-modal').classList.add('hidden');
        // com a transmissão no ar: começar (ou recomeçar) com o som do PC já leva a lista junto do pedido
        await startShare({ keep: true, audio: 'all-except' });
        const a = started[0] || [];
        check('bloquear sons: a transmissão já começa sem os bloqueados', started.length === 1 && a[0] === 'all-except' && (a[3] || []).join() === 'chrome.exe', JSON.stringify(started));
        localStorage.setItem('audioBlock', '{"estragado"');
        check('bloquear sons: lista guardada estragada não derruba nada', B.exes().length === 0 && B.summary() === 'Discord');
      } finally {
        B.close();
        localStorage.removeItem('audioBlock'); B.init();
        H.audioSources = real.src; H.audioBlock = real.block; window.HelperAudio.start = real.start;
        $('#share-modal').classList.add('hidden');
        $('#opt-audio').innerHTML = keepHtml; $('#opt-audio').value = keepVal; $('#share-note').textContent = keepNote;
        if (state.share && state.share.settings.audio !== 'none') await startShare({ keep: true, audio: 'none' });
        selectedSource = keepSrc;
        clearToasts();
      }
    }

    // ---------------------------------------------------------------- 5) caneta depois de a tela sair da página
    if (meTile && meTile.el.isConnected) {
      // a janela escondida do teste não desenha quadros: o desenho do app passa a andar por temporizador
      const realRaf = window.requestAnimationFrame;
      window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 16);
      let raf = 0; requestAnimationFrame(() => { raf++; });
      await sleep(300);
      if (!raf) log('CHECK pulado caneta (a janela escondida não desenha quadros)');
      else {
        // (autor 'me': o traço fica só dentro da janela escondida; o de um amigo apareceria também no
        //  monitor de quem está rodando o teste)
        showInk(state.myId, 'me', 'Fulano', [[0.1, 0.1, 0.2, 0.2]]);
        const parent = meTile.el.parentNode;
        meTile.el.remove();
        await sleep(300);
        check('caneta: a tela saiu da página com um traço vivo e a marca de "desenhando" foi liberada', meTile.trailAnimating === false);
        parent.appendChild(meTile.el);
        showInk(state.myId, 'me', 'Fulano', [[0.3, 0.3, 0.4, 0.4]]);
        await sleep(300);
        check('caneta: volta a desenhar quando a tela reaparece', meTile.trailAnimating === true && meTile.trailLines.length >= 1);
        // teto de traços
        const many = []; for (let i = 0; i < 200; i++) many.push([0.1, 0.1, 0.2, 0.2]);
        for (let i = 0; i < 40; i++) showInk(state.myId, 'me', 'Fulano', many);
        check('caneta: traços demais não acumulam sem limite', meTile.trailLines.length <= 2500, String(meTile.trailLines.length));
        meTile.trailLines.length = 0;
      }
      window.requestAnimationFrame = realRaf;
    } else log('CHECK pulado caneta (sem a minha tela na página)');
    {
      // um amigo mandando traços e mãozinhas sem parar: só passa o ritmo de quem desenha de verdade
      // (o alvo é uma tela que não existe: nada é desenhado, nem aqui nem no monitor)
      const many = []; for (let i = 0; i < 200; i++) many.push([0.1, 0.1, 0.2, 0.2]);
      let segs = 0, points = 0;
      const realInk = window.showInk, realLaser = window.showLaser;
      window.showInk = (_t, _f, _n, s) => { segs += s.length; };
      window.showLaser = () => { points++; };
      for (let i = 0; i < 30; i++) onRelay(peer().id, { kind: 'ink', target: 'ninguem', segs: many });
      for (let i = 0; i < 3000; i++) onRelay(peer().id, { kind: 'point', target: 'ninguem', x: 0.5, y: 0.5 });
      window.showInk = realInk; window.showLaser = realLaser;
      check('enxurrada de traços/mãozinhas de um amigo: só passa o ritmo normal', segs > 0 && segs <= 600 && points > 0 && points <= 400, 'traços=' + segs + ' de 6000, mãozinhas=' + points + ' de 3000');
    }

    // ---------------------------------------------------------------- 6) atraso do som volta ao normal
    {
      const pr = peer();
      const audioRecvs = pr.pc.getReceivers().filter((r) => r.track && r.track.kind === 'audio');
      localStorage.setItem('lat:' + pr.name, 'smooth'); applyPlayoutBuffer();
      const at350 = audioRecvs.length > 0 && audioRecvs.every((r) => r.jitterBufferTarget === 350);
      localStorage.setItem('lat:' + pr.name, 'low'); applyPlayoutBuffer();
      const back = audioRecvs.every((r) => r.jitterBufferTarget == null);
      localStorage.removeItem('lat:' + pr.name); applyPlayoutBuffer();
      check('"Imagem lisa" põe o som em 350 ms e sair dela devolve ao normal', at350 && back, 'em lisa=' + at350 + ' depois=' + audioRecvs.map((r) => r.jitterBufferTarget).join(','));
    }

    // ---------------------------------------------------------------- 6b) refazer a conexão com um amigo, transmitindo
    {
      const real = peer(), id0 = real.id;
      // refazer a conexão de verdade, dos dois lados (o B confere que o quadro da minha tela é o mesmo)
      rebuiltAt.delete(real.name);
      const did = rebuildPeer(id0, true);
      await until(() => { const p = peer(); return p && p !== real && p.pc.connectionState === 'connected' && p.pc.signalingState === 'stable'; }, 15000, 'conexão refeita');
      check('refazer a conexão: volta a conectar com o mesmo amigo', did && peer().id === id0 && peer().epoch > (real.epoch || 0), 'época ' + (real.epoch || 0) + ' -> ' + peer().epoch);
      check('refazer a conexão: não repete em menos de 45 s', rebuildPeer(id0, true) === false);
      rebuiltAt.delete(real.name);
    }

    // ---------------------------------------------------------------- 7) troca de codec com reinício em andamento
    await stopShare();
    if (!window.Sdp.hasH265() || !peer().h265) log('CHECK pulado troca de codec (este PC não tem H.265)');
    else {
      setOpts('native-direct', '720', 60);
      selectedSource = src; delay = 0; nativeCalls.length = 0;
      await startShare();
      const okStart = !!state.share && state.share.direct && state.share.codec === 'hevc';
      check('direta de teste começou em H.265', okStart, state.share ? state.share.codec : 'sem transmissão');
      if (okStart) {
        clearToasts();
        // um reinício qualquer em andamento; no meio dele o amigo "avisa" que não decodifica H.265
        delay = 900; nativeCalls.length = 0;
        const b0 = beats;
        onNative = () => { peer().h265 = false; restartDirectCodec(peer().name, 'hevc'); };
        await startShare({ keep: true });
        await until(() => state.share && state.share.codec === 'h264' && !restartingCodec, 15000, 'a transmissão passar para H.264');
        await sleep(300);
        const warn = toasts().filter((t) => /não decodifica H\.265/.test(t)).length;
        check('troca de codec pedida no meio de outro reinício: espera e troca (sem travar a interface)', state.share.codec === 'h264' && beats - b0 >= 15,
          'codec=' + state.share.codec + ' batidas=' + (beats - b0) + ' pedidos=' + nativeCalls.join('>'));
        check('troca de codec: um aviso só', warn === 1, 'avisos=' + warn);
        peer().h265 = true;
      }
      await stopShare();
    }

    // ---------------------------------------------------------------- 7b) servidor de vídeo só quando precisa
    // A sala de teste não é online, e o servidor de verdade gastaria o limite do mês: a opção fica "ligada" de mentira
    // e o servidor é trocado por um que só conta os pedidos. Confere a decisão (sfuDecide, com amigos de mentira), a
    // medida do upload (uploadShort) e que a transmissão só vai para o servidor quando a decisão manda.
    {
      const realWanted = sfuWanted;
      const S = window.Sfu, real = { publish: S.publish, unpublish: S.unpublish, published: S.published };
      let pubs = 0, unpubs = 0, isPub = false;
      sfuWanted = () => true;
      S.publish = async () => { pubs++; isPub = true; return { s: 'teste', v: 'v1', a: null, n: 1 }; };
      S.unpublish = async () => { unpubs++; isPub = false; };
      S.published = () => isPub;
      try {
        setOpts('native-direct', '720', 60);
        selectedSource = src; delay = 0;
        await startShare();
        await sfuSync();
        const sh = state.share;
        check('servidor quando precisar: a transmissão começa direto (não publica no servidor)', !!sh && pubs === 0 && !sh.sfu && !sfuInUse(), 'publicações=' + pubs);
        const v = (name, st, want = 'full') => ({ name, theyWant: want, pc: { connectionState: st } });
        const t0 = Date.now();
        const two = [v('A', 'connected'), v('B', 'connected')];
        const a = {};
        let d = null;
        for (let i = 0; i < 4; i++) d = sfuDecide(a, two, true, t0 + i * 2000);
        const before = d;
        d = sfuDecide(a, two, true, t0 + 8000);
        check('servidor quando precisar: upload apertado por 10 s seguidos com 2 amigos manda para o servidor (antes não)', before === null && !!d && d.use && !!a.sfuAuto, JSON.stringify(d));
        const b = {};
        sfuDecide(b, two, true, t0); sfuDecide(b, two, false, t0 + 2000);
        for (let i = 2; i < 6; i++) d = sfuDecide(b, two, true, t0 + i * 2000);
        check('servidor quando precisar: uma medida boa no meio recomeça a contagem', d === null && !b.sfuAuto);
        for (const st of ['failed', 'disconnected', 'connecting', 'new']) {
          const e = {}, list = [v('A', 'connected'), v('Léo', st)];
          const d1 = sfuDecide(e, list, false, t0), d2 = sfuDecide(e, list, false, t0 + 9000);
          check(`servidor quando precisar: quem assiste há mais de 8 s sem conexão direta (${st}) manda para o servidor`, d1 === null && !!d2 && d2.use && d2.lost === 'Léo');
        }
        const reco = {}, lista = [v('A', 'connected'), v('Léo', 'connecting')];
        sfuDecide(reco, lista, false, t0);
        lista[1].pc.connectionState = 'connected';
        check('servidor quando precisar: a conexão fechou antes dos 8 s, nada muda', sfuDecide(reco, lista, false, t0 + 9000) === null && !reco.sfuAuto);
        const cpuS = {};
        for (let i = 0; i < 4; i++) sfuDecide(cpuS, two, 'pc', t0 + i * 2000);
        d = sfuDecide(cpuS, two, 'pc', t0 + 8000);
        check('servidor quando precisar: PC sem dar conta de uma cópia para cada amigo (10 s) manda para o servidor', !!d && d.use && d.pc === true, JSON.stringify(d));
        const one = [v('A', 'connected')];
        const f = { sfuAuto: { at: t0, why: 'x' } };
        const f1 = sfuDecide(f, one, false, t0), f2 = sfuDecide(f, one, false, t0 + 20000), f3 = sfuDecide(f, one, false, t0 + 31000);
        check('servidor quando precisar: no servidor, volta ao direto só com um amigo assistindo por 30 s', f1 === null && f2 === null && !!f3 && f3.use === false && !f.sfuAuto);
        const g = { sfuAuto: { at: t0, why: 'x' } };
        sfuDecide(g, one, false, t0);
        const g2 = sfuDecide(g, two, false, t0 + 31000);
        check('servidor quando precisar: com dois ou mais assistindo, fica no servidor', g2 === null && !!g.sfuAuto);
        const h = { sfuAuto: { at: t0, why: 'x' } }, semDireta = [v('Nuke', 'connecting')];
        sfuDecide(h, semDireta, false, t0);
        const h2 = sfuDecide(h, semDireta, false, t0 + 31000);
        check('servidor quando precisar: o único que assiste está sem conexão direta: fica no servidor', h2 === null && !!h.sfuAuto);
        // a medida do upload na nativa direta: bitrate abaixo do que o servidor daria E dois caminhos reclamando
        const k0 = state.nativeKbps;
        const tight = [{ net: { st: { level: 'cong' } } }, { net: { st: { level: 'soft' } } }];
        const oneBad = [{ net: { st: { level: 'cong' } } }, { net: { st: { level: 'ok' } } }];
        state.nativeKbps = 1500;
        const u1 = await uploadShort({ direct: true, settings: { bitrate: 20 } }, tight);
        const u2 = await uploadShort({ direct: true, settings: { bitrate: 20 } }, oneBad);
        state.nativeKbps = 12000;
        const u3 = await uploadShort({ direct: true, settings: { bitrate: 20 } }, tight);
        state.nativeKbps = k0;
        check('servidor quando precisar: upload apertado = bitrate baixo e dois caminhos reclamando (um só, ou bitrate bom, não)', u1 === true && u2 === false && u3 === false, [u1, u2, u3].join(','));
        // a transmissão vai para o servidor e volta conforme a decisão
        sh.sfuAuto = { at: Date.now(), why: 'teste' };
        await sfuSync();
        check('servidor quando precisar: decidido, a transmissão passa a ir pelo servidor', pubs === 1 && !!sh.sfu && sfuInUse(), 'publicações=' + pubs);
        sh.sfuAuto = null;
        await sfuSync();
        check('servidor quando precisar: de volta ao direto, sai do servidor', unpubs === 1 && !sh.sfu && !sfuInUse(), 'saídas=' + unpubs);
      } finally {
        await stopShare();
        sfuWanted = realWanted;
        Object.assign(S, real);
      }
    }

    // ---------------------------------------------------------------- 7e) amigo que só chega pelo servidor de vídeo
    // (2026-11-14: o Nuke, com o Cloudflare WARP ligado, sem conexão direta com ninguém. O servidor ficou instável para
    // quem assistia, entrou na pausa de 5 min e a tela dele ficou preta; e a conexão direta parou em "new" para sempre)
    {
      const now = Date.now(), keep = { until: state.sfuPauseUntil, soft: state.sfuPauseSoft };
      const fake = (st, extra = {}) => ({ name: 'Nuke', sharing: true, sfuPub: { s: 's1', v: 'v1', a: null, n: 3 }, iWant: 'full', pc: { connectionState: st }, ...extra });
      try {
        state.sfuPauseUntil = now + 60000; state.sfuPauseSoft = true;
        check('só pelo servidor: pausa de servidor instável vale para quem tem conexão direta, não para quem só chega por ele',
          sfuPaused() && !sfuPaused(true) && !sfuPullWant(fake('connected')) && sfuPullWant(fake('connecting')) && sfuPullWant(fake('new')));
        state.sfuPauseSoft = false;
        check('só pelo servidor: a pausa do limite do mês vale para todo mundo', sfuPaused(true) && !sfuPullWant(fake('connecting')));
        state.sfuPauseUntil = 0;
        const tres = { sfuFail: { key: 's1/v1', n: 3, at: now - 40000 } };
        check('só pelo servidor: depois de 3 falhas, quem tem conexão direta fica nela; sem ela, tenta de novo',
          !sfuPullWant(fake('connected', tres)) && sfuPullWant(fake('connecting', tres)));
        check('só pelo servidor: falhou agora há pouco, espera antes de tentar de novo', !sfuPullWant(fake('connecting', { sfuFail: { key: 's1/v1', n: 1, at: now - 2000 } })));
        check('só pelo servidor: sem transmissão, ou sem querer ver, não puxa', !sfuPullWant(fake('connecting', { sharing: false })) && !sfuPullWant(fake('connecting', { iWant: 'off' })));
      } finally { state.sfuPauseUntil = keep.until; state.sfuPauseSoft = keep.soft; }
      // conexão direta parada em "new": tudo síncrono (o amigo de mentira não fica na lista entre um intervalo e outro)
      const realRebuild = rebuildPeer;
      const rebuilt = [];
      let restarts = 0;
      const stuck = { id: 'parado', name: 'Parado', pc: { connectionState: 'new', signalingState: 'closed', restartIce() { restarts++; } } };
      rebuildPeer = (id) => { rebuilt.push(id); return true; };
      state.peers.set(stuck.id, stuck);
      try {
        const t0 = Date.now();
        newWatch(t0); newWatch(t0 + 10000);
        const at10 = restarts + rebuilt.length;
        newWatch(t0 + 21000);
        const at21 = { restarts, rebuilt: rebuilt.length };
        newWatch(t0 + 46000);
        check('conexão parada em "new": 20 s negocia de novo, 45 s refaz dos dois lados (antes ficava assim para sempre)',
          at10 === 0 && at21.restarts === 1 && at21.rebuilt === 0 && rebuilt.length === 1 && rebuilt[0] === 'parado', `${at10} ${JSON.stringify(at21)} ${rebuilt.length}`);
        stuck.pc.connectionState = 'connected';
        newWatch(t0 + 50000);
        check('conexão parada em "new": conectou, o vigia esquece', stuck.newSince === null);
      } finally {
        state.peers.delete(stuck.id);
        rebuildPeer = realRebuild;
        newRebuilds.delete('Parado');
      }
    }

    // ---------------------------------------------------------------- 7b2) voltas e refazimentos (revisão da 1.0.82)
    {
      const real = peer(), id0 = real.id, order0 = state.order.join(), focus0 = state.focusId;
      // a sala reiniciou e o amigo voltou com outro número: a mesma pessoa, na mesma posição (tudo síncrono)
      state.focusId = id0;
      renamePeer(real, '~teste');
      const mid = state.peers.get('~teste') === real && !state.peers.has(id0) && state.focusId === '~teste' && !state.order.includes(id0);
      renamePeer(real, id0);
      check('sala reiniciada: o amigo troca de número sem perder a posição nem o foco', mid && state.peers.get(id0) === real && state.focusId === id0 && state.order.join() === order0);
      state.focusId = focus0;

      // resolução inteligente
      const steps = (cur, kbps, opts) => { const st = { low: 0, high: 0 }; let r = null; for (let i = 0; i < 40 && !r; i++) r = smartStep(st, cur, 1080, kbps, 60, 'h264', 4, 10, opts); return r; };
      const need = smartNeedKbps(smartUp(720, 1080), 60, 'h264');
      check('resolução inteligente: com o limite um pouco abaixo do degrau de cima, encostar no limite basta para subir',
        steps(720, need * 0.85, { cap: need * 0.85 }) === 'up' && steps(720, need * 0.85, {}) === null && steps(720, need * 0.5, { cap: need * 0.5 }) === null);
      check('resolução inteligente: tela parada (quase nada saindo) não conta como rede fraca', steps(1080, 60, { busy: false }) === null && steps(1080, 60, { busy: true }) === 'down');

      // versão leve em rede ruim: corta, respeita o piso e volta ao teto
      const lp = { name: 'Leve', lightMax: 0 }, ln = {}, lsh = { codec: 'h264', lightKbps: lightKbps('h264') };
      let now = Date.now(), low = Infinity;
      for (let i = 0; i < 40; i++) { now += 1000; const v = lightLimit(lsh, lp, ln, { fresh: true, loss: 0.3, rtt: 0.05, bwe: 0, pace: 0 }, 0.7, now); if (v < low) low = v; }
      for (let i = 0; i < 90 && lp.lightMax; i++) { now += 1000; lightLimit(lsh, lp, ln, { fresh: true, loss: 0, rtt: 0.05, bwe: 0, pace: 0 }, 1, now); }
      check('versão leve: perda alta corta até o piso de 400 kb/s e, com a rede boa, volta ao teto', Math.round(low * 0.85) === 400 && !lp.lightMax, Math.round(low * 0.85) + ' / ' + lp.lightMax);

      // teste de conexão: a espera que ficou para trás não apaga a da medição seguinte
      const w1 = dcWait({ id: 'med' }, 'pong', 40).then(() => 'ok', () => 'falhou');
      const w2 = dcWait({ id: 'med' }, 'pong', 3000);
      const first = await w1, still = stWait.has('med:pong');
      if (still) stWait.get('med:pong')('chegou');
      check('teste de conexão: a medição seguinte continua valendo quando a anterior desiste', first === 'falhou' && still && await Promise.race([w2, sleep(500)]) === 'chegou');

      // captura que não manda nenhuma imagem: tenta de novo até trocar de método (janela: uma vez só)
      const share0 = state.share, ns0 = state.nativeStats, fail0 = captureFail;
      let tries = 0;
      captureFail = () => { tries++; };
      const starve = (type) => {
        tries = 0;
        state.share = { native: true, source: { type } }; state.nativeStats = null;
        shareStartWatch();
        for (let i = 0; i < 3; i++) { state.share.watchT0 -= 11000; shareStartWatch(); }
        return tries;
      };
      let sc = 0, wi = 0;
      try { sc = starve('screen'); wi = starve('window'); } finally { state.share = share0; state.nativeStats = ns0; captureFail = fail0; }
      check('nenhuma imagem da captura: tela insiste a cada 10 s, janela (pode estar minimizada) só uma vez', sc === 3 && wi === 1, sc + ' / ' + wi);

      // captura do Chromium com o som pelo auxiliar: ele caiu, o som volta sozinho (uma vez por minuto)
      const keep = { start: window.HelperAudio.start, stop: window.HelperAudio.stop, send: window.applySendParams, st: window.sendState, sfu: window.sfuSync };
      let starts = 0;
      const track = { kind: 'audio', readyState: 'live', stop() {} };
      window.HelperAudio.start = async () => { starts++; return track; };
      window.HelperAudio.stop = async () => {};
      window.applySendParams = window.sendState = window.sfuSync = () => {};
      try {
        const sh = state.share = { audio: {}, settings: { ...state.settings, audio: 'all' }, video: null, height: 1080 };
        clearToasts();
        await restartShareAudio(sh);
        const again = sh.audio === track && !toasts().some((x) => /O som da transmissão parou/.test(x));
        await restartShareAudio(sh);
        check('som da transmissão: o auxiliar caiu e o som volta sozinho; caindo de novo logo depois, avisa', again && starts === 1 && sh.audio === null && toasts().some((x) => /O som da transmissão parou/.test(x)), starts + ' ' + again);
      } finally {
        state.share = share0;
        window.HelperAudio.start = keep.start; window.HelperAudio.stop = keep.stop;
        window.applySendParams = keep.send; window.sendState = keep.st; window.sfuSync = keep.sfu;
        clearToasts();
      }
    }

    // ---------------------------------------------------------------- 7c) versão leve da direta: quem vai para ela
    // (o caminho dos quadros é conferido no smoke-test e, com o helper de verdade, no direct-test; aqui só as regras)
    {
      check('versão leve: miniatura e 540p ou menos recebem a leve; tela cheia sem pedir nada, não',
        wantsLight({ theyWant: 'thumb' }) && wantsLight({ theyWant: 'full', theyWantH: 480 }) && !wantsLight({ theyWant: 'full', theyWantH: 720 }) && !wantsLight({ theyWant: 'full' }));
      const fake = { name: 'Rede Fraca', sendQueue: Promise.resolve() };
      const t0 = Date.now();
      clearToasts();
      markWeak(fake, t0);
      const first = fake.weakUntil - t0, ok1 = wantsLight({ theyWant: 'full', weakUntil: fake.weakUntil });
      markWeak(fake, fake.weakEnd + 30000); // caiu de novo logo depois de voltar para a cheia
      const second = fake.weakMs;
      check('versão leve: rede fraca vai para a leve por 1 min; caindo de novo logo depois de voltar, espera o dobro', first === 60000 && ok1 && second === 120000, first + ' / ' + second);
      check('versão leve: avisa quem transmite uma vez (não a cada queda)', toasts().filter((t) => /Rede Fraca/.test(t)).length === 1);
      clearToasts();
      const sentKb = [];
      const vb = window.Helper.videoBitrate;
      window.Helper.videoBitrate = (kb, light) => { if (light) sentKb.push(kb); };
      const sh = { videoLight: {}, lightKbps: 1800, codec: 'h264', lightAt: 0 };
      lightBitrate(sh, 1000);         // a pior rede da leve aguenta ~1 Mb/s: 85% disso
      const a = sh.lightKbps;
      lightBitrate(sh, 1050);         // mudança pequena e logo em seguida: não mexe
      sh.lightAt = 0;
      lightBitrate(sh, Infinity);     // ninguém reclamando: volta ao teto
      window.Helper.videoBitrate = vb;
      check('versão leve: o bitrate acompanha a pior rede dela e volta ao teto (sem ficar mexendo à toa)', a === 850 && sentKb.join(',') === '850,1800' && sh.lightKbps === 1800, sentKb.join(','));
      // o segundo encoder só abre quando alguém precisa, uma vez só; se não abrir, todos ficam na cheia
      const share0 = state.share, start0 = window.NativeVideo.startLight, drop0 = window.NativeVideo.dropLight;
      const send0 = window.applySendParams; window.applySendParams = () => {}; // (transmissão de mentira: nada vai para o amigo)
      let asked = 0, settle = null, dropped = '';
      window.NativeVideo.startLight = (kb) => { asked = kb; return new Promise((ok, no) => { settle = { ok, no }; }); };
      window.NativeVideo.dropLight = (why) => { dropped = why; };
      const mk = () => ({ videoLight: {}, lightKbps: 1300, codec: 'hevc', lightState: 'off', lightAt: 0, direct: false, settings: state.settings, video: null, height: 1080 }); // (com altura: a resolução inteligente, a cada segundo, não procura o vídeo)
      const l1 = state.share = mk();
      window.Helper.videoBitrate = (kb, light) => { if (light) sentKb.push('cedo'); };
      lightBitrate(l1, 700); // desligada: o bitrate dela não pode mudar sem o encoder saber
      ensureLight(l1); const during = l1.lightState, kb1 = asked; asked = 0;
      ensureLight(l1); const twice = asked;
      settle.ok(); await sleep(30);
      check('versão leve: liga uma vez só, quando alguém precisa, com o bitrate certo', during === 'starting' && kb1 === 1300 && twice === 0 && l1.lightState === 'on' && l1.lightKbps === 1300 && !sentKb.includes('cedo'), during + ' ' + kb1 + ' ' + twice + ' ' + l1.lightState);
      window.Helper.videoBitrate = vb;
      const l2 = state.share = mk();
      ensureLight(l2); settle.no(new Error('sem sessão de encoder')); await sleep(30);
      check('versão leve: a placa não abriu o segundo encoder -> todos na cheia', l2.lightState === 'failed' && l2.videoLight === null);
      const l3 = state.share = mk(); l3.lightState = 'on';
      onHelperEvent({ type: 'video-light-error', message: 'encoder parou' }); await sleep(30);
      check('versão leve: o encoder dela parou no meio -> todos voltam para a cheia', l3.lightState === 'failed' && l3.videoLight === null && dropped === 'encoder parou');
      state.share = share0; window.NativeVideo.startLight = start0; window.NativeVideo.dropLight = drop0; window.applySendParams = send0;
      for (const p of state.peers.values()) applySendParams(p);
    }

    // ---------------------------------------------------------------- 7c1) quadrinho "Uso do PC"
    {
      const real = window.Helper.usage, seen0 = state.windowSeen;
      let asks = 0;
      window.Helper.usage = (p) => { asks++; return real(p); };
      state.windowSeen = true;
      const before = !!$('#uso-card');
      window.Uso.set(true);
      await until(() => window.Uso.last() && window.Uso.last().pc.cpu != null, 12000, 'medir o uso do PC').catch(() => {});
      const u = window.Uso.last();
      const okRow = (r) => !!r && r.cpu >= 0 && r.cpu <= 100 && r.ram > 5;
      check('uso do PC: mede o app, a transmissão e o PC inteiro', !!u && okRow(u.app) && okRow(u.live) && u.pc.ram > u.app.ram && u.ramTotal > u.pc.ram && u.app.ram > 50, JSON.stringify(u));
      check('uso do PC: o quadrinho mostra as linhas (desligado, ele não existe)', !before && /Transmissão/.test($('#uso-card').textContent) && /PC inteiro/.test($('#uso-card').textContent) && $('#opt-uso').checked);
      {
        const card = $('#uso-card'), head = card.querySelector('.uso-head'), pos0 = localStorage.getItem('usoPos');
        const drag = (x, y) => {
          const r = head.getBoundingClientRect(), ev = (t, cx, cy) => head.dispatchEvent(new PointerEvent(t, { clientX: cx, clientY: cy, button: 0, pointerId: 77, bubbles: true }));
          ev('pointerdown', r.left + 5, r.top + 5); ev('pointermove', x + 5 + (r.left - card.getBoundingClientRect().left), y + 5 + (r.top - card.getBoundingClientRect().top)); ev('pointerup', 0, 0);
          const b = card.getBoundingClientRect(); return [Math.round(b.left), Math.round(b.top), b.right <= innerWidth && b.bottom <= innerHeight && b.left >= 0 && b.top >= 0];
        };
        const a = drag(120, 90), kept = JSON.parse(localStorage.getItem('usoPos') || '{}'), far = drag(9000, 9000);
        window.Uso.set(false); localStorage.setItem('usoPos', JSON.stringify({ x: 120, y: 90 })); window.Uso.set(true);
        const back = $('#uso-card').getBoundingClientRect();
        check('uso do PC: arrastar muda de lugar, fica guardado e nunca sai da janela', Math.abs(a[0] - 120) < 3 && Math.abs(a[1] - 90) < 3 && Math.abs(kept.x - 120) < 3 && far[2] && Math.round(back.left) === 120 && Math.round(back.top) === 90, JSON.stringify([a, kept, far, back.left, back.top]));
        if (pos0 === null) localStorage.removeItem('usoPos'); else localStorage.setItem('usoPos', pos0);
      }
      state.windowSeen = false; await sleep(1500);
      const n0 = asks; await sleep(2600);
      check('uso do PC: com a janela escondida ninguém mede', asks === n0, asks - n0);
      window.Uso.set(false);
      check('uso do PC: desligar tira o quadrinho', !$('#uso-card') && !$('#opt-uso').checked && localStorage.getItem('uso') === '0');
      window.Helper.usage = real; state.windowSeen = seen0;
    }

    // ---------------------------------------------------------------- 7c2) a minha prévia só decodifica se alguém a usa
    // (o decodificador segura vários quadros inteiros na memória da placa)
    {
      const keep = { gaming: state.gaming, seen: state.windowSeen, pip: state.pipId, isOn: window.Clips.isOn, isRec: window.Clips.isRecording, gh: localStorage.getItem('gamehide') };
      const at = (o) => {
        state.gaming = !!o.game; state.windowSeen = !o.min; state.pipId = o.pip ? 'me' : null;
        window.Clips.isOn = (id) => id === 'me' && !!o.replay; window.Clips.isRecording = (id) => id === 'me' && !!o.rec;
        if (o.hidden) state.hidden.add('me'); else state.hidden.delete('me');
        localStorage.setItem('gamehide', o.keepOnGame ? '0' : '1');
        return previewNeeded();
      };
      const hid = state.hidden.has('me');
      const on = [at({}), at({ game: 1, keepOnGame: 1 })], off = [at({ min: 1 }), at({ game: 1 }), at({ hidden: 1 })];
      const used = [at({ game: 1, replay: 1 }), at({ min: 1, replay: 1 }), at({ game: 1, rec: 1 }), at({ min: 1, pip: 1 }), at({ hidden: 1, rec: 1 })];
      Object.assign(state, { gaming: keep.gaming, windowSeen: keep.seen, pipId: keep.pip });
      Object.assign(window.Clips, { isOn: keep.isOn, isRecording: keep.isRec });
      if (hid) state.hidden.add('me'); else state.hidden.delete('me');
      localStorage.setItem('gamehide', keep.gh === null ? '0' : keep.gh);
      check('prévia: ligada quando aparece; desligada com a janela minimizada, com o jogo aberto ou escondida', on.every(Boolean) && !off.some(Boolean), on + ' / ' + off);
      check('prévia: o replay, a gravação e a janelinha da minha tela continuam com imagem no jogo e minimizado', used.every(Boolean), String(used));
    }

    // ---------------------------------------------------------------- 7d) a placa de vídeo está codificando?
    // (nomes e tamanhos medidos neste Electron; o caso real é o do diagnóstico de 2026-11-12)
    {
      const nv = 'MediaFoundationVideoEncodeAccelerator (NVIDIA H.264 Encoder MFT)';
      const S = (w, h, enc, hw, mime = 'video/H264') => ({ w, h, enc, hw, mime });
      check('placa codificando: tudo na placa, nada a avisar', softEncode([S(1280, 720, nv, true), S(1920, 1080, nv, true)]) === null);
      check('placa codificando: OpenH264 pequeno (320x180) é normal', softEncode([S(320, 180, 'OpenH264', false), S(1280, 720, nv, true)]) === null);
      check('placa codificando: tudo grande no OpenH264 (placa travada) = "placa"', softEncode([S(1280, 720, 'OpenH264', false), S(1280, 720, 'OpenH264', false)]) === 'placa');
      check('placa codificando: sem o powerEfficientEncoder, pelo nome', softEncode([S(1280, 720, 'OpenH264')]) === 'placa' && softEncode([S(1280, 720, nv)]) === null);
      check('placa codificando: parte na placa e parte no processador = "limite"', softEncode([S(1280, 720, nv, true), S(1280, 720, 'OpenH264', false)]) === 'limite');
      check('placa codificando: AV1 no libaom = "codec"', softEncode([S(1280, 720, 'libaom', false, 'video/AV1')]) === 'codec');
      check('placa codificando: servidor com camadas (adaptador com placa e OpenH264) não avisa',
        softEncode([S(1280, 720, `SimulcastEncoderAdapter (OpenH264, ${nv})`, true), S(320, 180, `SimulcastEncoderAdapter (OpenH264, ${nv})`, true)]) === null);
      // o aviso só depois de 3 medidas seguidas, uma vez; e some quando a placa volta
      const sh = {}, bad = [S(1280, 720, 'OpenH264', false)];
      for (const k of Object.keys(softWarned)) delete softWarned[k]; // (um aviso de verdade antes, no teste, não conta)
      const realToast = toast;
      let toasts = 0;
      toast = () => { toasts++; };
      try {
        softCheck(sh, bad); softCheck(sh, bad);
        const before = sh.soft;
        softCheck(sh, bad);
        const at3 = sh.soft;
        softCheck(sh, bad);
        softCheck(sh, [S(1280, 720, nv, true)]);
        check('placa codificando: com a codificação pela placa desligada no Chromium, avisa mesmo sem o nome do encoder',
        softEncode([S(1280, 720, '', undefined)], true) === 'placa' && softEncode([S(1280, 720, '', undefined)], false) === null && softEncode([S(320, 180, '', undefined)], true) === null);
      check('placa codificando: avisa na 3ª medida seguida, uma vez só, e limpa quando a placa volta',
          !before && at3 === 'placa' && toasts === 1 && sh.soft === null && /placa/.test(sh.encSeen || ''), `${before} ${at3} toasts=${toasts} ${sh.encSeen}`);
      } finally { toast = realToast; }
    }

    // ---------------------------------------------------------------- 8) clipe segue a tela quando a trilha troca
    {
      const v1 = fakeVideo('#135'), a1 = fakeAudio(); fakes.push(v1, a1);
      let cur = new MediaStream([v1.track, a1.track]);
      const on = window.Clips.toggle('teste', cur, 'teste', { source: () => cur });
      await sleep(2500);
      const before = window.Clips.build('teste');
      // a tela "reinicia": trilhas novas (relógio do zero), as antigas acabam
      const v2 = fakeVideo('#531'), a2 = fakeAudio(); fakes.push(v2, a2);
      cur = new MediaStream([v2.track, a2.track]);
      v1.stop(); a1.stop();
      await sleep(3000);
      let after = null, err = '';
      try { after = window.Clips.build('teste'); } catch (e) { err = e.message; }
      const txt = after ? new TextDecoder('latin1').decode(new Uint8Array(after.buffer)) : '';
      check('replay ligado e gravando', on === true && !!before && before.seconds > 1.2, before ? before.seconds.toFixed(1) + ' s' : 'vazio');
      check('replay continua depois de a trilha da tela trocar', !!after && after.seconds > (before ? before.seconds : 0) + 1.5, after ? after.seconds.toFixed(1) + ' s' : 'erro: ' + err);
      check('clipe montado com imagem e som (horários emendados sem erro)', !!after && /avc1/.test(txt) && /Opus/.test(txt), after ? Math.round(after.buffer.byteLength / 1000) + ' kB' : err);
      window.Clips.stop('teste');
    }
    // o codificador do replay para no meio (a placa travou): o replay começa outro e volta a guardar
    {
      const Real = window.VideoEncoder;
      let made = 0, killed = false;
      window.VideoEncoder = class extends Real {
        constructor(init) { super(init); this.n = 0; this.first = made++ === 0; }
        encode(f, o) { if (this.first && ++this.n === 30) { killed = true; this.close(); return; } return super.encode(f, o); }
      };
      window.VideoEncoder.isConfigSupported = (c) => Real.isConfigSupported(c);
      const v = fakeVideo('#246'), a = fakeAudio(); fakes.push(v, a);
      const cur = new MediaStream([v.track, a.track]);
      try {
        window.Clips.toggle('teste2', cur, 'teste2', { source: () => cur });
        await until(() => killed, 8000, 'o codificador parar').catch(() => {});
        await sleep(4500);
        let clip = null, err = '';
        try { clip = window.Clips.build('teste2'); } catch (e) { err = e.message; }
        check('replay: o codificador parou no meio e o replay voltou sozinho', killed && made >= 2 && !!clip && clip.seconds > 1.2,
          `parou=${killed} codificadores=${made} ${clip ? clip.seconds.toFixed(1) + ' s' : 'vazio ' + err}`);
      } finally { window.Clips.stop('teste2'); window.VideoEncoder = Real; v.stop(); a.stop(); }
    }

    // ---------------------------------------------------------------- 9) câmera: dois cliques
    gum = 0; gumDelay = 500; gumStreams.length = 0;
    toggleCamera(); toggleCamera();
    await sleep(1000);
    check('câmera com dois cliques seguidos: abre uma vez só', gum === 1 && !!state.camera, 'aberturas=' + gum);
    await toggleCamera();
    check('câmera desligada: a trilha para', !state.camera && gumStreams.every((s) => s.getTracks().every((t) => t.readyState === 'ended')));

    // ---------------------------------------------------------------- 10) opção "abrir com o Windows" fora do app instalado
    clearToasts();
    $('#opt-autostart').checked = true;
    await $('#opt-autostart').onchange();
    check('"abrir com o Windows" rodando sem instalar: desmarca e avisa', $('#opt-autostart').checked === false && toasts().some((t) => /Só funciona no app instalado/.test(t)));

    // ---------------------------------------------------------------- 11) câmera abrindo e a pessoa sai da sala
    gum = 0; gumDelay = 500; gumStreams.length = 0;
    toggleCamera();
    await sleep(100);
    sendRelay(null, { kind: 'chat', text: 'fim-a' });
    await sleep(200);
    await leaveRoom();
    await sleep(700);
    check('sair da sala com a câmera ainda abrindo: ela não fica ligada', !state.camera && gumStreams.length === 1 && gumStreams[0].getTracks().every((t) => t.readyState === 'ended'));
    check('a interface seguiu respondendo o teste inteiro', beats > 100, String(beats));
    log('A OK');
  } catch (e) { log('FALHOU A: ' + ((e && e.stack) || e)); try { sendRelay(null, { kind: 'chat', text: 'fim-a' }); } catch {} }
  for (const f of fakes) f.stop();
  await sleep(300);
  await stopShare().catch(() => {});
  await leaveRoom().catch(() => {});
  setTimeout(() => window.close(), 800);
}

async function pageB() {
  const { sleep, log, until, check } = window.T;
  try {
    for (const k of ['clipSys', 'mediactl', 'gamehide', 'autoMeasure']) localStorage.setItem(k, '0');
    await sleep(800);
    // Esta cópia abre JÁ no Fliperama (guardado pela rodada anterior, no fim deste roteiro): é o tema que tira quatro
    // botões da barra de cima. Trocar de tema tem de devolver todos na ordem da página (na v1.0.60 "Parar" voltava
    // antes de "+ 2ª tela" e "Ajustes", até reabrir o app).
    {
      const HOME = 'btn-stats,btn-camera,btn-share,btn-share2,btn-adjust,btn-stop,btn-options,btn-leave,btn-close-room';
      const top = () => [...document.querySelector('.top-actions').children].map((e) => e.id).join(',');
      const bootTheme = window.Themes.current;
      window.Themes.set('classico');
      if (bootTheme === 'fliperama') check('abrir o app no Fliperama e trocar de tema: botões de cima na ordem certa', top() === HOME, top());
      else log('CHECK pulado abrir o app no Fliperama e trocar de tema (vale a partir da segunda rodada: o tema fica guardado agora)');
      localStorage.setItem('theme', 'fliperama'); // só para a próxima abertura desta cópia de teste; agora segue no Clássico
    }
    // "Entrar sozinho na última sala": com a opção ligada, o app tem que entrar sem ninguém clicar
    const already = !$('#room').classList.contains('hidden'); // (rodada anterior deixou ligado: entrou ao abrir)
    if (!already) {
      localStorage.setItem('autoJoin', '1'); localStorage.setItem('name', 'VIDA B'); localStorage.setItem('hostIp', '127.0.0.1'); localStorage.setItem('lastRole', 'guest');
      $('#host-ip').value = '127.0.0.1';
      autoJoinOnStart();
    }
    let joined = true;
    // o motivo que o A manda quando a placa dele não codifica (só no modo TELA_TEST_ARGS=--disable-accelerated-video-encode)
    let sawSw = null;
    setInterval(() => { for (const p of state.peers.values()) if (p.health && p.health.sw) sawSw = p.health.sw; }, 500);
    await until(() => !$('#room').classList.contains('hidden'), 8000, 'entrar sozinho').catch(() => { joined = false; });
    check('"entrar sozinho na última sala" entra sem clique' + (already ? ' (já ao abrir o app)' : ''), joined);
    localStorage.setItem('autoJoin', '0');
    if (!joined) { $('#name').value = 'VIDA B'; checkName(); joinRoom('127.0.0.1'); await until(() => !$('#room').classList.contains('hidden'), 15000, 'entrar na sala'); }
    window.Foto.setMine(await window.Foto.fromFile(await window.T.photoFile('#3a8', '#fd4'))); // a foto do B vai para o A (ele confere)
    // o A refaz a conexão no meio do roteiro: o quadro da tela dele tem de continuar o mesmo (volume, zoom, tela cheia, replay)
    const rb = rebuildPeer;
    let redo = null;
    rebuildPeer = (id, tell, epoch) => {
      const p = state.peers.get(id), el = p && p.tile && p.tile.el;
      const r = rb(id, tell, epoch), q = state.peers.get(id);
      if (r && !tell) redo = { had: !!el, same: !!(q.tile && q.tile.el === el), fresh: q !== p };
      return r;
    };
    await until(() => /fim-a/.test($('#chat-log').textContent), 170000, 'A terminar');
    check('refazer a conexão: o quadro da tela do amigo continua o mesmo', !!redo && redo.fresh && redo.same, JSON.stringify(redo));
    const rowA = [...document.querySelectorAll('#people li')].find((l) => /VIDA A/.test(l.textContent));
    check('foto: a do A chegou no B e aparece na lista de pessoas', window.Foto.valid(window.Foto.of('VIDA A')) && !!rowA && !!rowA.querySelector('.av-photo'));
    if (window.SW_MODE) check('placa sem codificar: o amigo recebe o motivo (para o indicador dele)', sawSw === 'placa', String(sawSw));
    else check('placa codificando: o amigo não recebe aviso de processador', sawSw === null, String(sawSw));
    log('B OK');
  } catch (e) { log('FALHOU B: ' + ((e && e.stack) || e)); }
  await sleep(300);
  await leaveRoom().catch(() => {});
  setTimeout(() => window.close(), 500);
}
/* eslint-enable no-undef */

function run(name, fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tela-vida-'));
  const file = path.join(dir, name + '.js');
  // TELA_TEST_ARGS: chaves a mais para o Chromium das cópias (ex.: --disable-accelerated-video-encode)
  const extra = (process.env.TELA_TEST_ARGS || '').split(/\s+/).filter(Boolean);
  const swMode = extra.includes('--disable-accelerated-video-encode');
  fs.writeFileSync(file, `${swMode ? 'window.SW_MODE = true;\n' : ''}(${pageCommon})();\n(${fn})();\n`);
  const env = { ...process.env, TELA_PROFILE: 'smoke-' + name, TELA_PORT: String(PORT), TELA_TEST_SCRIPT: file, TELA_TEST_HIDDEN: '1', ELECTRON_ENABLE_LOGGING: '' };
  delete env.ELECTRON_RUN_AS_NODE;
  const child = spawn(electronPath, ['.', ...extra], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [];
  let rest = '';
  child.stderr.on('data', () => {});
  child.stdout.on('data', (d) => {
    rest += d.toString();
    const parts = rest.split(/\r?\n/); rest = parts.pop();
    for (const l of parts) {
      const m = /SMOKE [0-9.]+ (.*)$/.exec(l);
      if (!m) { if (VERBOSE && /\[page\]/.test(l)) console.log(`  [${name}] ${l.slice(0, 300)}`); continue; }
      lines.push(m[1]);
      console.log(`  [${name}] ${m[1]}`);
    }
  });
  return { child, lines, done: new Promise((r) => child.on('exit', r)) };
}

(async () => {
  const server = await createSignalingServer(PORT);
  const a = run('vidaA', pageA);
  await new Promise((r) => setTimeout(r, 2000));
  const b = run('vidaB', pageB);
  const t = setTimeout(() => { console.log('TEMPO ESGOTADO'); a.child.kill(); b.child.kill(); }, 200000); // só as cópias de teste
  await Promise.all([a.done, b.done]);
  clearTimeout(t);
  try { server.close(); } catch {}

  const all = [...a.lines, ...b.lines];
  const checks = all.filter((l) => l.startsWith('CHECK '));
  const failed = checks.filter((l) => l.startsWith('CHECK FALHOU'));
  const skipped = checks.filter((l) => l.startsWith('CHECK pulado'));
  const errors = all.filter((l) => l.startsWith('ERRO ') || l.startsWith('FALHOU '));
  const fails = [...failed.map((l) => l.slice(13)), ...errors];
  if (!a.lines.includes('A OK')) fails.push('a cópia A não chegou ao fim');
  if (!b.lines.includes('B OK')) fails.push('a cópia B não chegou ao fim');
  console.log(`\n${checks.length - failed.length - skipped.length} conferências passaram, ${failed.length} falharam, ${skipped.length} puladas`);
  console.log(fails.length ? `TESTE DO CICLO DA TRANSMISSÃO FALHOU:\n  - ${fails.join('\n  - ')}` : 'TESTE DO CICLO DA TRANSMISSÃO PASSOU');
  process.exit(fails.length ? 1 : 0);
})();
