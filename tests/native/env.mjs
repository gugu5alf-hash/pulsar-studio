// Rutas de las pruebas: por defecto las de la máquina de desarrollo; en CI (Windows/macOS/Linux) por variables.
import path from 'path';
import { pathToFileURL } from 'url';
import os from 'os';
export const DAW = process.env.DAW_DIR ?? '/home/user/daw';
const exe = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron';
export const ELECTRON = process.env.ELECTRON_BIN ?? path.join(DAW, 'node_modules', 'electron', 'dist', exe);
const hostExe = process.platform === 'win32' ? 'pulsar-host.exe' : process.platform === 'darwin' ? 'pulsar-host.app/Contents/MacOS/pulsar-host' : 'pulsar-host';
export const HOST = process.env.PULSAR_HOST ?? path.join(DAW, 'native', 'bin', hostExe);
export const TMP = os.tmpdir();
/** sin dispositivo de audio (CI): solo pruebas de render, sin reproducción en vivo */
export const NO_DEVICE = !!process.env.CI_NO_DEVICE;
const pw = await import(process.env.PLAYWRIGHT_MJS ? pathToFileURL(process.env.PLAYWRIGHT_MJS).href : '/opt/node22/lib/node_modules/playwright/index.mjs');
export const _electron = pw._electron;
export const launchArgs = (extra = []) => ['--no-sandbox', '--autoplay-policy=no-user-gesture-required', ...extra, DAW];
