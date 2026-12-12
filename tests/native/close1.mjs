// Cerrar la ventana con la X (BrowserWindow.close, igual que el botón del sistema), con la app real:
//  - proyecto sin cambios: la app se cierra y pulsar-host termina;
//  - con cambios: diálogo Guardar / No guardar / Cancelar. Cancelar deja la ventana abierta, No guardar cierra,
//    Guardar escribe el archivo (diálogo nativo «Guardar como») y cierra; si se cancela ese diálogo, sigue abierta.
// Uso: DAW_DIR=$PWD xvfb-run -a node tests/native/close1.mjs
import { ELECTRON, HOST, DAW, TMP } from './env.mjs';
import { spawn, execSync } from 'child_process';
import fs from 'fs'; import path from 'path';
const R = {}; const check = (name, cond, info) => { R[name] = cond ? 'OK' : 'MAL'; console.log((cond ? 'OK ' : 'MAL'), name, info !== undefined ? JSON.stringify(info) : ''); };
const hosts = () => { try { return execSync(`pgrep -x ${JSON.stringify(path.basename(HOST).slice(0, 15))}`).toString().trim().split('\n').filter(Boolean).length; } catch { return 0; } };

function run(dirty, answer, savePath = '') {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const p = spawn(ELECTRON, ['--no-sandbox', path.join(DAW, 'tests', 'native', 'close-harness.cjs')], { env: { ...process.env, PULSAR_HOST: HOST, PULSAR_LIB: path.join(DAW, 'instruments'), DIRTY: dirty ? '1' : '0', ANSWER: String(answer), SAVE_PATH: savePath } });
    let out = '', closingAt = 0, hostSeen = 0;
    p.stdout.on('data', (d) => { out += d; if (!closingAt && out.includes('CLOSING')) { closingAt = Date.now(); hostSeen = hosts(); } });
    p.on('exit', (code) => setTimeout(() => resolve({ code, asked: (out.match(/ASKED/g) || []).length, dirty: /DIRTY true/.test(out), stillOpen: out.includes('STILL_OPEN'), hostDuring: hostSeen, hostAfter: hosts(), closeMs: closingAt ? Date.now() - closingAt : -1, totalMs: Date.now() - t0 }), 300));
  });
}

let r = await run(false, 2);
check('sin cambios: la X cierra la app y pulsar-host termina', !r.stillOpen && r.code === 0 && r.asked === 0 && r.hostDuring > 0 && r.hostAfter === 0, r);
r = await run(true, 2);
check('con cambios + Cancelar: pregunta y la ventana sigue abierta', r.dirty && r.asked === 1 && r.stillOpen, r);
r = await run(true, 1);
check('con cambios + No guardar: se cierra y pulsar-host termina', r.asked === 1 && !r.stillOpen && r.code === 0 && r.hostAfter === 0, r);
const f = path.join(TMP, 'pulsar-close-test.pulsar.json'); fs.rmSync(f, { force: true });
r = await run(true, 0, f);
let saved = ''; try { saved = fs.readFileSync(f, 'utf8'); } catch { /* */ }
check('con cambios + Guardar: escribe el proyecto (con el cambio) y se cierra', r.asked === 1 && !r.stillOpen && r.code === 0 && /"bpm":133/.test(saved) && r.hostAfter === 0, { ...r, bytes: saved.length });
r = await run(true, 0, '');
check('con cambios + Guardar + cancelar el diálogo de archivo: la ventana sigue abierta', r.asked === 1 && r.stillOpen, r);
const ok = Object.values(R).filter((x) => x === 'OK').length;
console.log(`RESUMEN ${ok} de ${Object.keys(R).length}`);
process.exit(ok === Object.keys(R).length ? 0 : 1);
