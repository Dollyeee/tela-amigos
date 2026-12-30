// Tela Amigos no celular: só assistir (docs/assistir/, no site do GitHub Pages). Página comum do navegador, sem o app.
//
// Fala com a sala online (online-server/src/index.js) e com o app de cada amigo do mesmo jeito que o app do PC
// (src/renderer/app.js): mesma sinalização, "perfect negotiation", canal de dados 7, pedidos de qualidade ("want") e
// o servidor de vídeo pelo mesmo sfu.js. Para o app do amigo o celular é mais um amigo que assiste e nunca transmite:
// manda o estado "sharing: false", diz o que decodifica e, com a economia de dados, pede 480 linhas (na "Nativa
// direta" isso já faz o app mandar a versão leve: 960x540, 30 fps). Nada aqui abre câmera, microfone ou captura.
// sdp.js e sfu.js são cópias de src/renderer (scripts/web-sync.js copia; o teste confere que estão iguais).
(() => {
  'use strict';
  const VERSION = 'web-2';
  const SERVER_DEFAULT = 'wss://tela-amigos.telaamigos-dolle.workers.dev';
  const SITE = 'https://dollyeee.github.io/tela-amigos/assistir/';
  const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/;
  const qs = new URLSearchParams(location.search);
  // teste automático (scripts/web-test.js): a sala num servidor local
  const testServer = qs.get('servidor');
  const SERVER = testServer && /^ws:\/\/(127\.0\.0\.1|localhost):\d{2,5}$/.test(testServer) ? testServer : SERVER_DEFAULT;
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  };

  // ---------------------------------------------------------------- registro (vai no diagnóstico)
  const logLines = [];
  const safe = (o) => { try { return JSON.stringify(o); } catch { return String(o); } };
  function note(level, args) {
    const text = args.map((a) => (a instanceof Error ? a.message : a && typeof a === 'object' ? safe(a) : String(a))).join(' ');
    logLines.push(`${new Date().toISOString()} [${level}] ${text.slice(0, 600)}`);
    if (logLines.length > 400) logLines.splice(0, logLines.length - 400);
  }
  for (const [k, level] of [['log', 'info'], ['warn', 'warning'], ['error', 'error']]) {
    const orig = console[k].bind(console);
    console[k] = (...a) => { note(level, a); orig(...a); };
  }
  window.addEventListener('error', (e) => note('error', [e.message]));
  window.addEventListener('unhandledrejection', (e) => note('error', [`promessa: ${(e.reason && e.reason.message) || e.reason}`]));

  // ---------------------------------------------------------------- estado
  // o que o celular pede para quem transmite (kbps/fps: o app 1.0.78 em diante respeita; antes, só a altura)
  const QUAL = {
    leve: { maxH: 540, kbps: 2500, fps: 30, label: 'Economia', desc: 'Economia de dados: imagem em 540p, no máximo 1,1 GB por hora (menos com a tela parada).' },
    max: { maxH: 0, kbps: 0, fps: 0, label: 'Máxima', desc: 'Qualidade máxima: a imagem original. Pode passar de 5 GB por hora: use no Wi-Fi.' },
  };
  const S = {
    ws: null, myId: null, myName: '', code: '', resume: null, leaving: false, inRoom: false,
    ice: [{ urls: 'stun:stun.cloudflare.com:3478' }, { urls: 'stun:stun.l.google.com:19302' }],
    sfuServer: false, sfuPauseUntil: 0, sfuPauseSoft: false, sfuLosses: [], sfuLastErr: '', sfuLimitAt: 0,
    peers: new Map(), order: [], focusId: null,
    quality: store.get('qualidade') === 'max' ? 'max' : 'leve',
    soundOn: store.get('som') !== '0', soundBlocked: false,
    away: false, rx: new WeakMap(), rxTotal: 0, enteredAt: 0,
  };

  function toast(text, kind = '') {
    const box = $('#avisos');
    const el = document.createElement('div');
    el.className = `aviso ${kind}`;
    el.textContent = text;
    box.appendChild(el);
    while (box.children.length > 3) box.firstChild.remove();
    setTimeout(() => el.remove(), kind === 'erro' ? 6500 : 4000);
  }
  // mesma cor por nome do app (nameHue)
  function nameHue(name) {
    let h = 0;
    for (const ch of String(name || '?').trim().toLowerCase()) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 360;
  }
  const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toFixed(2).replace('.', ',')} GB` : `${Math.round(b / 1e6)} MB`);
  const plainName = (n) => String(n || '').replace(/\s*📱$/u, '');
  const phoneName = (n) => `${plainName(n).slice(0, 26)} 📱`; // os amigos veem que é um celular (só assiste)

  // ---------------------------------------------------------------- entrada
  function lobbyError(msg) { $('#erro-entrada').textContent = msg || ''; }
  function initEntrada() {
    const fromUrl = (qs.get('sala') || decodeURIComponent(location.hash.slice(1)) || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    $('#nome').value = store.get('nome') || '';
    $('#codigo').value = CODE_RE.test(fromUrl) ? fromUrl : (store.get('ultimaSala') || '');
    $('#codigo').addEventListener('input', (e) => {
      const el = e.target, v = el.value.toUpperCase().replace(/[\s-]/g, '').slice(0, 6);
      if (el.value !== v) el.value = v;
    });
    $('#form-entrar').addEventListener('submit', (e) => { e.preventDefault(); entrar(); });
    if (!$('#nome').value) $('#nome').focus({ preventScroll: true });
  }
  function entrar() {
    const name = plainName($('#nome').value.trim().replace(/\s+/g, ' '));
    const code = $('#codigo').value.trim().toUpperCase().replace(/[\s-]/g, '');
    if (!name) { lobbyError('Digite seu nome.'); $('#nome').focus(); return; }
    if (!CODE_RE.test(code)) {
      lobbyError('O código tem 6 letras e números (sem I, O, 0 e 1). Confira no app de quem está na sala.');
      $('#codigo').focus();
      return;
    }
    lobbyError('');
    store.set('nome', name);
    S.myName = phoneName(name);
    S.code = code;
    S.resume = null;
    S.leaving = false;
    setJoining(true);
    unlockMedia();
    openSocket(false);
  }
  function setJoining(on) {
    $('#btn-entrar').disabled = on;
    $('#btn-entrar').textContent = on ? 'Entrando…' : 'Entrar e assistir';
  }
  // no toque em "Entrar" (gesto da pessoa): o iPhone só deixa tocar som num vídeo que já foi "tocado" num gesto
  function unlockMedia() {
    const v = $('#video');
    v.muted = !S.soundOn;
    try { const p = v.play(); if (p) p.catch(() => {}); } catch {}
  }

  // ---------------------------------------------------------------- sala (sinalização)
  let heartbeat = null, reconnectTimer = null, reconnectTry = 0;
  function openSocket(reconnecting) {
    let ws;
    try { ws = new WebSocket(`${SERVER}/sala/${S.code}`); } catch (e) {
      setJoining(false);
      lobbyError(`Endereço inválido (${e.message}).`);
      return;
    }
    S.ws = ws;
    let opened = false, lastMsg = Date.now();
    // conexão morta (celular saiu do Wi-Fi, tela apagada): não espera o fechamento "educado", que leva até ~10 s
    const drop = () => {
      const f = ws.onclose;
      if (!f || ws !== S.ws) return;
      ws.onclose = null;
      try { ws.close(); } catch {}
      f();
    };
    S.checkLink = () => { if (ws === S.ws && opened && Date.now() - lastMsg > 10000) drop(); };
    const timeout = setTimeout(() => { if (!opened) ws.close(); }, 8000);
    ws.onopen = () => {
      opened = true;
      clearTimeout(timeout);
      ws.send(JSON.stringify({ type: 'join', name: S.myName, resume: S.resume }));
      window.Sfu.setSender((m) => { if (S.ws === ws && ws.readyState === 1) ws.send(JSON.stringify(m)); else throw new Error('sala desconectada'); });
      clearInterval(heartbeat);
      heartbeat = setInterval(() => {
        if (ws !== S.ws) return;
        if (Date.now() - lastMsg > 15000) { drop(); return; } // a sala parou de responder: reconecta
        if (ws.readyState === 1) ws.send('{"type":"ping"}');
      }, 5000);
    };
    ws.onmessage = (e) => {
      lastMsg = Date.now();
      let msg;
      try { msg = JSON.parse(e.data); } catch { return; }
      if (window.Sfu.onMessage(msg)) return;
      onSignal(msg);
    };
    ws.onclose = () => {
      clearTimeout(timeout);
      if (ws !== S.ws || S.leaving) return;
      if (!S.inRoom) {
        setJoining(false);
        if (!$('#erro-entrada').textContent) {
          lobbyError(opened ? 'A sala fechou a conexão. Tente de novo.' : `Não consegui conectar na sala ${S.code}. Confira sua internet e tente de novo.`);
        }
        return;
      }
      scheduleReconnect();
    };
  }
  function scheduleReconnect() {
    clearInterval(heartbeat);
    reconnectTry++;
    $('#reconectando').hidden = false;
    clearTimeout(reconnectTimer);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!S.leaving && S.inRoom) openSocket(true);
    }, Math.min(5000, 500 * 2 ** Math.min(reconnectTry, 4)));
  }
  function sendRelay(to, data) {
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ type: 'relay', to, data }));
  }

  function onSignal(msg) {
    switch (msg.type) {
      case 'welcome': {
        if (Array.isArray(msg.ice) && msg.ice.length) S.ice = msg.ice.slice(0, 6);
        S.sfuServer = !!msg.sfu;
        S.resume = { id: msg.id, token: msg.token };
        $('#reconectando').hidden = true;
        reconnectTry = 0;
        const peers = Array.isArray(msg.peers) ? msg.peers : [];
        if (S.inRoom) {
          const resumed = !!msg.resumed && msg.id === S.myId;
          if (!resumed) {
            // a sala reiniciou (ou o lugar expirou): recomeça com todo mundo
            for (const id of [...S.peers.keys()]) removePeer(id);
            S.myId = msg.id;
            window.Sfu.reset();
            sfuRecover('a sala reiniciou', false);
          } else {
            const ids = new Set(peers.map((p) => String(p.id)));
            for (const id of [...S.peers.keys()]) if (!ids.has(id)) removePeer(id);
            for (const p of peers) { const ex = S.peers.get(String(p.id)); if (ex && ex.name !== p.name) removePeer(String(p.id)); }
          }
          for (const p of peers) createPeer(String(p.id), String(p.name || '?'));
          if (resumed) for (const peer of S.peers.values()) { // (conexão criada agora: o estado já foi)
            sendState(peer.id);
            sendRelay(peer.id, { kind: 'state-req' }); // o que eles mandaram enquanto eu estava fora se perdeu
            unstickNegotiation(peer);
            peer.iWant = null; // e os meus pedidos também: render manda de novo
            if (peer.sfuPub) sendRelay(peer.id, { kind: 'sfu-pull', on: !!peer.sfuIn });
          }
          render();
          toast('Reconectado à sala.');
          break;
        }
        S.myId = msg.id;
        enterRoom(peers.length);
        for (const p of peers) createPeer(String(p.id), String(p.name || '?'));
        render();
        break;
      }
      case 'peer-joined': {
        const id = String(msg.id);
        if (S.peers.has(id)) removePeer(id);
        createPeer(id, String(msg.name || '?'));
        toast(`${msg.name} entrou na sala`);
        render();
        break;
      }
      case 'peer-left': {
        const p = S.peers.get(String(msg.id));
        if (p) toast(`${p.name} saiu`);
        removePeer(String(msg.id));
        break;
      }
      case 'relay': onRelay(String(msg.from), msg.data || {}); break;
      case 'room-closed': toast('Quem hospeda fechou a sala.'); leaveRoom(); break;
      case 'sfu-limit': {
        // o limite grátis do mês do servidor de vídeo acabou: todos seguem pela conexão direta
        const first = !S.sfuLimitAt || Date.now() - S.sfuLimitAt > 3600000;
        S.sfuLimitAt = Date.now();
        S.sfuPauseUntil = Date.now() + 6 * 3600000;
        S.sfuPauseSoft = false;
        if (first) toast('O limite do mês do servidor de vídeo acabou: as telas seguem pela conexão direta.', 'erro');
        window.Sfu.reset();
        sfuRecover('limite do mês atingido', false);
        break;
      }
      case 'error':
        lobbyError(msg.message === 'Sala cheia' ? 'A sala está cheia (máximo de 12 pessoas).' : String(msg.message || 'Erro na sala'));
        break;
    }
  }

  function enterRoom(othersN) {
    S.inRoom = true;
    S.enteredAt = Date.now();
    setJoining(false);
    $('#entrada').hidden = true;
    $('#sala').hidden = false;
    $('#sala-codigo').textContent = S.code;
    store.set('ultimaSala', S.code);
    try { history.replaceState(null, '', `${location.pathname}${location.search}#${S.code}`); } catch {}
    addChat('', othersN ? `Você entrou na sala ${S.code}.` : `Você entrou na sala ${S.code}, mas ainda não tem ninguém nela.`, 'sis');
  }

  function leaveRoom() {
    S.leaving = true;
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
    clearInterval(heartbeat);
    endReady(null);
    S.inRoom = false; // antes de tirar os amigos: render não manda mais pedidos
    for (const id of [...S.peers.keys()]) removePeer(id);
    window.Sfu.reset();
    S.focusId = null;
    S.order = [];
    if (S.ws) {
      const ws = S.ws;
      S.ws = null;
      ws.onclose = null;
      try { ws.send('{"type":"leave"}'); } catch {}
      setTimeout(() => { try { ws.close(); } catch {} }, 200);
    }
    keepAwake(false);
    $('#reconectando').hidden = true;
    $('#sala').hidden = true;
    $('#entrada').hidden = false;
    $('#chat-log').textContent = '';
    const v = $('#video');
    v.srcObject = null;
    $('#cam').srcObject = null;
    setJoining(false);
  }

  // ---------------------------------------------------------------- mensagens dos amigos
  const PHOTO_OK = /^data:image\/(webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/;
  function onRelay(from, data) {
    const peer = S.peers.get(from);
    if (!peer) return;
    switch (data.kind) {
      case 'state-req': // o amigo reconectou à sala: reenvia o meu estado e os meus pedidos
        sendState(from);
        unstickNegotiation(peer);
        if (peer.iWant) sendWant(peer);
        if (peer.sfuPub) sendRelay(from, { kind: 'sfu-pull', on: !!peer.sfuIn });
        break;
      case 'sdp':
      case 'ice': {
        const p = epochPeer(peer, data); // null: é de uma conexão que já foi refeita
        if (p) p.sigChain = p.sigChain.then(() => (data.kind === 'sdp' ? handleDescription(p, data.description, data) : handleCandidate(p, data.candidate)));
        break;
      }
      case 'state': onState(peer, data); break;
      case 'photo':
        peer.photo = typeof data.img === 'string' && data.img.length <= 48000 && PHOTO_OK.test(data.img) ? data.img : null;
        paintFriends();
        break;
      case 'health':
        peer.health = {
          direct: !!data.direct, cpu: !!data.cpu, gaming: !!data.gaming,
          cap: Number.isFinite(data.cap) ? data.cap : null, target: Number.isFinite(data.target) ? data.target : null,
          out: Number.isFinite(data.out) ? data.out : null,
        };
        break;
      case 'rebuild': // o amigo refez a conexão entre nós
        if (Number.isFinite(data.e) && data.e <= peer.epoch) break; // aviso repetido, ou nós dois refizemos ao mesmo tempo
        rebuildPeer(from, false, Number.isFinite(data.e) ? data.e : undefined);
        break;
      case 'diag-req': sendMyDiag(peer, true).catch((e) => console.warn('enviar diagnóstico', e)); break;
      case 'chat': {
        const text = String(data.text || '').trim();
        if (text) addChat(peer.name, text.slice(0, 300));
        break;
      }
      case 'media-done': addChat('', String(data.text || '').slice(0, 200), 'sis'); break;
      case 'react':
        if (typeof data.emoji === 'string' && data.emoji.length <= 8 && String(data.target) === String(S.focusId)) showReaction(data.emoji, peer.name);
        break;
      case 'ready-check': onReadyCheck(peer, data); break;
      case 'ready': onReady(from, String(data.id)); break;
      case 'ready-cancel': if (ready && ready.id === String(data.id)) endReady(`${peer.name} cancelou`); break;
      default: break; // o resto (caneta, ponteiro, pedidos de quem transmite...) não vale para quem só assiste
    }
  }

  function onState(peer, data) {
    const was = peer.sharing;
    peer.sharing = !!data.sharing;
    peer.canRebuild = !!data.rb;
    peer.hasAudio = !!data.audio;
    peer.hasCam = !!data.cam;
    peer.mobile = !!data.mobile;
    peer.sourceName = String(data.sourceName || '').slice(0, 120);
    if (data.screenId) { peer.remoteScreenId = String(data.screenId); peer.remoteCamId = data.camId ? String(data.camId) : null; }
    // transmissão pelo servidor de vídeo: puxa de lá
    const sp = data.sfu && typeof data.sfu === 'object' && typeof data.sfu.s === 'string' && typeof data.sfu.v === 'string'
      ? { s: data.sfu.s.slice(0, 64), v: data.sfu.v.slice(0, 64), a: typeof data.sfu.a === 'string' ? data.sfu.a.slice(0, 64) : null, n: data.sfu.n === 1 ? 1 : 3 } : null;
    if (!sp) peer.sfuFail = null;
    peer.sfuPub = sp;
    if (peer.sharing && !was) {
      peer.sharingSince = Date.now();
      if (!S.order.includes(peer.id)) S.order.push(peer.id);
      toast(`${peer.name} começou a transmitir`);
      if (S.focusId && S.focusId !== peer.id) addChat('', `${peer.name} também está transmitindo: toque no nome dele para trocar.`, 'sis');
    } else if (!peer.sharing && was) toast(`${peer.name} parou de transmitir`);
    resolveTracks(peer);
    render();
    sfuPullSync(peer);
  }

  // ---------------------------------------------------------------- WebRTC com cada amigo
  function createPeer(id, name, epoch = 0) {
    if (S.peers.has(id)) return;
    const pc = new RTCPeerConnection({ iceServers: S.ice, bundlePolicy: 'max-bundle' });
    const peer = {
      id, name, pc, epoch, // epoch: o número desta conexão (ver epochPeer)
      polite: Number(S.myId) > Number(id),
      makingOffer: false, ignoreOffer: false, settingAnswer: false, pendingNegotiation: false, pendingCands: [],
      sigChain: Promise.resolve(),
      sharing: false, hasAudio: false, hasCam: false, sourceName: '', photo: null, mobile: false,
      videoTracks: new Map(), p2pAudio: null, main: { video: null, audio: null }, cam: null,
      iWant: null, iWantH: null, iWantQ: null, health: null, createdAt: Date.now(),
    };
    // canal de dados: só depois da oferta do PC (openDataChannel). Criado já aqui, a 1ª oferta do celular teria só ele;
    // ela bate com a do PC, é desfeita, e o Chromium passa a recusar o canal em toda resposta -> renegociação sem fim
    // e imagem travando (visto no teste com H.265). O app sempre oferece primeiro; se não oferecer, abre sozinho.
    peer.dcTimer = setTimeout(() => { if (S.peers.get(id) === peer) openDataChannel(peer); }, 5000);
    pc.onnegotiationneeded = () => negotiate(peer);
    pc.onsignalingstatechange = () => {
      if (pc.signalingState === 'stable' && peer.pendingNegotiation) { peer.pendingNegotiation = false; negotiate(peer); }
    };
    pc.onicecandidate = ({ candidate }) => {
      // só IPv4 (o app ignora IPv6)
      if (candidate && candidate.candidate && !candidateAddr(candidate).includes(':') && S.peers.get(id) === peer) sendRelay(id, { kind: 'ice', candidate: candidate.toJSON(), e: peer.epoch });
    };
    pc.ontrack = (e) => {
      if (e.track.kind === 'audio') peer.p2pAudio = e.track;
      else {
        const sid = (e.streams && e.streams[0] && e.streams[0].id) || `sem-id-${peer.videoTracks.size}`;
        peer.videoTracks.set(sid, e.track);
      }
      resolveTracks(peer);
    };
    pc.onconnectionstatechange = () => {
      clearTimeout(peer.downTimer);
      if (pc.connectionState === 'disconnected' && !peer.polite) {
        peer.downTimer = setTimeout(() => {
          if (S.peers.get(id) === peer && pc.connectionState === 'disconnected') { try { pc.restartIce(); } catch {} }
        }, 6000);
      }
      if (pc.connectionState === 'failed') { try { pc.restartIce(); } catch {} }
      console.log(`conexão com ${name}: ${pc.connectionState}`);
      paintFriends();
      paintStatus();
    };
    S.peers.set(id, peer);
    sendState(id);
  }
  // canal de dados combinado dos dois lados (mesmo id do app): ping, medição e o "quanto recebi"
  function openDataChannel(peer) {
    clearTimeout(peer.dcTimer);
    if (peer.dc || peer.pc.signalingState === 'closed') return;
    try {
      peer.dc = peer.pc.createDataChannel('tela', { negotiated: true, id: 7 });
      peer.dc.binaryType = 'arraybuffer';
      peer.dc.onmessage = (e) => onDataMessage(peer, e.data);
    } catch (e) { console.warn('canal de dados', e.message); }
  }
  const candidateAddr = (c) => (c && (c.address || String(c.candidate || '').split(' ')[4])) || '';

  function sendState(to) {
    sendRelay(to, {
      kind: 'state', sharing: false, audio: false, audioWhy: '', sourceName: '', cam: false,
      screenId: null, camId: null, share2: false, share2Name: '', s2Id: null, sfu: null,
      h265: window.Sdp.hasH265(), // decodifico H.265? (o app decide o codec da "Nativa direta" por todos)
      av1: window.Sdp.hasAV1Hw(),
      rb: 1,   // sei refazer a conexão a pedido ("rebuild")
      sfu2: 1, // puxo H.265/AV1 pelo servidor de vídeo
      mobile: 1, web: VERSION,
    });
  }
  window.Sdp.av1Ready.then(() => { if (window.Sdp.hasAV1Hw()) for (const p of S.peers.values()) sendState(p.id); });

  async function negotiate(peer) {
    const pc = peer.pc;
    if (pc.signalingState === 'closed') return;
    if (pc.signalingState !== 'stable' || peer.makingOffer) { peer.pendingNegotiation = true; return; }
    try {
      peer.makingOffer = true;
      const offer = await pc.createOffer();
      if (pc.signalingState !== 'stable') { peer.pendingNegotiation = true; return; }
      await pc.setLocalDescription(window.Sdp.stereoAnswer(offer));
      const d = pc.localDescription;
      if (!d || d.type !== 'offer') return; // uma oferta do PC chegou no meio e desfez a minha
      peer.offerN = (peer.offerN || 0) + 1;
      peer.offerAt = Date.now();
      peer.offerTries = 0;
      sendDesc(peer, d, { n: peer.offerN });
    } catch (e) {
      if (pc.signalingState === 'closed') return; // a conexão foi refeita enquanto a oferta era feita
      console.error('negociar', e);
      if (peerDesynced(peer, e)) return;
      peer.pendingNegotiation = true;
    } finally {
      peer.makingOffer = false;
    }
    if (peer.pendingNegotiation && pc.signalingState === 'stable') {
      setTimeout(() => { if (peer.pendingNegotiation && pc.signalingState === 'stable') { peer.pendingNegotiation = false; negotiate(peer); } }, 300 + Math.random() * 400);
    }
  }

  // As mesmas regras do app (src/renderer/app.js, com a explicação completa): cada conexão tem um número ("e") que sobe
  // quando ela é refeita, cada oferta tem o seu ("n") e a resposta diz qual respondeu ("re"). O que é de uma conexão
  // anterior é ignorado, e uma oferta ou resposta perdida é mandada de novo IGUAL. Antes a oferta era desfeita e feita
  // outra, o PC recusava ("order of m-lines") e a conexão inteira era refeita toda vez que a sala reiniciava.
  function sendDesc(peer, d, extra) {
    if (S.peers.get(peer.id) !== peer) return;
    sendRelay(peer.id, { kind: 'sdp', description: { type: d.type, sdp: d.sdp }, e: peer.epoch, ...extra });
  }
  function epochPeer(peer, data) {
    const e = Number.isFinite(data.e) ? data.e : null;
    if (e == null || e === peer.epoch) return peer;
    if (e < peer.epoch) {
      if (Date.now() - (peer.nudgeAt || 0) > 3000) { peer.nudgeAt = Date.now(); sendRelay(peer.id, { kind: 'rebuild', e: peer.epoch }); }
      return null;
    }
    const id = peer.id;
    rebuildPeer(id, false, e);
    sendRelay(id, { kind: 'state-req' }); // o estado que ele mandou junto com o aviso também se perdeu
    return S.peers.get(id) || null;
  }
  function resendOffer(peer, why) {
    const d = peer.pc.localDescription;
    if (peer.pc.signalingState !== 'have-local-offer' || !d || d.type !== 'offer') return;
    peer.offerAt = Date.now();
    peer.offerTries = (peer.offerTries || 0) + 1;
    console.warn(`oferta para ${peer.name} sem resposta (${why}): mandando de novo`);
    sendDesc(peer, d, { n: peer.offerN });
  }
  setInterval(() => {
    if (!S.ws || S.ws.readyState !== 1) return;
    const now = Date.now();
    for (const peer of S.peers.values()) {
      if (peer.pc.signalingState !== 'have-local-offer' || peer.makingOffer || !peer.offerAt) continue;
      const tries = peer.offerTries || 0;
      if (tries < 6 && now - peer.offerAt > (tries < 3 ? 3000 : 10000)) resendOffer(peer, `${Math.round((now - peer.offerAt) / 1000)} s`);
    }
  }, 2000);

  async function handleDescription(peer, description, tag = {}) {
    const pc = peer.pc;
    if (pc.signalingState === 'closed') return;
    if (!description || (description.type !== 'offer' && description.type !== 'answer') || typeof description.sdp !== 'string') return;
    if (description.type === 'answer') {
      if (pc.signalingState !== 'have-local-offer' || (tag.re != null && tag.re !== peer.offerN)) return; // repetida ou de outra oferta
    } else if (tag.n != null && tag.n === peer.gotN && peer.myAnswer) {
      const cur = pc.currentLocalDescription; // a mesma oferta de novo: a minha resposta se perdeu
      sendDesc(peer, cur && cur.type === 'answer' ? cur : peer.myAnswer, { re: tag.n });
      return;
    }
    try {
      const readyForOffer = !peer.makingOffer && (pc.signalingState === 'stable' || peer.settingAnswer);
      const collision = description.type === 'offer' && !readyForOffer;
      peer.ignoreOffer = !peer.polite && collision;
      if (peer.ignoreOffer) return;
      peer.settingAnswer = description.type === 'answer';
      try { await pc.setRemoteDescription({ type: description.type, sdp: description.sdp }); } finally { peer.settingAnswer = false; }
      if (peer.pendingCands.length) for (const c of peer.pendingCands.splice(0)) await handleCandidate(peer, c);
      if (description.type === 'offer') {
        openDataChannel(peer); // a oferta do PC já traz o canal: entra aceito na resposta, sem oferta minha
        // "stereo=1" na resposta: sem isso o navegador decodifica o som estéreo do amigo em mono
        await pc.setLocalDescription(window.Sdp.stereoAnswer(await pc.createAnswer()));
        peer.gotN = tag.n;
        peer.myAnswer = pc.currentLocalDescription || pc.localDescription;
        sendDesc(peer, peer.myAnswer, { re: tag.n });
      }
    } catch (e) {
      if (pc.signalingState === 'closed') return;
      console.error('sdp', e);
      peerDesynced(peer, e);
    }
  }

  async function handleCandidate(peer, candidate) {
    if (candidate && candidate.candidate && candidateAddr(candidate).includes(':')) return;
    if (!peer.pc.remoteDescription) { peer.pendingCands.push(candidate); return; }
    try { await peer.pc.addIceCandidate(candidate); } catch (e) { if (!peer.ignoreOffer) console.warn('ice', e.message); }
  }

  // a sala caiu no meio de uma negociação: manda a mesma oferta de novo; se só os endereços se perderam, troca de novo
  function unstickNegotiation(peer) {
    const n = peer.offerN;
    clearTimeout(peer.unstickTimer);
    peer.unstickTimer = setTimeout(() => {
      if (S.peers.get(peer.id) !== peer) return;
      if (peer.pc.signalingState === 'have-local-offer') { if (peer.offerN === n) resendOffer(peer, 'a sala caiu no meio'); return; }
      if (peer.pc.signalingState === 'stable' && peer.pc.remoteDescription && ['new', 'connecting'].includes(peer.pc.connectionState)) {
        try { peer.pc.restartIce(); } catch (e) { console.warn('reiniciar ICE', e.message); }
      }
    }, 1500);
  }

  // as duas pontas se perderam ("m-lines" fora de ordem): refaz a conexão dos dois lados (quem é "impolite" age)
  function peerDesynced(peer, e) {
    if (!/m-lines/i.test(String((e && e.message) || e))) return false;
    if (S.peers.get(peer.id) !== peer || peer.desyncTimer) return true;
    const tryNow = () => {
      peer.desyncTimer = null;
      if (S.peers.get(peer.id) !== peer) return;
      if (rebuildPeer(peer.id, true)) return;
      peer.desyncTimer = setTimeout(tryNow, Math.max(1000, 45000 - (Date.now() - (rebuiltAt.get(peer.name) || 0)) + 200));
    };
    peer.desyncTimer = setTimeout(tryNow, peer.polite ? 8000 : 300);
    return true;
  }

  const rebuiltAt = new Map();
  function rebuildPeer(id, tell, epoch) {
    const peer = S.peers.get(id);
    if (!peer) return false;
    const next = epoch != null ? epoch : (peer.epoch || 0) + 1;
    if (tell) {
      if (Date.now() - (rebuiltAt.get(peer.name) || 0) < 45000) return false;
      rebuiltAt.set(peer.name, Date.now());
      sendRelay(id, { kind: 'rebuild', e: next }); // chega antes da oferta da conexão nova (mesma fila)
    }
    console.warn(`refazendo a conexão com ${peer.name}${tell ? '' : ' (pedido dele)'}`);
    const keep = { name: peer.name, sharing: peer.sharing, hasAudio: peer.hasAudio, hasCam: peer.hasCam, sourceName: peer.sourceName,
      photo: peer.photo, canRebuild: peer.canRebuild, health: peer.health, mobile: peer.mobile };
    removePeer(id, true);
    createPeer(id, keep.name, next);
    Object.assign(S.peers.get(id), keep); // o estado dele chega de novo, mas a tela não pisca até lá
    render();
    return true;
  }

  function removePeer(id, quiet) {
    const peer = S.peers.get(id);
    if (!peer) return;
    clearTimeout(peer.downTimer);
    clearTimeout(peer.desyncTimer);
    clearTimeout(peer.unstickTimer);
    clearTimeout(peer.dcTimer);
    if (peer.sfuIn) { window.Sfu.unpull(peer.sfuIn.key, peer.sfuIn.pull).catch(() => {}); peer.sfuIn = null; }
    try { peer.pc.close(); } catch {}
    S.peers.delete(id);
    if (!quiet) {
      S.order = S.order.filter((x) => x !== id);
      if (S.focusId === id) S.focusId = null;
      if (ready) setTimeout(checkReadyDone, 0);
      render();
    }
  }

  // qual trilha é a tela e qual é a câmera (o app manda os ids no "state")
  function resolveTracks(peer) {
    let screen = null, cam = null;
    if (peer.remoteScreenId || peer.remoteCamId) {
      screen = peer.videoTracks.get(peer.remoteScreenId) || null;
      cam = peer.videoTracks.get(peer.remoteCamId) || null;
    } else if (peer.videoTracks.size) screen = [...peer.videoTracks.values()][0];
    if (peer.sfuIn && peer.sfuIn.video) screen = peer.sfuIn.video; // vindo pelo servidor de vídeo
    peer.main = { video: screen, audio: (peer.sfuIn && peer.sfuIn.audio) || peer.p2pAudio || null };
    peer.cam = cam;
    if (peer.id === S.focusId) showFocus();
  }

  // ---------------------------------------------------------------- canal de dados
  const stRx = new Map();
  function dcSend(peer, obj) {
    if (!peer.dc || peer.dc.readyState !== 'open') throw new Error('canal de dados fechado');
    peer.dc.send(JSON.stringify(obj));
  }
  function onDataMessage(peer, data) {
    if (data instanceof ArrayBuffer) { const rx = stRx.get(peer.id); if (rx) { if (!rx.t0) rx.t0 = performance.now(); rx.bytes += data.byteLength; } return; }
    let m;
    try { m = JSON.parse(data); } catch { return; }
    switch (m.t) {
      case 'ping': try { dcSend(peer, { t: 'pong', ts: m.ts }); } catch {} break;
      // o app mede o upload dele até mim (2 s, uma vez a cada 30 min): respondo quanto chegou
      case 'st-go': stRx.set(peer.id, { bytes: 0, t0: 0 }); break;
      case 'st-end': {
        const rx = stRx.get(peer.id);
        stRx.delete(peer.id);
        try { dcSend(peer, { t: 'st-res', bytes: rx ? rx.bytes : 0, ms: rx && rx.t0 ? performance.now() - rx.t0 : 0 }); } catch {}
        break;
      }
      // (o 'st-rev', medir o MEU envio, fica sem resposta: gastaria o plano de dados do celular)
      case 'diag-req': sendMyDiag(peer, false).catch((e) => console.warn('enviar diagnóstico', e)); break;
      default: break;
    }
  }

  // ---------------------------------------------------------------- o que eu quero receber
  function sendWant(peer) {
    const q = QUAL[S.quality];
    sendRelay(peer.id, { kind: 'want', level: peer.iWant, maxH: peer.iWantH, ...(q.kbps && peer.iWant !== 'off' ? { kbps: q.kbps, fps: q.fps } : {}) });
  }
  function render() {
    if (!S.inRoom) return;
    for (const p of S.peers.values()) if (p.sharing && !S.order.includes(p.id)) S.order.push(p.id);
    S.order = S.order.filter((id) => S.peers.has(id));
    const live = S.order.filter((id) => S.peers.get(id).sharing);
    const cur = S.peers.get(S.focusId);
    if (!cur || !cur.sharing) S.focusId = live[0] || null;
    // só a tela que está aparecendo vem (as outras ficam "off": não gastam dados)
    const q = QUAL[S.quality];
    for (const peer of S.peers.values()) {
      const level = peer.sharing && peer.id === S.focusId && !S.away ? 'full' : 'off';
      if (peer.iWant !== level || peer.iWantH !== q.maxH || peer.iWantQ !== S.quality) {
        peer.iWant = level;
        peer.iWantH = q.maxH;
        peer.iWantQ = S.quality;
        sendWant(peer);
        if (peer.sfuPub || peer.sfuIn) sfuPullSync(peer);
      }
    }
    showFocus();
    paintFriends();
    paintStatus();
    const n = S.peers.size + 1;
    $('#contagem-pessoas').textContent = `${n} ${n === 1 ? 'pessoa' : 'pessoas'}`;
    for (const b of $('#emotes').children) b.disabled = !S.focusId;
    keepAwake(!!S.focusId && !S.away);
  }

  // ---------------------------------------------------------------- tela grande
  function showFocus() {
    const peer = S.peers.get(S.focusId);
    const v = $('#video'), c = $('#cam');
    const want = peer ? [peer.main.video, peer.main.audio].filter(Boolean) : [];
    const cur = v.srcObject ? v.srcObject.getTracks() : [];
    if (want.length !== cur.length || want.some((t) => !cur.includes(t))) {
      v.srcObject = want.length ? new MediaStream(want) : null;
      if (want.length) playMain();
    }
    const camT = peer && peer.hasCam ? peer.cam : null;
    const camCur = c.srcObject ? c.srcObject.getVideoTracks()[0] : null;
    if (camT !== camCur) {
      c.srcObject = camT ? new MediaStream([camT]) : null;
      if (camT) c.play().catch(() => {});
    }
    c.hidden = !camT;
    $('#vazio').hidden = !!peer;
    $('#tela').hidden = !peer;
    if (peer) {
      $('#quem-nome').textContent = peer.name;
      $('#quem-fonte').textContent = peer.sourceName ? `· ${peer.sourceName}` : '';
    }
    paintSound();
  }
  function playMain() {
    const v = $('#video');
    v.muted = !S.soundOn || S.soundBlocked;
    const p = v.play();
    if (p) p.catch((e) => {
      if (e && e.name === 'NotAllowedError' && !v.muted) {
        // o navegador não deixou tocar com som sem um toque na tela: toca mudo e mostra o botão
        S.soundBlocked = true;
        v.muted = true;
        v.play().catch(() => {});
        paintSound();
      }
    });
  }
  function paintSound() {
    const peer = S.peers.get(S.focusId);
    const audible = !!(peer && peer.hasAudio && peer.main.audio);
    const on = S.soundOn && !S.soundBlocked;
    $('#ativar-som').hidden = !(audible && S.soundBlocked && S.soundOn);
    const b = $('#btn-som');
    b.querySelector('use').setAttribute('href', on && audible ? '#i-som' : '#i-mudo');
    b.setAttribute('aria-label', on ? 'Desligar o som' : 'Ligar o som');
    b.disabled = !audible;
    b.style.opacity = audible ? '' : '.45';
  }
  function setSound(on) {
    S.soundOn = on;
    S.soundBlocked = false;
    store.set('som', on ? '1' : '0');
    const v = $('#video');
    v.muted = !on;
    if (on) v.play().catch(() => {});
    paintSound();
  }

  // texto por cima da imagem enquanto ela não chega
  function paintStatus() {
    const peer = S.peers.get(S.focusId);
    const st = $('#tela-status');
    if (!S.inRoom) return;
    if (!peer) {
      $('#vazio-titulo').textContent = S.peers.size ? 'Ninguém está transmitindo agora' : `A sala ${S.code} está vazia`;
      $('#vazio-texto').textContent = S.peers.size ? 'Quando alguém começar, a tela aparece aqui sozinha.'
        : 'Ninguém entrou ainda. Confira o código ou espere os amigos entrarem.';
      st.textContent = '';
      return;
    }
    const v = $('#video');
    const hasPicture = v.videoWidth > 0 && peer.main.video && !peer.main.video.muted && (peer.q ? peer.q.fps > 0 || peer.q.h > 0 : true);
    if (hasPicture) { st.textContent = ''; return; }
    const direct = peer.pc.connectionState === 'connected';
    const waitedMs = Date.now() - Math.max(peer.createdAt, peer.sharingSince || 0);
    if (!direct && !peer.sfuIn && waitedMs > 20000) {
      st.textContent = S.sfuServer
        ? `Não deu para conectar direto com ${peer.name}. Peça para ${plainName(peer.name)} ligar "Servidor de vídeo quando precisar (beta)" na barra lateral do app.`
        : `Não deu para conectar direto com ${peer.name}. Tente pelo Wi-Fi ou pelos dados móveis (o outro).`;
    } else st.textContent = direct || peer.sfuIn ? `Esperando a imagem de ${peer.name}…` : `Conectando com ${peer.name}…`;
  }

  // ---------------------------------------------------------------- quem está na sala
  function avatar(name, photo) {
    const el = document.createElement('i');
    el.className = 'av';
    el.style.setProperty('--h', nameHue(name));
    if (photo) { el.classList.add('foto'); el.style.backgroundImage = `url("${photo}")`; }
    el.textContent = (plainName(name).trim()[0] || '?').toUpperCase();
    return el;
  }
  function paintFriends() {
    const nav = $('#amigos');
    const people = [...S.peers.values()].sort((a, b) => (b.sharing - a.sharing) || (S.order.indexOf(a.id) - S.order.indexOf(b.id)) || a.name.localeCompare(b.name));
    nav.textContent = '';
    for (const p of people) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = `amigo${p.sharing ? ' vivo' : ''}${p.id === S.focusId ? ' foco' : ''}`;
      b.disabled = !p.sharing;
      b.dataset.id = p.id;
      const t = document.createElement('span');
      const nm = document.createElement('b');
      nm.textContent = p.name;
      const sm = document.createElement('small');
      const conn = p.pc.connectionState;
      sm.textContent = p.sharing ? (p.id === S.focusId ? 'ao vivo · vendo' : 'ao vivo · tocar para ver')
        : p.mobile ? 'no celular' : conn === 'connected' ? 'na sala' : 'conectando…';
      t.append(nm, sm);
      b.append(avatar(p.name, p.photo), t);
      b.onclick = () => { if (p.sharing && S.focusId !== p.id) { S.focusId = p.id; render(); showControls(); } };
      nav.appendChild(b);
    }
  }

  // ---------------------------------------------------------------- saúde da imagem (a cada 2 s)
  async function healthLoop() {
    if (!S.inRoom) return;
    // dados que chegaram ao celular (todas as conexões, inclusive a do servidor de vídeo)
    const pcs = [...S.peers.values()].map((p) => p.pc);
    if (window.Sfu.subPc()) pcs.push(window.Sfu.subPc());
    for (const pc of pcs) {
      try {
        let tr = 0, rtp = 0, hasTr = false;
        (await pc.getStats()).forEach((r) => {
          if (r.type === 'transport') { hasTr = true; tr += r.bytesReceived || 0; } else if (r.type === 'inbound-rtp') rtp += r.bytesReceived || 0;
        });
        const b = hasTr ? tr : rtp;
        const prev = S.rx.get(pc) || 0;
        if (b > prev) S.rxTotal += b - prev;
        S.rx.set(pc, b);
      } catch {}
    }
    for (const peer of S.peers.values()) {
      if (!peer.sharing || peer.iWant === 'off') { peer.qprev = null; peer.frozen = null; continue; }
      let v = null, vRep = null, rtt = null;
      const mainId = peer.main.video ? peer.main.video.id : null;
      try {
        const reports = [await peer.pc.getStats()];
        if (peer.sfuIn && peer.sfuIn.videoRecv) reports.push(await peer.sfuIn.videoRecv.getStats());
        for (const rep of reports) rep.forEach((r) => {
          if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded' && rep === reports[reports.length - 1]) rtt = r.currentRoundTripTime;
          if (r.type !== 'inbound-rtp' || r.kind !== 'video') return;
          if (mainId && r.trackIdentifier) { if (r.trackIdentifier === mainId) { v = r; vRep = rep; } return; }
          if (!v || (r.bytesReceived || 0) > (v.bytesReceived || 0)) { v = r; vRep = rep; }
        });
        if (rtt == null) (reports[0]).forEach((r) => { if (r.type === 'candidate-pair' && r.nominated && r.state === 'succeeded') rtt = r.currentRoundTripTime; });
      } catch { continue; }
      if (!v) continue;
      const vc = v.codecId && vRep ? vRep.get(v.codecId) : null;
      const prev = peer.qprev;
      const q = peer.qprev = { t: performance.now(), lost: v.packetsLost || 0, recv: v.packetsReceived || 0, fz: v.freezeCount || 0, fDec: v.framesDecoded || 0, bytes: v.bytesReceived || 0 };
      if (!prev) continue;
      const dt = (q.t - prev.t) / 1000 || 2;
      const lostD = Math.max(0, q.lost - prev.lost), recvD = Math.max(0, q.recv - prev.recv);
      const loss = lostD + recvD ? lostD / (lostD + recvD) : 0;
      const freezes = Math.max(0, q.fz - prev.fz);
      const decD = q.fDec - prev.fDec;
      const fps = Number.isFinite(v.framesPerSecond) ? v.framesPerSecond : Math.max(0, decD / dt);
      const kbpsIn = ((q.bytes - prev.bytes) * 8) / dt / 1000;
      const h = peer.health || {};
      // "Nativa direta" vindo direto para mim: aviso quanto recebi (o controle de bitrate do app dele usa isso)
      if (h.direct && !peer.sfuIn && dt > 1 && dt < 4) { try { dcSend(peer, { t: 'rx', kb: Math.round(kbpsIn) }); } catch {} }
      if (peer.sfuIn) sfuRxFeedback(peer, loss > 0.03 || (freezes >= 1 && lostD > 0));
      freezeWatch(peer, decD < 0 ? -1 : decD);
      const lowFps = Math.min(24, (h.target || 30) * 0.75);
      let level = 'good';
      if (loss > 0.05 || fps < 8 || freezes >= 2) level = 'bad';
      else if (loss > 0.01 || freezes >= 1 || fps < lowFps || (rtt && rtt > 0.15)) level = 'warn';
      peer.q = {
        w: v.frameWidth || 0, h: v.frameHeight || 0, fps: Math.round(fps), mbps: kbpsIn / 1000, loss, level,
        ms: rtt != null ? Math.round(rtt * 1000) : null, codec: vc && vc.mimeType ? vc.mimeType.split('/')[1] : '',
      };
    }
    paintQuality();
    paintStatus();
  }
  setInterval(() => { healthLoop().catch((e) => console.warn('saúde', e)); }, 2000);

  function paintQuality() {
    const peer = S.peers.get(S.focusId);
    const q = peer && peer.q;
    const badge = $('#btn-stats');
    $('#q-texto').textContent = q && q.h ? `${q.h}p · ${q.fps} fps` : '—';
    badge.dataset.n = q ? q.level : '';
    const codec = q && q.codec ? ({ H264: 'H.264', H265: 'H.265' }[q.codec.toUpperCase()] || q.codec.toUpperCase()) : '?';
    $('#stats').textContent = q
      ? [`Imagem   ${q.w}x${q.h} · ${q.fps} fps`,
        `Chegando ${q.mbps.toFixed(1).replace('.', ',')} Mb/s · ${codec}`,
        `Ping     ${q.ms != null ? `${q.ms} ms` : '?'} · ${peer.sfuIn ? 'pelo servidor' : 'direto'}`,
        `Perdas   ${(q.loss * 100).toFixed(1).replace('.', ',')} %`,
        `Pedido   ${QUAL[S.quality].label.toLowerCase()}`,
        `Dados    ${fmtMB(S.rxTotal)} nesta visita`].join('\n')
      : `Esperando a imagem…\nDados    ${fmtMB(S.rxTotal)} nesta visita`;
  }

  // tela parada (nada novo decodificado) com o amigo transmitindo: em degraus, como no app
  function freezeWatch(peer, decodedD) {
    const h = peer.health || {};
    const idle = (h.out != null && h.out < 2) || (h.cap != null && h.cap < 5); // a tela dele está parada de verdade
    if (decodedD !== 0 || idle || S.away) { peer.frozen = null; return; }
    const now = Date.now();
    const f = peer.frozen || (peer.frozen = { since: now, step: 0 });
    const t = now - f.since;
    if (f.step < 1 && t >= 3000) { f.step = 1; console.warn(`tela de ${peer.name} parada: pedindo um quadro completo`); sendRelay(peer.id, { kind: 'need-key' }); }
    else if (f.step < 2 && t >= 9000) {
      f.step = 2;
      console.warn(`tela de ${peer.name} parada há 9 s: refazendo o caminho do vídeo`);
      sendRelay(peer.id, { kind: 'need-key' });
      if (peer.sfuIn) sfuFallback(peer); else { try { peer.pc.restartIce(); } catch {} }
    } else if (f.step < 3 && t >= 20000) {
      f.step = 3;
      if (peer.canRebuild && rebuildPeer(peer.id, true)) toast(`A tela de ${peer.name} travou: refazendo a conexão…`);
    } else if (f.step >= 3 && t >= 60000) peer.frozen = null;
  }

  // ---------------------------------------------------------------- servidor de vídeo (quem transmite usa às vezes)
  const directOk = (peer) => peer.pc.connectionState === 'connected';
  function sfuPaused(onlyPath = false) {
    if (Date.now() >= S.sfuPauseUntil) return false;
    return !(onlyPath && S.sfuPauseSoft);
  }
  function sfuPullWant(peer, now = Date.now()) {
    const pub = peer.sharing ? peer.sfuPub : null;
    if (!pub || (peer.iWant || 'full') === 'off') return false;
    const key = `${pub.s}/${pub.v}`;
    const f = peer.sfuFail && peer.sfuFail.key === key ? peer.sfuFail : null;
    const blocked = !!f && ((f.n >= 3 && directOk(peer)) || now - f.at < 10000 * Math.min(f.n, 3));
    return !blocked && !sfuPaused(!directOk(peer));
  }
  function sfuPullSync(peer) {
    peer.sfuChain = (peer.sfuChain || Promise.resolve()).then(() => sfuPullInner(peer)).catch((e) => console.warn('servidor de vídeo (receber)', e));
  }
  async function sfuPullInner(peer) {
    if (S.peers.get(peer.id) !== peer) return;
    const pub = peer.sharing ? peer.sfuPub : null;
    const key = pub ? `${pub.s}/${pub.v}` : null;
    const want = sfuPullWant(peer);
    let rid = peer.iWantH && peer.iWantH <= 540 ? 'h' : 'f';
    if (rid === 'f' && Date.now() < (peer.sfuCapUntil || 0)) rid = 'h';
    if (peer.sfuIn && (!want || peer.sfuIn.key !== key)) {
      const old = peer.sfuIn;
      peer.sfuIn = null;
      resolveTracks(peer);
      sendRelay(peer.id, { kind: 'sfu-pull', on: false });
      await window.Sfu.unpull(old.key, old.pull);
    }
    if (!want) return;
    if (peer.sfuIn) { await window.Sfu.setRid(key, rid).catch((e) => console.warn('servidor de vídeo: qualidade', e.message)); return; }
    try {
      const res = await window.Sfu.pull(key, pub, rid);
      if (S.peers.get(peer.id) !== peer || !peer.sfuPub || `${peer.sfuPub.s}/${peer.sfuPub.v}` !== key) { await window.Sfu.unpull(key, res); return; }
      peer.sfuIn = { key, pull: res, video: res.video, audio: res.audio, videoRecv: res.videoRecv, audioRecv: res.audioRecv, one: pub.n === 1 };
      resolveTracks(peer);
      sendRelay(peer.id, { kind: 'sfu-pull', on: true });
      console.log(`servidor de vídeo: recebendo ${peer.name} pelo servidor`);
    } catch (e) {
      if (e.sfuLost) return;
      const n = peer.sfuFail && peer.sfuFail.key === key ? peer.sfuFail.n + 1 : 1;
      peer.sfuFail = { key, n, at: Date.now() };
      S.sfuLastErr = `receber ${peer.name}: ${e.message}`;
      console.warn(`servidor de vídeo: não deu para receber ${peer.name} (tentativa ${n}): ${e.message}`);
      if (n < 3) setTimeout(() => sfuPullSync(peer), 10000 * n + 500);
      else if (!directOk(peer)) setTimeout(() => sfuPullSync(peer), 30500);
    }
  }
  function sfuRxFeedback(peer, bad) {
    if (bad) sendRelay(peer.id, { kind: 'sfu-rx', bad: true });
    if (peer.sfuIn.one) return;
    peer.sfuBadN = bad ? (peer.sfuBadN || 0) + 1 : 0;
    if (peer.sfuBadN < 2 || Date.now() < (peer.sfuCapUntil || 0)) return;
    peer.sfuBadN = 0;
    const again = peer.sfuCapEnd && Date.now() - peer.sfuCapEnd < 60000;
    peer.sfuCapMs = again ? Math.min(240000, (peer.sfuCapMs || 30000) * 2) : 30000;
    peer.sfuCapUntil = Date.now() + peer.sfuCapMs;
    peer.sfuCapEnd = peer.sfuCapUntil;
    sfuPullSync(peer);
    setTimeout(() => sfuPullSync(peer), peer.sfuCapMs + 200);
  }
  window.Sfu.onLost = (why) => sfuRecover(why, true);
  function sfuRecover(why, count) {
    const now = Date.now();
    S.sfuLastErr = `conexão perdida: ${why}`;
    let pause = false;
    if (count) {
      S.sfuLosses = S.sfuLosses.filter((t) => now - t < 180000);
      S.sfuLosses.push(now);
      if (S.sfuLosses.length >= 3) { pause = true; S.sfuLosses = []; S.sfuPauseUntil = now + 300000; S.sfuPauseSoft = true; }
    }
    for (const peer of S.peers.values()) {
      peer.sfuFail = null;
      peer.sfuStall = null;
      if (peer.sfuIn) { peer.sfuIn = null; resolveTracks(peer); sendRelay(peer.id, { kind: 'sfu-pull', on: false }); }
    }
    setTimeout(() => { if (S.inRoom) for (const peer of S.peers.values()) sfuPullSync(peer); }, pause ? 300500 : 1500);
    if (pause) setTimeout(() => { if (S.inRoom) for (const peer of S.peers.values()) if (!directOk(peer)) sfuPullSync(peer); }, 20000);
  }
  async function sfuStallWatch() {
    const now = Date.now();
    for (const peer of S.peers.values()) {
      const sin = peer.sfuIn;
      if (!sin || !sin.videoRecv || !peer.sharing) { peer.sfuStall = null; continue; }
      let bytes = 0;
      try { (await sin.videoRecv.getStats()).forEach((r) => { if (r.type === 'inbound-rtp' && r.kind === 'video') bytes = r.bytesReceived || 0; }); } catch { continue; }
      if (peer.sfuIn !== sin) continue;
      const s = peer.sfuStall;
      if (!s || s.key !== sin.key || s.bytes !== bytes) { peer.sfuStall = { key: sin.key, bytes, at: now }; continue; }
      const h = peer.health || {};
      if (now - s.at < 6000 || (h.cap != null && h.cap < 5) || S.away) continue;
      console.warn(`servidor de vídeo: nada chega de ${peer.name} há ${Math.round((now - s.at) / 1000)} s; recebendo direto`);
      sfuFallback(peer);
    }
  }
  setInterval(() => { sfuStallWatch().catch(() => {}); }, 2000);
  function sfuFallback(peer) {
    const sin = peer.sfuIn;
    if (!sin) return;
    const prevN = peer.sfuFail && peer.sfuFail.key === sin.key ? peer.sfuFail.n : 0;
    peer.sfuFail = { key: sin.key, n: prevN + 1, at: Date.now() };
    peer.sfuStall = null;
    peer.sfuIn = null;
    resolveTracks(peer);
    sendRelay(peer.id, { kind: 'sfu-pull', on: false });
    window.Sfu.unpull(sin.key, sin.pull).catch(() => {});
    if (prevN + 1 < 3) setTimeout(() => sfuPullSync(peer), 10000 * (prevN + 1) + 500);
    else if (!directOk(peer)) setTimeout(() => sfuPullSync(peer), 30500);
  }

  // ---------------------------------------------------------------- chat e reações
  function addChat(name, text, kind = '') {
    const log = $('#chat-log');
    const div = document.createElement('div');
    div.className = `msg ${kind}`;
    if (kind !== 'sis') {
      const b = document.createElement('b');
      b.style.color = `hsl(${nameHue(name)}, 70%, 68%)`;
      b.textContent = name;
      div.appendChild(b);
    }
    div.appendChild(document.createTextNode(text));
    if (kind !== 'sis') {
      const t = document.createElement('time');
      t.textContent = new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
      div.appendChild(t);
    }
    const atEnd = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
    log.appendChild(div);
    while (log.children.length > 200) log.firstChild.remove();
    if (atEnd || kind === 'eu') log.scrollTop = log.scrollHeight;
  }
  function sendChat() {
    const input = $('#chat-texto');
    const text = input.value.trim().slice(0, 300);
    if (!text) return;
    input.value = '';
    sendRelay(null, { kind: 'chat', text });
    addChat(S.myName, text, 'eu');
  }
  const EMOTES = ['😂', '🔥', '👏', '😮', '❤️', '💀', 'GG'];
  function showReaction(emoji, from) {
    const box = $('#reacoes');
    const e = document.createElement('div');
    e.className = 'reacao';
    e.style.left = `${10 + Math.random() * 72}%`;
    e.textContent = emoji;
    const s = document.createElement('small');
    s.textContent = from;
    e.appendChild(s);
    box.appendChild(e);
    setTimeout(() => e.remove(), 2300);
  }
  function sendReaction(emoji) {
    if (!S.focusId) return;
    sendRelay(null, { kind: 'react', target: String(S.focusId), emoji });
    showReaction(emoji, 'você');
  }

  // ---------------------------------------------------------------- "todo mundo pronto?"
  let ready = null; // { id, fromName, ready: Set, timer }
  function onReadyCheck(peer, data) {
    if (ready) clearTimeout(ready.timer);
    ready = { id: String(data.id), fromName: peer.name, target: data.target ? String(data.target) : null, ready: new Set() };
    ready.timer = setTimeout(() => endReady('ninguém respondeu a tempo'), 60000);
    try { if (navigator.vibrate) navigator.vibrate(120); } catch {}
    paintReady();
  }
  function onReady(who, id) {
    if (!ready || ready.id !== id) return;
    ready.ready.add(String(who));
    paintReady();
    checkReadyDone();
  }
  function checkReadyDone() {
    if (!ready) return;
    const ids = [String(S.myId), ...S.peers.keys()];
    if (ids.every((m) => ready.ready.has(m))) countdown();
  }
  function markReady() {
    if (!ready) return;
    sendRelay(null, { kind: 'ready', id: ready.id });
    onReady(S.myId, ready.id);
  }
  function endReady(reason) {
    if (!ready) return;
    clearTimeout(ready.timer);
    ready = null;
    $('#pronto').hidden = true;
    if (reason) toast(`"Todo mundo pronto?" cancelado: ${reason}.`);
  }
  function paintReady() {
    if (!ready) { $('#pronto').hidden = true; return; }
    $('#pronto').hidden = false;
    const target = ready.target ? (S.peers.get(ready.target) || {}).name : null;
    $('#pronto-texto').textContent = `${ready.fromName} perguntou: todo mundo pronto?${target ? ` (no "já", o vídeo de ${target} começa)` : ''}`;
    const names = [[String(S.myId), 'você'], ...[...S.peers.values()].map((p) => [p.id, p.name])];
    $('#pronto-lista').textContent = names.map(([id, n]) => `${ready.ready.has(id) ? '✅' : '⏳'} ${n}`).join('   ');
    $('#btn-pronto').hidden = ready.ready.has(String(S.myId));
  }
  function countdown() {
    clearTimeout(ready.timer);
    ready = null;
    $('#pronto').hidden = true;
    const el = $('#contagem');
    let n = 3;
    const step = () => {
      el.hidden = false;
      el.classList.remove('pop');
      void el.offsetWidth;
      el.classList.add('pop');
      el.textContent = n > 0 ? String(n) : 'Já!';
      if (n-- > 0) setTimeout(step, 1000); else setTimeout(() => { el.hidden = true; }, 900);
    };
    step();
  }

  // ---------------------------------------------------------------- diagnóstico (pedido pelo app de um amigo)
  async function buildDiag() {
    const lines = [
      `Tela Amigos no celular (${VERSION}) — diagnóstico ${new Date().toLocaleString('pt-BR')}`,
      `nome: ${S.myName} · sala: ${S.code} · navegador: ${navigator.userAgent}`,
      `tela: ${screen.width}x${screen.height} @${window.devicePixelRatio} · ${matchMedia('(orientation: landscape)').matches ? 'deitado' : 'em pé'} · visível: ${!document.hidden}`,
      `decodifica: H.265=${window.Sdp.hasH265()} AV1 pela placa=${window.Sdp.hasAV1Hw()} · pedido: ${S.quality} · som: ${S.soundOn ? 'ligado' : 'desligado'}${S.soundBlocked ? ' (bloqueado pelo navegador)' : ''}`,
      `dados recebidos nesta visita: ${fmtMB(S.rxTotal)} · na sala há ${Math.round((Date.now() - S.enteredAt) / 60000)} min`,
      `servidor de vídeo: sala=${S.sfuServer ? 'tem' : 'não tem'} · ${window.Sfu.state()}${S.sfuLastErr ? ` · último erro: ${S.sfuLastErr}` : ''}`,
    ];
    for (const p of S.peers.values()) {
      const q = p.q;
      lines.push(`amigo ${p.name}: conexão=${p.pc.connectionState} transmitindo=${p.sharing} pedi=${p.iWant || '-'}${p.iWantH ? `/${p.iWantH}p` : ''} ` +
        `caminho=${p.sfuIn ? 'servidor' : 'direto'} imagem=${q ? `${q.w}x${q.h} ${q.fps}fps ${q.mbps.toFixed(1)}Mb/s ping=${q.ms != null ? q.ms : '?'}ms perdas=${(q.loss * 100).toFixed(1)}% ${q.codec}` : '-'}`);
    }
    try { lines.push(...(await window.Sfu.stats())); } catch {}
    lines.push('', '--- registro ---', ...logLines.slice(-250));
    return lines.join('\n');
  }
  async function sendMyDiag(peer, viaRelay) {
    toast(`${peer.name} pediu o seu diagnóstico (para achar problemas). Enviando…`);
    const text = await buildDiag();
    const CH = viaRelay ? 15000 : 60000, n = Math.max(1, Math.ceil(text.length / CH));
    for (let i = 0; i < n; i++) {
      const part = { i, n, data: text.slice(i * CH, (i + 1) * CH) };
      if (viaRelay) { sendRelay(peer.id, { kind: 'diag-part', ...part }); await sleep(60); continue; }
      dcSend(peer, { t: 'diag-part', ...part });
      while (peer.dc.bufferedAmount > (1 << 20)) await sleep(50);
    }
  }

  // ---------------------------------------------------------------- celular: tela ligada, segundo plano, tela cheia
  let wakeLock = null, wakeBusy = false;
  async function keepAwake(on) {
    if (wakeBusy) return;
    wakeBusy = true;
    try {
      if (on && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => { wakeLock = null; });
      } else if (!on && wakeLock) { const w = wakeLock; wakeLock = null; await w.release(); }
    } catch {} finally { wakeBusy = false; }
  }
  // voltou para a página, ou a internet voltou: reconecta já se a sala caiu (ou parou de falar) nesse meio-tempo
  function comeBack() {
    if (!S.inRoom || S.leaving) return;
    if (S.checkLink) S.checkLink();
    if (!S.ws || S.ws.readyState > 1) { clearTimeout(reconnectTimer); reconnectTry = 0; openSocket(true); }
  }
  window.addEventListener('online', comeBack);
  // na janela flutuante do celular (picture-in-picture) a pessoa continua vendo, mesmo com a página escondida
  const inPip = () => { const v = $('#video'); return document.pictureInPictureElement === v || v.webkitPresentationMode === 'picture-in-picture'; };
  // iPhone: ao sair da tela cheia o iOS pausa o vídeo, e a imagem ficava parada
  $('#video').addEventListener('webkitendfullscreen', () => setTimeout(() => { if (S.inRoom && $('#video').srcObject) playMain(); }, 300));
  // app em segundo plano por mais de 20 s: para de receber (não gasta dados à toa); voltou: pede a imagem de novo
  let awayTimer = null;
  document.addEventListener('visibilitychange', () => {
    if (!S.inRoom) return;
    if (document.hidden) {
      clearTimeout(awayTimer);
      const leave = () => { if (inPip()) { awayTimer = setTimeout(leave, 20000); return; } S.away = true; render(); };
      awayTimer = setTimeout(leave, 20000);
      return;
    }
    clearTimeout(awayTimer);
    const was = S.away;
    S.away = false;
    comeBack();
    render();
    if (was && S.focusId) setTimeout(() => { if (S.focusId) sendRelay(S.focusId, { kind: 'need-key' }); }, 600);
    if ($('#video').srcObject) playMain();
  });
  window.addEventListener('pagehide', (e) => {
    if (!e.persisted && S.inRoom && S.ws && S.ws.readyState === 1) { try { S.ws.send('{"type":"leave"}'); } catch {} }
  });

  async function toggleFull() {
    const tela = $('#tela'), v = $('#video');
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
    if (fsEl) { try { await (document.exitFullscreen || document.webkitExitFullscreen).call(document); } catch {} return; }
    if (tela.requestFullscreen) {
      try {
        await tela.requestFullscreen({ navigationUI: 'hide' });
        try { await screen.orientation.lock('landscape'); } catch {}
        return;
      } catch {}
    }
    if (tela.webkitRequestFullscreen) { tela.webkitRequestFullscreen(); return; }
    if (v.webkitEnterFullscreen) { try { v.webkitEnterFullscreen(); } catch {} } // iPhone: o player do próprio iOS
  }
  document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) { try { screen.orientation.unlock(); } catch {} } });

  let ctlTimer = null;
  function showControls() {
    $('#tela').classList.add('mostrar');
    clearTimeout(ctlTimer);
    ctlTimer = setTimeout(() => { if ($('#stats').hidden) $('#tela').classList.remove('mostrar'); }, 3500);
  }
  function toggleControls() {
    if ($('#tela').classList.contains('mostrar')) { $('#tela').classList.remove('mostrar'); $('#stats').hidden = true; clearTimeout(ctlTimer); }
    else showControls();
  }

  async function shareLink() {
    const url = `${SITE}#${S.code}`;
    try {
      if (navigator.share) { await navigator.share({ title: 'Tela Amigos', text: `Entra na sala ${S.code} para assistir junto`, url }); return; }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    try { await navigator.clipboard.writeText(url); toast('Link da sala copiado.'); } catch { toast(`Link da sala: ${url}`); }
  }

  // ---------------------------------------------------------------- liga os botões
  function init() {
    initEntrada();
    $('#btn-sair').onclick = () => leaveRoom();
    $('#btn-codigo').onclick = () => shareLink();
    $('#tela').addEventListener('click', (e) => { if (!e.target.closest('button') && !e.target.closest('.stats')) toggleControls(); });
    $('#btn-som').onclick = () => { setSound(!(S.soundOn && !S.soundBlocked)); showControls(); };
    $('#ativar-som').onclick = () => { setSound(true); showControls(); };
    $('#btn-cheia').onclick = () => { toggleFull(); };
    $('#btn-qualidade').onclick = () => {
      S.quality = S.quality === 'leve' ? 'max' : 'leve';
      store.set('qualidade', S.quality);
      paintQualityButton();
      toast(QUAL[S.quality].desc);
      render();
      showControls();
    };
    $('#btn-stats').onclick = () => { $('#stats').hidden = !$('#stats').hidden; paintQuality(); showControls(); };
    $('#form-chat').addEventListener('submit', (e) => { e.preventDefault(); sendChat(); });
    $('#btn-pronto').onclick = () => markReady();
    for (const em of EMOTES) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = em;
      b.disabled = true;
      b.setAttribute('aria-label', `Reagir com ${em}`);
      b.onclick = () => sendReaction(em);
      $('#emotes').appendChild(b);
    }
    const v = $('#video');
    for (const ev of ['loadedmetadata', 'resize', 'playing']) v.addEventListener(ev, () => paintStatus());
    paintQualityButton();
  }
  function paintQualityButton() { $('#qualidade-nome').textContent = QUAL[S.quality].label; }

  // para o teste automático (scripts/web-test.js)
  window.__tv = { S, render, sendChat, leaveRoom, entrar, buildDiag };

  init();
})();
