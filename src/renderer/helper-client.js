// Cliente do AudioHelper: fala direto com o processo utilitário por um MessagePort
// (vídeo/áudio não passam pelo processo principal do app).
window.Helper = (() => {
  let port = null;
  let nextId = 1;
  const pending = new Map(); // id -> { expect, resolve, timer }
  const queue = [];          // comandos enviados antes do canal existir
  let onPcm = null, onVideo = null, onSys = null, onVideoLight = null;
  let lastKey = -1e9, keyTimer = null;
  const eventListeners = [];

  window.addEventListener('message', (e) => {
    if (!e.data || !e.data.__helperPort || !e.ports || !e.ports[0]) return;
    const restarted = !!port;
    port = e.ports[0];
    // canal novo com um já existente = o processo do helper caiu e voltou: o que estava
    // pendente nunca vai ter resposta, e a captura (se havia) acabou
    if (restarted) {
      for (const id of [...pending.keys()]) settle(id, { type: 'error', message: 'o AudioHelper reiniciou' });
      for (const f of eventListeners) { try { f({ type: 'helper-exit', code: 'reinício' }); } catch {} }
    }
    port.onmessage = onMessage;
    for (const m of queue.splice(0)) port.postMessage(m);
  });

  function settle(id, msg) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    p.resolve(msg);
  }

  function onMessage(e) {
    const m = e.data;
    if (m.t === 'pcm') { if (onPcm) onPcm(m.d); return; }
    if (m.t === 'video') { if (onVideo) onVideo(m.d); return; }
    if (m.t === 'video-light') { if (onVideoLight) onVideoLight(m.d); return; }
    if (m.t === 'sys') { if (onSys) onSys(m.d); return; }
    if (m.t !== 'event') return;
    const msg = m.msg;
    if (msg.id != null && pending.has(msg.id)) settle(msg.id, msg);
    else if (msg.id == null) {
      // helper antigo (sem id): responde ao pedido mais antigo que espera este tipo
      for (const [id, p] of pending) {
        if (p.expect === msg.type) { settle(id, msg); break; } // erro sem id é de outro comando
      }
    }
    if (msg.type === 'helper-exit' || msg.type === 'helper-error') {
      for (const id of [...pending.keys()]) settle(id, { type: 'error', message: 'o AudioHelper fechou' });
    }
    for (const f of eventListeners) { try { f(msg); } catch (err) { console.warn(err); } }
  }

  function send(cmd) {
    const m = { t: 'cmd', cmd };
    if (port) port.postMessage(m); else queue.push(m);
  }

  function request(cmd, expect, timeout = 10000) {
    const id = nextId++;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve({ type: 'error', message: 'Sem resposta do AudioHelper' });
      }, timeout);
      pending.set(id, { expect, resolve, timer });
      send({ ...cmd, id });
    });
  }

  return {
    list: () => request({ cmd: 'list' }, 'list'),
    audioStart: (mode, pid, device, block) => request({ cmd: 'start', mode, pid, device, block }, 'started'),
    // programas que não vão no "Todo o som do PC" (ver bloqueio.js); vale na hora se já estiver transmitindo
    audioBlock: (exes) => send({ cmd: 'audio-block', exes }),
    audioSources: () => request({ cmd: 'audio-sources' }, 'audio-sources'),
    audioGain: (exe, gain) => send({ cmd: 'audio-gain', exe, gain }),
    mediaKey: (key) => send({ cmd: 'media-key', key }),
    mixerApps: () => request({ cmd: 'mixer-apps' }, 'mixer-apps', 5000),
    audioStop: () => request({ cmd: 'stop' }, 'stopped'),
    async videoStart(opts) {
      const target = await window.native.videoTarget({ sourceId: opts.sourceId, displayId: opts.displayId });
      if (opts.crop) target.crop = opts.crop; // só uma área da tela (frações 0..1)
      return request({
        cmd: 'video-start', target, fps: opts.fps, kbps: opts.kbps, maxWidth: opts.maxWidth, maxHeight: opts.maxHeight,
        codec: opts.codec || 'h264',
      }, 'video-started', 15000);
    },
    videoStop: () => request({ cmd: 'video-stop' }, 'video-stopped'),
    // liga a versão leve da transmissão em andamento (um segundo encoder em cima da mesma captura)
    videoLightStart: (o) => request({ cmd: 'video-light-start', maxWidth: o.maxWidth, maxHeight: o.maxHeight, fps: o.fps, kbps: o.kbps }, 'video-light-started', 10000),
    // refaz só a captura (o encoder continua): mode 'same' ou 'other' (troca o método do Windows)
    videoRecapture: (mode) => request({ cmd: 'video-recapture', mode }, 'video-recaptured', 10000),
    // keyframe vai para todos os amigos (um encoder só) e é grande: pedidos juntos viram um só,
    // no máximo um a cada 0,7 s (vários amigos pedindo ao mesmo tempo não viram uma enxurrada)
    videoKey: (light) => {
      // a versão leve tem o seu encoder: o keyframe dela é pequeno e só vai para quem está nela
      if (light) { send({ cmd: 'video-key', light: true }); return; }
      const wait = lastKey + 700 - performance.now();
      if (wait <= 0) { lastKey = performance.now(); send({ cmd: 'video-key' }); return; }
      if (!keyTimer) keyTimer = setTimeout(() => { keyTimer = null; lastKey = performance.now(); send({ cmd: 'video-key' }); }, wait);
    },
    diag: () => request({ cmd: 'video-diag' }, 'video-diag', 8000),
    // teste de captura com jogo: espera o jogo ficar na frente (até 3 min) e tenta cada jeito de capturar
    // (o andamento chega como eventos "captest-progress")
    capTest: (secs = 5) => request({ cmd: 'captest', secs }, 'captest', 8 * 60000),
    // o que o Windows anotou sobre a queda de um auxiliar anterior
    crashInfo: (pid, since) => request({ cmd: 'crash-info', pid, since }, 'crash-info', 20000),
    // "Método de apresentação Vulkan/OpenGL" da NVIDIA para um jogo: action get | on | auto (elevate: pode pedir a
    // permissão de administrador do Windows, se o driver exigir)
    nvPresent: (exe, action = 'get', elevate = false) => request({ cmd: 'nv-present', exe, action, elevate }, 'nv-present', elevate ? 90000 : 15000),
    // quanto o app (estes processos) e a transmissão (o auxiliar) estão usando do PC (ver uso.js)
    usage: (pids) => request({ cmd: 'usage', pids }, 'usage', 8000),
    gameWatch: (on) => request({ cmd: 'game-watch', on }, 'game-watch'),
    videoBitrate: (kbps, light) => send({ cmd: 'video-bitrate', kbps, light: light ? true : undefined }),
    sysStart: () => request({ cmd: 'sysaudio-start' }, 'sysaudio-started'),
    sysStop: () => request({ cmd: 'sysaudio-stop' }, 'sysaudio-stopped'),
    onSys: (cb) => { onSys = cb; },
    onPcm: (cb) => { onPcm = cb; },
    onVideo: (cb) => { onVideo = cb; },
    onVideoLight: (cb) => { onVideoLight = cb; },
    onEvent: (cb) => { eventListeners.push(cb); },
  };
})();
