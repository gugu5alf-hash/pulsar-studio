// Puntos del 12-12-2026: borrar patrón (botón, clic derecho, confirmación con clips, deshacer), rueda de pitch bend
// con retorno / fija, detector de acordes (barra superior y teclado) y niveles de la biblioteca.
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
const pats = () => P(() => { const p = __pulsar.store.getState().project; return { names: p.patterns.map((x) => x.name), cur: p.patterns.find((x) => x.id === p.currentPattern)?.name, clips: p.clips.length }; });

// ---------- patrones
await P(() => {
  const st = __pulsar.store; const d = __pulsar.demoProject(); st.replaceProject(d);
  const a = __pulsar.actions; a.addPattern(); a.addPattern();
});
let s0 = await pats();
// botón «Borrar» de la barra superior: el patrón actual (nuevo, sin clips) se borra sin preguntar
await page.click('button:has-text("Borrar")'); await page.waitForTimeout(200);
let s1 = await pats();
check('botón Borrar elimina el patrón actual', s1.names.length === s0.names.length - 1 && !s1.names.includes(s0.cur), { s0, s1 });
// clic derecho en la lista PATTERNS del Playlist: menú con «Eliminar patrón»
await P(() => __pulsar.store.openWindow('playlist', true)); await page.waitForTimeout(300);
const withClips = await P(() => { const p = __pulsar.store.getState().project; const c = p.clips.find((x) => x.kind === 'pattern'); const pt = p.patterns.find((x) => x.id === c.patternId); return { name: pt.name, n: p.clips.filter((x) => x.patternId === pt.id).length }; });
await page.locator('.picker .pitem', { hasText: withClips.name }).first().click({ button: 'right' }); await page.waitForTimeout(200);
await page.getByText('Eliminar patrón', { exact: true }).last().click(); await page.waitForTimeout(250);
const confirmTxt = await page.locator('body').innerText();
check('patrón con clips: pide confirmación con el número de clips', confirmTxt.includes(`${withClips.n} clip`), { withClips });
// cancelar no borra
const cancel = page.locator('button', { hasText: /^Cancelar$/ }).last();
await cancel.click(); await page.waitForTimeout(200);
check('cancelar no borra', (await pats()).names.includes(withClips.name));
await page.locator('.picker .pitem', { hasText: withClips.name }).first().click({ button: 'right' }); await page.waitForTimeout(200);
await page.getByText('Eliminar patrón', { exact: true }).last().click(); await page.waitForTimeout(250);
await page.locator('button', { hasText: /^(Aceptar|OK|Sí|Eliminar)$/ }).last().click(); await page.waitForTimeout(250);
const s2 = await pats();
check('aceptar borra el patrón y sus clips', !s2.names.includes(withClips.name) && s2.clips === s1.clips - withClips.n, { s1, s2 });
await page.keyboard.press('Control+KeyZ'); await page.waitForTimeout(250);
const s3 = await pats();
check('Ctrl+Z lo recupera con sus clips', s3.names.includes(withClips.name) && s3.clips === s1.clips, s3);
// clic derecho en el selector de patrones de la barra superior
await page.locator('select[title^="Patrón actual"]').click({ button: 'right' }); await page.waitForTimeout(200);
const hasItem = await page.getByText('Eliminar patrón', { exact: true }).count();
await page.keyboard.press('Escape'); await page.mouse.click(800, 600); await page.waitForTimeout(100);
check('clic derecho en el selector de patrones abre el menú del patrón', hasItem > 0, { hasItem });
// con un solo patrón no se puede borrar
await P(() => { const st = __pulsar.store; const d = __pulsar.demoProject(); d.patterns = d.patterns.slice(0, 1); d.clips = d.clips.filter((c) => c.kind !== 'pattern' || c.patternId === d.patterns[0].id); d.currentPattern = d.patterns[0].id; st.replaceProject(d); });
await page.waitForTimeout(200);
check('con un solo patrón el botón Borrar está desactivado', await page.locator('button:has-text("Borrar")').isDisabled());

