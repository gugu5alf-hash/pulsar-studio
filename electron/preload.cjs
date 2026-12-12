// Puente seguro entre la página y el proceso principal (contextIsolation + sandbox).
// Expone window.pulsarNative sólo para el host de plugins nativos.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('pulsarNative', {
  info: () => ipcRenderer.invoke('native:info'),
  invoke: (cmd, args) => ipcRenderer.invoke('native:invoke', cmd, args || {}),
  onEvent: (cb) => { ipcRenderer.on('native:event', (_e, msg) => cb(msg)); },
  // canal de audio directo para una instancia (llega por window.postMessage, ver abajo)
  openPort: (inst) => ipcRenderer.send('native:openPort', inst),
  // motor nativo
  notify: (cmd, args) => ipcRenderer.send('native:notify', cmd, args || {}),
  sample: (ab) => ipcRenderer.send('native:sample', ab),
  onRender: (cb) => { ipcRenderer.on('native:render', (_e, ab) => cb(ab)); },
  onSample: (cb) => { ipcRenderer.on('native:sample', (_e, ab) => cb(ab)); },
  closePort: (inst) => ipcRenderer.send('native:closePort', inst),
});

// bibliotecas de instrumentos (lectura por el protocolo pulsar-lib://, escritura sólo en la carpeta del usuario)
contextBridge.exposeInMainWorld('pulsarLib', {
  dirs: () => ipcRenderer.invoke('lib:dirs'),
  pick: (kind) => ipcRenderer.invoke('lib:pick', kind),
  write: (rel, data) => ipcRenderer.invoke('lib:write', rel, data),
  remove: (id) => ipcRenderer.invoke('lib:remove', id),
  path: (url) => ipcRenderer.invoke('lib:path', url),
});

// cierre de la ventana con cambios sin guardar (ver will-prevent-unload en main.cjs)
contextBridge.exposeInMainWorld('pulsarApp', {
  onSaveAndClose: (cb) => { ipcRenderer.on('app:saveAndClose', () => cb()); },
  closeNow: () => ipcRenderer.send('app:closeNow'),
  saveFile: (name, data) => ipcRenderer.invoke('app:saveFile', name, data),
});

// canal de audio (MessagePort) hacia el host: se entrega a la página con window.postMessage
ipcRenderer.on('native:port', (e) => { window.postMessage('pulsar-native-port', '*', e.ports); });
ipcRenderer.on('native:directPort', (e, inst) => { window.postMessage({ type: 'pulsar-native-direct', inst }, '*', e.ports); });
