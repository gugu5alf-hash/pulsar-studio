// Envoltorio de escritorio (Electron). Uso: npm i && npm run desktop
// Además de la app, arranca pulsar-host (plugins VST3/AU) si está compilado: ver native/ y el README.
const { app, BrowserWindow, Menu, ipcMain, MessageChannelMain, protocol, net, dialog } = require('electron');
const fs = require('fs');
const { pathToFileURL } = require('url');
const path = require('path');
const { NativeHost, findHostBinary } = require('./native-host.cjs');

let host = null;
let hostInfo = { available: false, error: 'pulsar-host no encontrado: compílalo (native/) o define PULSAR_HOST' };

async function startHost() {
  const bin = findHostBinary(path.join(__dirname, '..'));
  if (!bin) return;
  host = new NativeHost(bin);
  host.on('log', (l) => process.stderr.write('[pulsar-host] ' + l));
  try {
    await host.start();
    const hello = await host.request('hello');
    hostInfo = { available: true, bin, hello };
  } catch (e) {
    hostInfo = { available: false, bin, error: String(e && e.message || e) };
    host = null;
  }
}

ipcMain.handle('native:info', () => hostInfo);
ipcMain.handle('native:invoke', async (_e, cmd, args) => {
  if (!host) throw new Error(hostInfo.error || 'pulsar-host no disponible');
  return host.request(cmd, args, cmd === 'scan' ? 0 : 30000);
});

// motor nativo: mensajes sin respuesta (eventos con marca de tiempo) y muestras de audio
ipcMain.on('native:notify', (_e, cmd, args) => { try { if (host) host.notify(cmd, args || {}); } catch { /* host caído */ } });
ipcMain.on('native:sample', (_e, ab) => { try { if (host && ab) host.sample(ab); } catch { /* */ } });

// ---------------------------------------------------------------- bibliotecas de instrumentos
// pulsar-lib://builtin/... → biblioteca incluida; pulsar-lib://user/... → instrumentos importados por el usuario;
// pulsar-lib://pick/<n>/... → carpeta elegida en un diálogo para importar (SFZ/SF2).
protocol.registerSchemesAsPrivileged([{ scheme: 'pulsar-lib', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } }]);
const libDirs = () => ({
  builtin: process.env.PULSAR_LIB || (app.isPackaged ? path.join(process.resourcesPath, 'instruments') : path.join(__dirname, '..', 'instruments')),
  user: path.join(app.getPath('userData'), 'instruments'),
});
const picked = []; // carpetas que el usuario eligió para importar
function libResolve(u) {
  const url = new URL(u);
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '');
  let root;
  if (url.host === 'builtin') root = libDirs().builtin;
  else if (url.host === 'user') root = libDirs().user;
  else if (url.host === 'pick') { const i = parseInt(rel.split('/')[0], 10); root = picked[i]; return root ? safeJoin(root, rel.split('/').slice(1).join('/')) : null; }
  return root ? safeJoin(root, rel) : null;
}
function safeJoin(root, rel) { const p = path.resolve(root, rel); return p === root || p.startsWith(path.resolve(root) + path.sep) ? p : null; }
ipcMain.handle('lib:dirs', () => libDirs());
ipcMain.handle('lib:pick', async (_e, kind) => {
  const filters = kind === 'sf2' ? [{ name: 'SoundFont 2', extensions: ['sf2'] }] : kind === 'sfz' ? [{ name: 'SFZ', extensions: ['sfz'] }] : [];
  const r = await dialog.showOpenDialog({ properties: kind === 'folder' ? ['openDirectory'] : ['openFile'], filters });
  if (r.canceled || !r.filePaths[0]) return null;
  const file = r.filePaths[0]; const root = kind === 'folder' ? file : path.dirname(file);
  picked.push(root);
  return { url: `pulsar-lib://pick/${picked.length - 1}/`, file: kind === 'folder' ? '' : path.basename(file), name: path.basename(file).replace(/\.(sfz|sf2)$/i, '') };
});
ipcMain.handle('lib:write', async (_e, rel, data) => {
  const p = safeJoin(libDirs().user, rel); if (!p) throw new Error('ruta no válida');
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  await fs.promises.writeFile(p, typeof data === 'string' ? data : Buffer.from(data));
  return p;
});
ipcMain.handle('lib:remove', async (_e, id) => {
  const p = safeJoin(libDirs().user, String(id)); if (!p || p === libDirs().user) throw new Error('ruta no válida');
  await fs.promises.rm(p, { recursive: true, force: true }); return true;
});
// «Guardar» al cerrar un proyecto que aún no tiene archivo: diálogo nativo «Guardar como»
ipcMain.handle('app:saveFile', async (e, name, data) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), String(name || 'proyecto.json')), filters: [{ name: 'Proyecto Pulsar', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return null;
  await fs.promises.writeFile(r.filePath, String(data));
  return r.filePath;
});
ipcMain.handle('lib:path', (_e, u) => libResolve(u)); // ruta de disco de un recurso (para el motor nativo)