// ---------- pitch bend
await P(() => { const st = __pulsar.store; const d = __pulsar.demoProject(); d.clips = []; d.channels = []; st.replaceProject(d); const syn = __pulsar.actions.addChannel('synth'); st.setState({ pianoChannel: syn, selectedChannel: syn, typingKeyboard: true }); localStorage.removeItem('pulsar.kbd.bendhold'); localStorage.removeItem('pulsar.kbd.bendhold2'); });
await page.keyboard.press('Alt+KeyK'); await page.waitForSelector('[data-testid=bend-wheel]');
const bend = () => P(() => __pulsar.live.useLive.getState().bend);
const wb = await page.locator('[data-testid=bend-wheel]').boundingBox();
const drag = async () => { await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height / 2); await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + 4, { steps: 5 }); const v = await bend(); await page.mouse.up(); await page.waitForTimeout(100); return v; };
const holdTxt0 = await page.locator('[data-testid=bend-hold]').textContent();
let during = await drag(); let after = await bend();
check('modo Fijo (por defecto): sube y se queda al soltar', /Fijo/.test(holdTxt0) && during > 0.8 && after > 0.8, { holdTxt0, during, after });
// reajustar rápido (dos arrastres seguidos = doble clic para el navegador) no la devuelve al centro
await page.mouse.move(wb.x + wb.width / 2, wb.y + 4); await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height * 0.3, { steps: 4 }); await page.mouse.up();
await page.mouse.down(); await page.mouse.move(wb.x + wb.width / 2, wb.y + wb.height * 0.2, { steps: 4 }); await page.mouse.up(); await page.waitForTimeout(150);
const quick = await bend();
check('dos arrastres seguidos: la barra se queda', quick > 0.4, { quick });
// con el dedo (táctil), incluido un pointercancel del sistema
const touch = await page.evaluate(() => {
  const el = document.querySelector('[data-testid=bend-wheel]'); const r = el.getBoundingClientRect(); const x = r.left + r.width / 2;
  const ev = (t, y) => new PointerEvent(t, { bubbles: true, cancelable: true, pointerId: 7, pointerType: 'touch', isPrimary: true, clientX: x, clientY: y, button: 0, buttons: 1 });
  el.dispatchEvent(ev('pointerdown', r.top + r.height * 0.5)); window.dispatchEvent(ev('pointermove', r.top + r.height * 0.85)); window.dispatchEvent(ev('pointercancel', r.top + r.height * 0.85));
  return [__pulsar.live.useLive.getState().bend, getComputedStyle(el).touchAction];
});
check('táctil: baja y se queda aunque el sistema cancele el gesto; sin desplazamiento de página', touch[0] < -0.5 && touch[1] === 'none', { touch });
await page.locator('[data-testid=bend-wheel]').click({ button: 'right' }); await page.waitForTimeout(100);
check('clic derecho en la rueda: al centro', (await bend()) === 0);
await page.click('[data-testid=bend-hold]');
during = await drag(); after = await bend();
check('modo Retorno: sube y vuelve a 0 al soltar', /Retorno/.test(await page.locator('[data-testid=bend-hold]').textContent()) && during > 0.8 && after === 0, { during, after });
await page.click('[data-testid=bend-hold]');
during = await drag(); after = await bend();
// (el parámetro solo se calcula mientras suena una voz conectada: se mantiene una nota)
await page.mouse.click(800, 120); await page.keyboard.down('z'); await page.waitForTimeout(200);
const det = await P(() => { const g = __pulsar.engine.graph; const id = __pulsar.live.liveTarget(); const c = g.chans.get(id); return [c.bend.offset.value, c.bendNorm, id, __pulsar.store.getState().pianoChannel, g.ctx.state]; });
await page.keyboard.up('z');
const lbl = await page.locator('[data-testid=bend-wheel] + span').textContent();
check('modo Fijo: se queda donde se suelta (motor y etiqueta)', after > 0.8 && det[0] > 150 && /^\+1\.\d st$/.test(lbl.trim()), { during, after, det, lbl });
// cambiar de canal con la rueda fija: el canal anterior vuelve al centro
const ch2 = await P(() => __pulsar.actions.addChannel('synth'));
const ch1 = await P(() => __pulsar.store.getState().pianoChannel);
await page.locator('[data-win="keyboard"] select').first().selectOption(ch2); await page.waitForTimeout(150);
const det1 = await P((id) => __pulsar.engine.graph.chans.get(id).bend.offset.value, ch1);
check('al cambiar de canal el anterior vuelve al centro', det1 === 0 && (await bend()) === 0, { det1 });
await drag();
await page.locator('[data-testid=bend-wheel]').dblclick(); await page.waitForTimeout(100);
check('doble clic (sin arrastrar) en la rueda: al centro', (await bend()) === 0);
await page.click('[data-testid=bend-hold]');
const persisted = await P(() => localStorage.getItem('pulsar.kbd.bendhold2'));
check('la preferencia se guarda (Retorno)', persisted === '0' && /Retorno/.test(await page.locator('[data-testid=bend-hold]').textContent()), { persisted });

