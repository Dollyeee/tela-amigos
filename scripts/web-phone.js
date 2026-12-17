// "Celular" do teste da página Assistir no celular (scripts/web-test.js): um Electron sem o app, que abre a página
// como um navegador comum (sem preload, sem nada do app) numa janela escondida do tamanho de um celular e roda o
// roteiro do teste dentro dela. Som sempre mudo. As linhas "SMOKE ..." do console vão para a saída.
//   TELA_WEB_URL=<endereço> TELA_WEB_SCRIPT=<arquivo do roteiro> electron scripts/web-phone.js
// TELA_WEB_SHOTS=<pasta>: cada "SHOT nome" no console vira uma foto da página (nome.png) nessa pasta.
// (pelo ambiente: um endereço "http://..." na linha de comando faz o Electron fechar na hora, sem rodar nada)
const { app, BrowserWindow, session } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const url = process.env.TELA_WEB_URL;
const scriptFile = process.env.TELA_WEB_SCRIPT;
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'tela-web-phone-')));
app.commandLine.appendSwitch('autoplay-policy', 'user-gesture-required'); // como num celular: som só depois de um toque
// a janela é escondida, mas a página tem de se comportar como a do celular com a tela na frente (escondida, o Chromium
// rebaixava a página e a decodificação do H.265 pela placa falhava: pedidos de quadro completo sem parar)
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');

app.whenReady().then(async () => {
  // a página não pede câmera nem microfone; se pedir, é defeito: nega e avisa
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => {
    if (perm === 'media' || perm === 'display-capture') console.log(`SMOKE ERRO a página pediu permissão: ${perm}`);
    cb(perm === 'wake-lock' || perm === 'screen-wake-lock' || perm === 'fullscreen' || perm === 'clipboard-sanitized-write');
  });
  const win = new BrowserWindow({
    show: false, width: 390, height: 844, useContentSize: true,
    webPreferences: { contextIsolation: true, sandbox: true, backgroundThrottling: false, autoplayPolicy: 'user-gesture-required' },
  });
  win.removeMenu(); // a barra de menu tiraria altura da "tela do celular"
  win.webContents.setAudioMuted(true);
  win.webContents.setUserAgent('Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36');
  win.webContents.on('console-message', (...a) => {
    const e = a[0] && typeof a[0] === 'object' && 'message' in a[0] ? a[0] : { message: a[2], level: a[1] };
    const msg = String(e.message || '');
    if (msg.startsWith('SMOKE')) console.log(msg);
    else if (msg.startsWith('SHOT ') && process.env.TELA_WEB_SHOTS) {
      const name = msg.slice(5).replace(/[^\w-]/g, '');
      win.webContents.capturePage().then((img) => fs.writeFileSync(path.join(process.env.TELA_WEB_SHOTS, `${name}.png`), img.toPNG()))
        .catch((err) => console.log(`SMOKE foto ${name} falhou: ${err.message}`));
    }
    else if (process.env.TELA_WEB_VERBOSE) console.log(`  [página] ${msg}`);
  });
  win.webContents.on('render-process-gone', (e, d) => { console.log(`SMOKE ERRO a página caiu: ${d.reason}`); app.exit(1); });
  await win.loadURL(url);
  win.webContents.executeJavaScript(fs.readFileSync(scriptFile, 'utf8')).catch((e) => console.log(`SMOKE ERRO roteiro: ${e.message}`));
  // o roteiro fecha a janela no fim
  win.on('closed', () => app.quit());
});