function createWindow() {
  const win = new BrowserWindow({
    width: 1600, height: 960, minWidth: 1100, minHeight: 680,
    backgroundColor: '#1f2428', title: 'Pulsar Studio',
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });
  Menu.setApplicationMenu(null); // la app tiene su propio menú
  // permitir MIDI (CoreMIDI/WinMM/ALSA vía Chromium) y micrófono para la grabación de audio
  const allowed = new Set(['midi', 'midiSysex', 'media', 'audioCapture']);
  win.webContents.session.setPermissionRequestHandler((_wc, perm, cb) => cb(allowed.has(perm)));
  win.webContents.session.setPermissionCheckHandler((_wc, perm) => allowed.has(perm));

  // eventos del host -> página; audio por un MessagePort dedicado
  if (host) {
    const onEvent = (m) => { if (!win.isDestroyed()) win.webContents.send('native:event', m); };
    const onExit = () => { hostInfo = { available: false, error: 'pulsar-host se cerró' }; onEvent({ event: 'hostExit' }); };
    host.on('event', onEvent);
    host.on('exit', onExit);
    const onRender = (ab) => { if (!win.isDestroyed()) win.webContents.send('native:render', ab); };
    const onSample = (ab) => { if (!win.isDestroyed()) win.webContents.send('native:sample', ab); };
    host.on('render', onRender);
    host.on('sample', onSample);
    let port = null;
    // puertos directos (uno por puente en vivo): el AudioWorklet habla con el host sin pasar por el hilo de la página
    const direct = new Map(); // inst -> MessagePortMain
    const onAudio = (ab) => {
      const inst = new DataView(ab).getUint32(0, true);
      const p = direct.get(inst) || port;
      if (p) p.postMessage(ab);
    };
    host.on('audio', onAudio);
    win.webContents.on('did-finish-load', () => {
      direct.forEach((p) => { try { p.close(); } catch { /* */ } });
      direct.clear();
      const { port1, port2 } = new MessageChannelMain();
      port = port1;
      port1.on('message', (e) => { try { if (host) host.audio(e.data); } catch { /* host caído */ } });
      port1.start();
      win.webContents.postMessage('native:port', null, [port2]);
    });
    const onOpenPort = (e, inst) => {
      if (process.env.PULSAR_DEBUG) require('fs').appendFileSync('/tmp/pulsar-main.log', 'open ' + inst + '\n');
      if (e.sender !== win.webContents) return;
      const { port1, port2 } = new MessageChannelMain();
      const old = direct.get(inst); if (old) { try { old.close(); } catch { /* */ } }
      direct.set(inst, port1);
      port1.on('message', (m) => { if (process.env.PULSAR_DEBUG && !port1._dbg) { port1._dbg = 1; require('fs').appendFileSync('/tmp/pulsar-main.log', 'msg ' + inst + ' ' + Object.prototype.toString.call(m.data) + '\n'); } try { if (host) host.audio(m.data); } catch (err) { if (process.env.PULSAR_DEBUG) require('fs').appendFileSync('/tmp/pulsar-main.log', 'err ' + err.message + '\n'); } });
      port1.on('close', () => { if (direct.get(inst) === port1) direct.delete(inst); });
      port1.start();
      win.webContents.postMessage('native:directPort', inst, [port2]);
    };
    const onClosePort = (e, inst) => { if (e.sender !== win.webContents) return; const p = direct.get(inst); if (p) { direct.delete(inst); try { p.close(); } catch { /* */ } } };
    ipcMain.on('native:openPort', onOpenPort);
    ipcMain.on('native:closePort', onClosePort);
    win.on('closed', () => { ipcMain.off('native:openPort', onOpenPort); ipcMain.off('native:closePort', onClosePort); host && host.off('event', onEvent); host && host.off('render', onRender); host && host.off('sample', onSample); host && host.off('audio', onAudio); host && host.off('exit', onExit); });
  }
  // Cerrar con la X: la página bloquea la descarga (beforeunload) si hay cambios sin guardar. Electron no muestra
  // ningún aviso en ese caso y la ventana simplemente no se cerraba: aquí se pregunta qué hacer.
  win.webContents.on('will-prevent-unload', (e) => {
    const r = dialog.showMessageBoxSync(win, {
      type: 'question', title: 'Pulsar Studio', noLink: true, defaultId: 0, cancelId: 2,
      buttons: ['Guardar', 'No guardar', 'Cancelar'],
      message: 'El proyecto tiene cambios sin guardar.', detail: '¿Quieres guardarlos antes de cerrar?',
    });
    if (r === 1) e.preventDefault(); // cerrar sin guardar (ignora el bloqueo de la página)
    else if (r === 0) win.webContents.send('app:saveAndClose'); // la página guarda y, si se guardó, pide cerrar
  });
  const onCloseNow = (e) => { if (e.sender === win.webContents && !win.isDestroyed()) win.destroy(); };
  ipcMain.on('app:closeNow', onCloseNow);
  win.on('closed', () => ipcMain.off('app:closeNow', onCloseNow));
  win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
  return win;
}

app.whenReady().then(async () => {
  protocol.handle('pulsar-lib', (req) => { const p = libResolve(req.url); if (p && !fs.existsSync(p) && p === path.join(libDirs().user, 'index.json')) return new Response(JSON.stringify({ format: 'pulsar-library', version: 1, name: 'Instrumentos importados', instruments: [] }), { headers: { 'content-type': 'application/json' } }); // aún no se ha importado nada
    if (!p || !fs.existsSync(p)) return new Response('no encontrado', { status: 404 }); return net.fetch(pathToFileURL(p).toString()); });
  await startHost(); createWindow();
});
app.on('window-all-closed', () => app.quit());
// antes de salir se espera a que pulsar-host termine (cierra el dispositivo de audio y los plugins); si no termina
// en 1,5 s se mata, para que ni el cierre se cuelgue ni quede un proceso huérfano
let hostStopped = false;
app.on('will-quit', (e) => {
  if (hostStopped || !host) return;
  e.preventDefault();
  hostStopped = true;
  host.stop().finally(() => app.quit());
});