// ---------- detector de acordes
await page.mouse.click(800, 120); // foco fuera de los selects
const chordTop = () => page.locator('[data-testid=chord-top]').innerText();
const chordBig = () => page.locator('[data-testid=chord-big]').innerText();
const play = async (keys) => { for (const k of keys) await page.keyboard.down(k); await page.waitForTimeout(120); const r = [await chordTop(), await chordBig()]; for (const k of keys) await page.keyboard.up(k); await page.waitForTimeout(80); return r; };
const cases = [[['z', 'c', 'b'], 'C'], [['c', 'b', 'q'], 'C/E'], [['n', 'q', 'e'], 'Am'], [['b', 'm', 'w', 'r'], 'G7'], [['x', 'v', 'n', 'q'], 'Dm7']];
for (const [keys, want] of cases) { const [t, b] = await play(keys); check(`acorde ${keys.join('')} = ${want}`, t.split('\n')[0] === want && b.startsWith(want), { t, b }); }
const idle = await chordTop();
check('sin notas: el detector muestra —', idle.startsWith('—'), idle);
// MIDI de hardware (simulado): el mismo detector
await P(() => { for (const k of [62, 66, 69]) __pulsar.injectMidi([0x90, k, 100]); });
await page.waitForTimeout(120);
const mt = await chordTop();
await P(() => { for (const k of [62, 66, 69]) __pulsar.injectMidi([0x80, k, 0]); });
check('acorde por MIDI (D F# A = D)', mt.split('\n')[0] === 'D', mt);

// ---------- biblioteca nivelada: todos los instrumentos tienen zonas con ganancia y empiezan sin silencio largo
const lib = await P(async () => { const idx = await (await fetch('instruments/index.json')).json(); const out = []; for (const e of idx.instruments) { const d = await (await fetch('instruments/' + e.path)).json(); out.push([e.id, d.zones.filter((z) => z.offset > 0).length, Math.max(...d.zones.map((z) => z.gain ?? 1))]); } return out; });
check('biblioteca nivelada: 28 instrumentos, ganancias válidas, silencio inicial recortado', lib.length === 28 && lib.every(([, , g]) => Number.isFinite(g) && g > 0) && lib.filter(([, n]) => n > 0).length >= 15, lib);

console.log(errs.length ? 'ERRORES: ' + errs.join(' | ') : 'sin errores');
const ok = Object.values(R).filter((x) => x === 'OK').length;
console.log(`RESUMEN ${ok} de ${Object.keys(R).length}`);
await browser.close();
process.exit(ok === Object.keys(R).length && !errs.length ? 0 : 1);
