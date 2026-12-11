import { readFile } from 'fs/promises';
import { parseSfz } from '../src/instruments/sfz';
import { parseSf2 } from '../src/instruments/sf2';
const read = async (p: string) => { try { return await readFile(p, 'latin1'); } catch { return null; } };
for (const f of process.argv.slice(2)) {
  if (f.endsWith('.sf2')) {
    const buf = await readFile(f); const sf = parseSf2(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
    console.log(f, sf.presets.length, 'presets', JSON.stringify(sf.info).slice(0, 200));
    for (const p of sf.presets.filter((x) => x.bank === 0)) { const b = sf.build(p.index); console.log(p.program, p.name, b.def.zones.length, 'zonas', b.samples.size, 'muestras', b.warnings.join('; ')); }
    continue;
  }
  const r = await parseSfz(f, read);
  const vel = [...new Set(r.def.zones.map((z) => `${z.lovel}-${z.hivel}`))];
  console.log(f.split('/').slice(-2).join('/'), '| zonas', r.def.zones.length, '| muestras', r.samples.length, '| vel', vel.length, vel.slice(0, 6).join(','), '| keys', Math.min(...r.def.zones.map((z) => z.lokey)), Math.max(...r.def.zones.map((z) => z.hikey)), '| loops', r.def.zones.filter((z) => z.loopEnd !== undefined).length, '| rr', r.def.zones.filter((z) => z.seqLength).length, '|', r.warnings.join('; '), '| ej', JSON.stringify(r.def.zones[0] ?? null).slice(0, 220));
}
