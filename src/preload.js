const { contextBridge, ipcRenderer } = require('electron');

// Canal direto com o AudioHelper (processo utilitário). O MessagePort não passa pelo
// contextBridge, então é entregue à página por window.postMessage.
ipcRenderer.on('helper:port', (e) => {
  window.postMessage({ __helperPort: true }, '*', e.ports);
});

contextBridge.exposeInMainWorld('native', {
  netInfo: () => ipcRenderer.invoke('net:info'),
  hostStart: (name) => ipcRenderer.invoke('host:start', name),
  discoverRooms: () => ipcRenderer.invoke('rooms:discover'),
  hostStop: () => ipcRenderer.invoke('host:stop'),
  hostStatus: () => ipcRenderer.invoke('host:status'),
  captureSources: (type) => ipcRenderer.invoke('capture:sources', type),
  captureSelect: (id) => ipcRenderer.invoke('capture:select', id),
  copy: (text) => ipcRenderer.invoke('clipboard:write', text),
  saveShot: (buffer, name) => ipcRenderer.invoke('shot:save', buffer, name),
  appVersion: () => ipcRenderer.invoke('app:version'),
  testing: () => ipcRenderer.invoke('app:testing'),
  reportErrors: () => ipcRenderer.invoke('report:errors'),           // erros e uso (relatos.js)
  pcInfo: () => ipcRenderer.invoke('report:pc'),
  keepReport: (cur) => ipcRenderer.send('report:keep', cur),
  leftReport: () => ipcRenderer.invoke('report:left'),
  sendReport: (server, report, opts) => ipcRenderer.invoke('report:send', server, report, opts),
  gpuStatus: () => ipcRenderer.invoke('gpu:status'),
  recovered: () => ipcRenderer.invoke('app:recovered'),
  installUpdate: () => ipcRenderer.invoke('update:install'),
  checkUpdate: () => ipcRenderer.invoke('update:check'),
  onUpdateStatus: (cb) => ipcRenderer.on('update:status', (_e, s) => cb(s)),

  saveDiagnostics: (text, opts) => ipcRenderer.invoke('diag:save', text, opts),
  buildDiagnostics: (text) => ipcRenderer.invoke('diag:build', text),
  autostart: (on) => ipcRenderer.invoke('app:autostart', on),
  startedHidden: () => ipcRenderer.invoke('app:started-hidden'),
  theme: (t) => ipcRenderer.send('theme:set', t),
  uiZoom: (z) => ipcRenderer.invoke('ui:zoom', z), // tamanho da interface (sem valor: só lê)
  focusWindow: () => ipcRenderer.invoke('window:focus'),
  windowSeen: () => ipcRenderer.invoke('window:seen'),               // false = minimizada ou escondida na bandeja
  onWindowSeen: (cb) => ipcRenderer.on('window:seen', (_e, seen) => cb(!!seen)),
  appPids: () => ipcRenderer.invoke('app:pids'),                     // os processos do app, para o "Uso do PC"
  trayStatus: (s) => ipcRenderer.send('tray:status', s),
  saveClip: (name, buffer, quiet) => ipcRenderer.invoke('clip:save', name, buffer, quiet), // quiet: jogando, não abre a pasta
  recOpen: (name) => ipcRenderer.invoke('rec:open', name),
  recWrite: (handle, data, position) => ipcRenderer.send('rec:write', handle, data, position),
  recClose: (handle, empty, quiet) => ipcRenderer.invoke('rec:close', handle, empty, quiet),
  onRecError: (cb) => ipcRenderer.on('rec:error', (_e, info) => cb(info)),
  pointer: (p) => ipcRenderer.send('pointer:show', p),
  pointerHide: (id) => ipcRenderer.send('pointer:hide', id),
  ink: (p) => ipcRenderer.send('ink:show', p),
  react: (p) => ipcRenderer.send('react:show', p),
  onHotkey: (cb) => ipcRenderer.on('hotkey', (_e, action) => cb(action)),
  getHotkeys: () => ipcRenderer.invoke('hotkeys:get'),
  unlockOverlays: () => ipcRenderer.send('overlay:unlock-all'),

  audioAvailable: () => ipcRenderer.invoke('audio:available'),
  videoTarget: (opts) => ipcRenderer.invoke('video:target', opts),
  pickRegion: (displayId) => ipcRenderer.invoke('region:pick', displayId),
  onHelperRestarted: (cb) => ipcRenderer.on('helper:restarted', () => cb()),
});
