// Teclado en pantalla + teclado del PC + MIDI: mismo instrumento (canal del teclado), teclas activas, glissando,
// acordes (Mayús+clic), polifonía, octava, velocity, sustain, pitch bend y grabación en el Piano Roll.
import { chromium } from '/opt/node22/lib/node_modules/playwright/index.mjs';
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--autoplay-policy=no-user-gesture-required'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('404')) errs.push(m.text()); });
page.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await page.goto('http://localhost:8765/index.html');
await page.waitForTimeout(1500);
await page.mouse.click(1200, 900);
const P = (f, a) => page.evaluate(f, a);
await page.waitForFunction(() => __pulsar.instruments.useInstruments.getState().ready);
const R = {}; const check = (name, cond, info) => { R[name] = cond ? 'OK' : 'MAL'; console.log((cond ? 'OK ' : 'MAL'), name, info !== undefined ? JSON.stringify(info) : ''); };
// proyecto: un Tri-Synth y un piano multisample; el teclado toca el piano
const ids = await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.automations = []; d.channels = []; d.patterns.forEach((pt) => { pt.steps = {}; pt.notes = {}; pt.length = 16; });
  st.replaceProject(d); st.setState({ mode: 'pattern' });
  const syn = __pulsar.actions.addChannel('synth'); const pno = __pulsar.actions.addChannel('multi', { name: 'Piano', instrumentId: 'lib:grand-piano' });
  st.setState({ pianoChannel: syn, selectedChannel: syn }); return { syn, pno };
});
await page.waitForTimeout(800);
await page.keyboard.press('Alt+KeyK');
await page.waitForSelector('[data-testid=piano-keys]');
const voices = () => P(() => { const g = __pulsar.engine.graph; const now = g.ctx.currentTime; return g.voices.filter((v) => v.end > now).map((v) => [v.channelId, v.key]); });
const active = () => P(() => Object.keys(__pulsar.live.useLive.getState().active).map(Number).sort((a, b) => a - b));
const keyBox = async (k) => page.locator(`[data-testid=piano-keys] [data-key="${k}"]`).boundingBox();
// cambiar el canal desde el teclado: elegir el piano
await page.locator('[data-win="keyboard"] select').first().selectOption(ids.pno);
const tgt = await P(() => __pulsar.store.getState().pianoChannel);
check('el selector cambia el canal del teclado', tgt === ids.pno, tgt);
// 1) ratón
let b = await keyBox(60);
await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.8); await page.mouse.down(); await page.waitForTimeout(150);
const v1 = await voices(), a1 = await active(), cls = await page.locator('[data-testid=piano-keys] [data-key="60"]').getAttribute('class');
check('clic: suena el piano en la tecla 60', v1.some(([c, k]) => c === ids.pno && k === 60) && a1.includes(60) && /\bon\b/.test(cls), { v1, a1, cls });
// glissando a 64
const b64 = await keyBox(64); await page.mouse.move(b64.x + b64.width / 2, b64.y + b64.height * 0.8, { steps: 6 }); await page.waitForTimeout(150);
const a2 = await active();
await page.mouse.up(); await page.waitForTimeout(150);
const a3 = await active();
check('glissando y note-off al soltar', a2.includes(64) && !a2.includes(60) && a3.length === 0, { a2, a3 });
// 2) acorde con Mayús+clic
for (const k of [60, 64, 67]) { const bb = await keyBox(k); await page.keyboard.down('Shift'); await page.mouse.click(bb.x + bb.width / 2, bb.y + bb.height * 0.5); await page.keyboard.up('Shift'); }
await page.waitForTimeout(150);
const ch1 = await active(), vch = await voices();
await page.click('[data-win="keyboard"] button:has-text("Soltar")'); await page.waitForTimeout(150);
check('acorde mantenido (3 voces) y soltar', ch1.join() === '60,64,67' && vch.filter(([c]) => c === ids.pno).length >= 3 && (await active()).length === 0, { ch1, vch });
// 3) teclado del PC: mismo instrumento, polifonía de 4 teclas, se ve en pantalla
await P(() => __pulsar.store.setState({ typingKeyboard: true }));
for (const k of ['z', 'c', 'b', 'q']) await page.keyboard.down(k);
await page.waitForTimeout(150);
const qa = await active(), qv = await voices(), qcls = await page.locator('[data-testid=piano-keys] [data-key="64"]').getAttribute('class');
for (const k of ['z', 'c', 'b', 'q']) await page.keyboard.up(k);
await page.waitForTimeout(150);
check('QWERTY: Z C B Q = 60 64 67 72 en el mismo piano, resaltadas', qa.join() === '60,64,67,72' && qv.filter(([c]) => c === ids.pno).length >= 4 && /\bon\b/.test(qcls) && (await active()).length === 0, { qa, qv: qv.length });
// octava: + sube; Z = 72 y la etiqueta Z se mueve
await page.keyboard.press('Shift+Equal').catch(() => {}); await P(() => __pulsar.live.setLiveOctave(6));
await page.keyboard.down('z'); await page.waitForTimeout(100); const oa = await active(); await page.keyboard.up('z');
const zLabel = await page.locator('[data-testid=piano-keys] [data-key="72"] .pc').textContent().catch(() => null);
check('octava: Z = 72 y la etiqueta Z está en 72', oa.join() === '72' && zLabel === 'Z', { oa, zLabel });
await P(() => __pulsar.live.setLiveOctave(5));
// 4) MIDI: misma tecla en pantalla, sustain
await P(() => __pulsar.injectMidi([0x90, 62, 100]));
await page.waitForTimeout(80);
const ma = await active();
await P(() => { __pulsar.injectMidi([0xb0, 64, 127]); __pulsar.injectMidi([0x80, 62, 0]); });
await page.waitForTimeout(80);
const sus = await P(() => __pulsar.live.useLive.getState().active[62]); const scls = await page.locator('[data-testid=piano-keys] [data-key="62"]').getAttribute('class');
await P(() => __pulsar.injectMidi([0xb0, 64, 0])); await page.waitForTimeout(80);
check('MIDI en el mismo piano; pedal mantiene la nota; al soltar el pedal se apaga', ma.join() === '62' && sus?.sustained && /\bsus\b/.test(scls) && (await active()).length === 0, { ma, sus, scls });
// botón de sustain en pantalla con el ratón
await page.click('[data-win="keyboard"] button:has-text("Sustain")');
b = await keyBox(65); await page.mouse.click(b.x + b.width / 2, b.y + b.height * 0.8); await page.waitForTimeout(100);
const s2 = await active();
await page.click('[data-win="keyboard"] button:has-text("Sustain")'); await page.waitForTimeout(100);
check('sustain en pantalla', s2.join() === '65' && (await active()).length === 0, s2);
// 5) pitch bend: rueda y rango (en modo Retorno; el modo Fijo, por defecto, se prueba en fix1 y bend2)
if (/Fijo/.test(await page.locator('[data-testid=bend-hold]').textContent())) await page.click('[data-testid=bend-hold]');
const wb = await page.locator('[data-testid=bend-wheel]').boundingBox();
await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + 2, { steps: 4 });
const bend = await P(() => __pulsar.live.useLive.getState().bend);
const bendParam = await P((id) => __pulsar.engine.graph.chans?.get(id)?.bend.offset.value, ids.pno);
await page.mouse.up(); await page.waitForTimeout(50);
const bend0 = await P(() => __pulsar.live.useLive.getState().bend);
await page.locator('[data-win="keyboard"] select[title*="Rango"]').selectOption('12');
const rng = await P((id) => __pulsar.store.getState().project.channels.find((c) => c.id === id).bendRange, ids.pno);
check('pitch bend: rueda (Retorno), vuelve al centro, rango del canal', bend > 0.9 && bend0 === 0 && rng === 12, { bend, bendParam, bend0, rng });
// 6) velocity por altura: abajo suena más fuerte que arriba (se ve en las notas grabadas)
await P(() => { __pulsar.store.setState({ recording: true }); __pulsar.engine.setPosition(0); __pulsar.engine.play(); });
await page.waitForTimeout(300);
b = await keyBox(60); await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.95); await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.up();
b = await keyBox(62); await page.mouse.move(b.x + b.width / 2, b.y + b.height * 0.1); await page.mouse.down(); await page.waitForTimeout(300); await page.mouse.up();
await page.keyboard.down('b'); await page.waitForTimeout(300); await page.keyboard.up('b');
await page.waitForTimeout(200);
await P(() => { __pulsar.engine.stop(); __pulsar.store.setState({ recording: false }); });
const rec = await P((id) => { const p = __pulsar.store.getState().project; return (p.patterns.find((x) => x.id === p.currentPattern).notes[id] ?? []).map((n) => [n.key, n.start, n.len, +n.vel.toFixed(2)]); }, ids.pno);
const v60 = rec.find((n) => n[0] === 60)?.[3], v62 = rec.find((n) => n[0] === 62)?.[3];
check('grabación en el Piano Roll (ratón + QWERTY) con velocity por altura', rec.length === 3 && rec.some((n) => n[0] === 67) && v60 > 0.9 && v62 < 0.3, rec);
// 7) sin instrumento propio: no se añadió ningún canal
const nch = await P(() => __pulsar.store.getState().project.channels.length);
check('el teclado no crea canales', nch === 2, nch);
console.log(errs.length ? 'errores: ' + errs.join(' | ') : 'sin errores');
console.log('RESUMEN', Object.values(R).filter((x) => x === 'OK').length, 'de', Object.keys(R).length);
await browser.close();
