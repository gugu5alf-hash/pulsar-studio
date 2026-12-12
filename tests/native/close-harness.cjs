// Arnés de tests/native/close1.mjs: arranca la app real (electron/main.cjs) con las respuestas de los diálogos
// sustituidas, deja el proyecto con o sin cambios y cierra la ventana como la X. Sin Playwright: Playwright atiende
// él mismo el aviso beforeunload y no se vería el comportamiento real.
const path = require('path');
const { app, dialog } = require('electron');
const answer = +(process.env.ANSWER ?? 2), savePath = process.env.SAVE_PATH || '', dirty = process.env.DIRTY === '1';
dialog.showMessageBoxSync = () => { process.stdout.write('ASKED\n'); return answer; };
dialog.showSaveDialog = async () => (savePath ? { canceled: false, filePath: savePath } : { canceled: true });
app.on('browser-window-created', (_e, win) => {
  win.webContents.once('did-finish-load', () => setTimeout(async () => {
    await win.webContents.executeJavaScript(`(() => { const st = __pulsar.store; st.replaceProject(__pulsar.demoProject()); ${dirty ? "st.mutate('cambio', (q) => { q.bpm = 133; });" : ''} return st.getState().dirty; })()`)
      .then((d) => process.stdout.write('DIRTY ' + d + '\n'));
    process.stdout.write('CLOSING\n');
    win.close();
    setTimeout(() => { process.stdout.write('STILL_OPEN\n'); app.exit(3); }, 5000);
  }, 2500));
});
require(path.join(__dirname, '..', '..', 'electron', 'main.cjs'));
