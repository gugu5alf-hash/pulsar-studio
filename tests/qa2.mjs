// Recorrido por la interfaz con el motor activo (web o nativo): steps del Channel Rack con clics, Espacio (reproducir/detener) y Ctrl+Espacio (pausa),
// mute / solo de canal y de pista del mixer, reverb insertada desde el slot (cola) y bypass, notas dibujadas en el Piano Roll.
// Web: node tests/qa2.mjs (dist en :8765) · escritorio: MOTOR=nativo DAW_DIR=$PWD xvfb-run -a node tests/qa2.mjs
import { openPage, MOTOR } from './editrun.mjs';
const { page, close, errs } = await openPage();
console.log('motor', MOTOR);
const P = (f, a) => page.evaluate(f, a);
const bad = [];
const out = {};
await P(() => { const s = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.tempo = []; d.bpm = 130;
  d.channels = d.channels.filter((c) => c.kind === 'sampler').slice(0, 4); d.patterns = d.patterns.slice(0, 1); d.patterns[0].steps = {}; d.patterns[0].notes = {}; d.patterns[0].length = 16;
  d.currentPattern = d.patterns[0].id; d.mixer.forEach((m) => { m.fx = m.fx.map(() => null); m.mute = false; m.solo = false; }); d.channels.forEach((c, i) => { c.mixerTrack = i + 1; c.mute = false; });
  s.replaceProject(d); s.setState({ mode: 'pattern' }); s.openWindow('channelRack'); });
await page.waitForTimeout(800);
// medir: reproduce el patrón desde el principio; [pico, cola entre 0,9 y 1,75 s]
const meas = () => P(async () => { const E = __pulsar.engine; E.stop(); await new Promise((r) => setTimeout(r, 300)); E.setPosition(0); E.play(); let m = 0, tail = 0; const t0 = performance.now();
  while (performance.now() - t0 < 1800) { await new Promise((r) => setTimeout(r, 10)); const v = window.__peak(); m = Math.max(m, v); const t = performance.now() - t0; if (t > 1000 && t < 1750) tail = Math.max(tail, v); }
  E.stop(); await new Promise((r) => setTimeout(r, 500)); return [+m.toFixed(3), +tail.toFixed(4)]; });
const rack = page.locator('.win[data-win="channelRack"]');
const row = rack.locator('.rack-row').first();
await row.locator('.step[data-i="0"]').click();
await page.mouse.click(1500, 930);
await page.keyboard.press('Space'); await page.waitForTimeout(1200);
out.espacio = await P(() => [__pulsar.store.getState().playState, +window.__peak().toFixed(3)]);
let pk = 0; for (let i = 0; i < 60; i++) { pk = Math.max(pk, await P(() => window.__peak())); await page.waitForTimeout(25); }
out.espacioPico = +pk.toFixed(3);
await page.keyboard.press('Space'); await page.waitForTimeout(300);
// como en FL Studio: Espacio detiene y vuelve al inicio; Ctrl+Espacio pausa y continúa desde ahí
out.espacioStop = await P(() => [__pulsar.store.getState().playState, Math.round(__pulsar.engine.getPosition())]);
if (out.espacioStop[0] !== 'stopped' || out.espacioStop[1] !== 0) bad.push('Espacio con el transporte en marcha no detiene y vuelve al inicio: ' + out.espacioStop);
await page.keyboard.press('Control+Space'); await page.waitForTimeout(700); await page.keyboard.press('Control+Space'); await page.waitForTimeout(200);
out.ctrlEspacio = await P(() => [__pulsar.store.getState().playState, Math.round(__pulsar.engine.getPosition())]);
if (out.ctrlEspacio[0] !== 'paused' || !(out.ctrlEspacio[1] > 50)) bad.push('Ctrl+Espacio no pausa: ' + out.ctrlEspacio);
await page.keyboard.press('End'); await page.waitForTimeout(200);
if (out.espacio[0] !== 'playing' || !(pk > 0.02)) bad.push('Espacio no reproduce el patrón: ' + JSON.stringify(out.espacio) + ' ' + pk);
out.base = await meas();
await row.locator('.led').click(); out.muteCanal = await meas(); await row.locator('.led').click();
await rack.locator('.rack-row').nth(1).locator('.led').click({ button: 'right' }); out.soloOtro = await meas(); await rack.locator('.rack-row').nth(1).locator('.led').click({ button: 'right' });
await P(() => __pulsar.store.openWindow('mixer')); await page.waitForTimeout(300);
const mx = page.locator('.win[data-win="mixer"]'); const strip = (i) => mx.locator('.mx-strip').nth(i);
await strip(1).locator('.minibtn').first().click(); out.mutePista = await meas(); await strip(1).locator('.minibtn').first().click();
await strip(2).locator('.minibtn.solo').click(); out.soloPista = await meas(); await strip(2).locator('.minibtn.solo').click();
await strip(1).click({ position: { x: 20, y: 10 } });
await mx.locator('.fxname').first().click(); await page.waitForTimeout(150);
await page.locator('.ctxmenu .mi', { hasText: 'Hall Reverb' }).click(); await page.waitForTimeout(500);
out.reverb = await meas();
await mx.locator('.fxslot').first().locator('.minibtn').click(); out.bypass = await meas();
console.log(JSON.stringify(out));
const [b, bt] = out.base;
if (!(b > 0.05)) bad.push('el kick no suena: ' + b);
if (bt > 0.002) bad.push('cola inesperada sin efectos: ' + bt);
if (out.muteCanal[0] > 0.01) bad.push('mute de canal no silencia: ' + out.muteCanal);
if (out.soloOtro[0] > 0.01) bad.push('solo de otro canal no silencia el kick: ' + out.soloOtro);
if (out.mutePista[0] > 0.01) bad.push('mute de pista del mixer no silencia: ' + out.mutePista);
if (out.soloPista[0] > 0.01) bad.push('solo de otra pista no silencia: ' + out.soloPista);
if (!(out.reverb[1] > out.reverb[0] * 0.005)) bad.push('la reverb no deja cola: ' + out.reverb);
if (out.bypass[1] > 0.002) bad.push('el bypass no quita la cola: ' + out.bypass);
if (errs.length) bad.push(...errs);
await close();
console.log(bad.length ? 'FALLOS:\n' + bad.join('\n') : 'OK recorrido Channel Rack / Mixer');
process.exit(bad.length ? 1 : 0);
