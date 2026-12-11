import { useEffect, useRef, useState } from 'react';
import { useStore, getState, mutate, mutateSilent, checkpoint, hint, setState, openWindow } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { Knob, NumBox, IBtn, startDrag } from '../components/Controls';
import { fmtDb, fmtPan, noteName, isBlackKey } from '../../util/misc';
import { FX_DEFS, fmtParam } from '../../audio/fxdefs';
import { engine } from '../../audio/engine';
import { getPeaks, getSample } from '../../audio/samples';
import { SYNTH_PRESETS } from '../../state/defaults';
import { useTicker } from '../ticker';
import { resolveTarget, valOf } from '../../audio/params';
import { barTicks } from '../../state/types';
import { snapTicks, snapRound } from '../snap';
import { showMenu } from '../dialog';
import type { Channel, SynthOsc } from '../../state/types';
import { useInstruments, entryOf, refOf } from '../../instruments/library';

const secFmt = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);

function MiniKeyboard({ chId }: { chId: string }) {
  const [down, setDown] = useState<number | null>(null);
  const keys = [];
  for (let k = 48; k < 84; k++) keys.push(k);
  const whites = keys.filter((k) => !isBlackKey(k));
  const ww = 100 / whites.length;
  return (
    <div style={{ position: 'relative', height: 46, background: '#111', borderRadius: 3, overflow: 'hidden' }} onPointerUp={() => setDown(null)} onPointerLeave={() => setDown(null)}>
      {keys.map((k) => {
        const black = isBlackKey(k);
        const wi = whites.filter((w) => w < k).length;
        const left = black ? (wi - 0.32) * ww : wi * ww;
        return (
          <div key={k} className={`key ${black ? 'black' : ''} ${down === k ? 'down' : ''}`}
            style={{ position: 'absolute', left: `${left}%`, width: `${black ? ww * 0.64 : ww}%`, top: 0, height: black ? '60%' : '100%', right: 'auto', borderRight: '1px solid #999', justifyContent: 'center', alignItems: 'flex-end', paddingRight: 0, zIndex: black ? 2 : 1 }}
            onPointerDown={(e) => { e.preventDefault(); setDown(k); const stop = engine.previewNote(chId, k, 0.8); engine.recordNoteOn(k, 0.8); const up = () => { stop(); engine.recordNoteOff(k); window.removeEventListener('pointerup', up); }; window.addEventListener('pointerup', up); }}
            onMouseEnter={() => hint(noteName(k))}>
            {!black && k % 12 === 0 ? <span style={{ fontSize: 8 }}>{noteName(k)}</span> : null}
          </div>
        );
      })}
    </div>
  );
}

function SampleView({ ch }: { ch: Channel }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const smp = getSample(ch.sampleId);
  useEffect(() => {
    const c = ref.current; if (!c) return;
    const W = (c.width = c.clientWidth * 2), H = (c.height = c.clientHeight * 2);
    const g = c.getContext('2d')!;
    g.fillStyle = '#151a1d'; g.fillRect(0, 0, W, H);
    const pk = ch.sampleId ? getPeaks(ch.sampleId, W) : null;
    if (!pk) { g.fillStyle = '#66717a'; g.font = '22px sans-serif'; g.fillText('Sin sample · arrastra uno desde el Browser al canal', 12, H / 2); return; }
    g.fillStyle = '#7fc4e8';
    for (let x = 0; x < W; x++) { const i = ch.sampler.reverse ? W - 1 - x : x; const mn = pk[i * 2], mx = pk[i * 2 + 1]; g.fillRect(x, H / 2 - mx * H * 0.46, 1, Math.max(1, (mx - mn) * H * 0.46)); }
    g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, 0, ch.sampler.startOffset * W, H);
    g.fillStyle = '#f2994a'; g.fillRect(ch.sampler.startOffset * W, 0, 2, H);
  }, [ch.sampleId, ch.sampler.reverse, ch.sampler.startOffset]);
  return (
    <div className="panel">
      <div className="ptitle">Sample · {smp?.name ?? '—'} {smp ? `· ${smp.buffer.duration.toFixed(2)} s · ${smp.buffer.numberOfChannels === 2 ? 'estéreo' : 'mono'} · ${smp.buffer.sampleRate} Hz` : ''}</div>
      <canvas ref={ref} className="fxdisplay" style={{ width: '100%', cursor: 'pointer' }} onClick={() => engine.previewNote(ch.id, ch.sampler.root)} title="Clic para escuchar" />
    </div>
  );
}

const WAVES: { w: OscillatorType; icon: React.ReactElement }[] = [{ w: 'sine', icon: Icon.sine }, { w: 'triangle', icon: Icon.tri }, { w: 'square', icon: Icon.square }, { w: 'sawtooth', icon: Icon.saw }];

function EnvDisplay({ a, d, s, r }: { a: number; d: number; s: number; r: number }) {
  const tot = a + d + 0.4 + r; const W = 160, H = 50;
  const x = (t: number) => (t / tot) * W;
  const path = `M0,${H} L${x(a)},4 L${x(a + d)},${4 + (1 - s) * (H - 8)} L${x(a + d + 0.4)},${4 + (1 - s) * (H - 8)} L${W},${H}`;
  return <svg width={W} height={H} style={{ background: '#151a1d', borderRadius: 3, border: '1px solid #0e1113' }}><path d={path} stroke="#9be04a" fill="rgba(155,224,74,.12)" strokeWidth="1.5" /></svg>;
}

/** Panel de un canal con instrumento multisample: instrumento, estado de carga, licencia, cambio de instrumento. */
function MultiPanel({ ch }: { ch: Channel }) {
  const lib = useInstruments();
  const ref = ch.instrumentId ?? '';
  const e = entryOf(ref);
  const st = lib.status[ref]; const err = lib.errors[ref]; const prog = lib.progress[ref];
  const all = [...lib.builtin.map((x) => ({ ref: refOf('lib', x.id), x })), ...lib.user.map((x) => ({ ref: refOf('user', x.id), x }))];
  return (
    <div className="panel">
      <div className="ptitle">Instrumento</div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 6 }}>
        <select className="sel" value={ref} onChange={(ev) => { const it = all.find((a) => a.ref === ev.target.value); if (it) mutate(`Instrumento ${it.x.name}`, (d) => { const c = d.channels.find((x) => x.id === ch.id); if (c) { c.instrumentId = it.ref; c.instrumentName = it.x.name; } }); }}>
          {!e && <option value={ref}>{ch.instrumentName ?? ref} (no instalado)</option>}
          {all.map((a) => <option key={a.ref} value={a.ref}>{a.x.category} · {a.x.name}</option>)}
        </select>
        <span className="lbl" style={{ color: st === 'error' ? '#ff8a80' : st === 'ready' ? '#b6e08a' : '#aab4bb' }}>
          {!e ? 'No instalado en este equipo: el canal queda en silencio' : st === 'error' ? `Error: ${err}` : st === 'ready' ? 'Cargado' : st === 'loading' ? `Cargando… ${prog != null ? Math.round(prog * 100) + '%' : ''}` : 'Se carga al tocar'}
        </span>
      </div>
      {e && <div className="lbl" style={{ fontSize: 10.5, lineHeight: 1.5 }}>{e.zones} zonas · licencia <b>{e.license}</b>{e.author ? ` · ${e.author}` : ''}</div>}
    </div>
  );
}

export function ChannelWindow({ id }: { id: string }) {
  const chId = id.slice(3);
  const ch = useStore((s) => s.project.channels.find((c) => c.id === chId));
  const mixer = useStore((s) => s.project.mixer);
  if (!ch) return <Window id={id} title="Canal eliminado" plugin><div className="plugin">Este canal ya no existe.</div></Window>;
  const up = (fn: (c: Channel) => void) => mutateSilent((d) => { const c = d.channels.find((x) => x.id === chId); if (c) fn(c); });
  const upH = (label: string, fn: (c: Channel) => void) => mutate(label, (d) => { const c = d.channels.find((x) => x.id === chId); if (c) fn(c); });
  const sy = ch.synth, sp = ch.sampler;
  return (
    <Window id={id} plugin icon={ch.kind === 'synth' ? Icon.synth : ch.kind === 'multi' ? Icon.piano : Icon.wave} minW={420} minH={240}
      title={<>{ch.name} <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {ch.kind === 'synth' ? 'Tri-Synth' : ch.kind === 'multi' ? 'Instrumento multisample' : 'Sampler'}</span></>}>
      <div className="plugin">
        <div className="panel" style={{ display: 'flex', gap: 14, alignItems: 'flex-end' }}>
          <Knob name="Volumen" label="VOL" value={ch.vol} min={0} max={1.25} def={0.78} fmt={fmtDb} automation={`ch:${ch.id}:vol`} onChange={(v) => up((c) => { c.vol = v; })} size={32} />
          <Knob name="Paneo" label="PAN" value={ch.pan} min={-1} max={1} def={0} bipolar fmt={fmtPan} automation={`ch:${ch.id}:pan`} onChange={(v) => up((c) => { c.pan = v; })} size={32} />
          <Knob name="Pitch bend" label="BEND" value={ch.bend ?? 0} min={-1} max={1} def={0} bipolar fmt={(v) => `${(v * (ch.bendRange ?? 2)).toFixed(2)} st`} automation={`ch:${ch.id}:bend`} onChange={(v) => up((c) => { c.bend = v; })} size={32} />
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
            <NumBox name="Rango del pitch bend (semitonos)" value={ch.bendRange ?? 2} min={0} max={48} width={34} fmt={(v) => `±${v}`} onChange={(v) => up((c) => { c.bendRange = v; })} />
            <span className="klabel" style={{ fontSize: 9, color: '#8d989f' }}>RANGO</span>
          </div>
          {ch.kind === 'sampler' && <Knob learn={`ch:${ch.id}:smp:pitch`} name="Afinación" label="PITCH" value={sp.pitch} min={-24} max={24} def={0} bipolar fmt={(v) => `${v.toFixed(2)} st`} onChange={(v) => up((c) => { c.sampler.pitch = v; })} size={32} />}
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2, alignItems: 'center' }}>
            <NumBox name="Pista del mixer" value={ch.mixerTrack} min={0} max={mixer.length - 1} width={34} fmt={(v) => (v === 0 ? 'M' : String(v))} onChange={(v) => up((c) => { c.mixerTrack = v; })} />
            <span className="klabel" style={{ fontSize: 9, color: '#8d989f' }}>MIXER</span>
          </div>
          <span style={{ flex: 1 }} />
          <button className="tbtn" onClick={() => { setState({ pianoChannel: ch.id, selectedChannel: ch.id }); openWindow('pianoRoll'); }}>{Icon.piano} Piano roll</button>
        </div>
        {ch.kind === 'multi' ? <MultiPanel ch={ch} /> : ch.kind === 'sampler' ? (
          <>
            <SampleView ch={ch} />
            <div className="panel">
              <div className="ptitle">Reproducción</div>
              <div className="krow">
                <Knob name="Ataque" label="ATT" value={sp.attack} min={0} max={2} def={0} fmt={secFmt} onChange={(v) => up((c) => { c.sampler.attack = v; })} />
                <Knob name="Release" label="REL" value={sp.release} min={0.005} max={3} def={0.05} log fmt={secFmt} onChange={(v) => up((c) => { c.sampler.release = v; })} />
                <Knob name="Inicio del sample" label="START" value={sp.startOffset} min={0} max={0.95} def={0} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => up((c) => { c.sampler.startOffset = v; })} />
                <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 2 }}>
                  <NumBox name="Nota raíz" value={sp.root} min={0} max={127} width={40} fmt={noteName} onChange={(v) => up((c) => { c.sampler.root = v; })} />
                  <span style={{ fontSize: 9, color: '#8d989f' }}>RAÍZ</span>
                </div>
                <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}><input type="checkbox" checked={sp.reverse} onChange={(e) => upH('Invertir sample', (c) => { c.sampler.reverse = e.target.checked; })} /> Reverse</label>
                <label style={{ display: 'flex', gap: 4, alignItems: 'center' }} title="Monofónico: una nota corta la anterior (útil para hats abiertos/cerrados)"><input type="checkbox" checked={sp.cut} onChange={(e) => upH('Cortar voces', (c) => { c.sampler.cut = e.target.checked; })} /> Cut itself</label>
              </div>
            </div>
          </>
        ) : (
          <>
            <div className="panel" style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="ptitle" style={{ margin: 0 }}>Preset</span>
              <select className="sel" onChange={(e) => { const pr = SYNTH_PRESETS[+e.target.value]; if (pr) upH(`Preset ${pr.name}`, (c) => { c.synth = structuredClone(pr.params); }); }} value="">
                <option value="">Cargar preset…</option>
                {SYNTH_PRESETS.map((p, i) => <option key={i} value={i}>{p.name}</option>)}
              </select>
            </div>
            <div className="panel">
              <div className="ptitle">Osciladores</div>
              {sy.osc.map((o, i) => {
                const so = (fn: (x: SynthOsc) => void) => up((c) => fn(c.synth.osc[i]));
                return (
                  <div key={i} className="krow" style={{ alignItems: 'center', marginBottom: 4 }}>
                    <span style={{ width: 34, color: '#ffbb6e', fontFamily: 'var(--mono)' }}>OSC {i + 1}</span>
                    <div className="wavesel">{WAVES.map((w) => <IBtn key={w.w} icon={w.icon} on={o.wave === w.w} title={w.w} onClick={() => upH('Forma de onda', (c) => { c.synth.osc[i].wave = w.w; })} />)}</div>
                    <Knob name={`OSC ${i + 1} nivel`} value={o.level} min={0} max={1} def={0.5} size={22} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => so((x) => { x.level = v; })} />
                    <Knob name={`OSC ${i + 1} grueso`} value={o.coarse} min={-24} max={24} def={0} bipolar size={22} fmt={(v) => `${Math.round(v)} st`} onChange={(v) => so((x) => { x.coarse = Math.round(v); })} />
                    <Knob name={`OSC ${i + 1} fino`} value={o.fine} min={-100} max={100} def={0} bipolar size={22} fmt={(v) => `${Math.round(v)} ct`} onChange={(v) => so((x) => { x.fine = v; })} />
                  </div>
                );
              })}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <div className="panel" style={{ flex: 1 }}>
                <div className="ptitle">Envolvente de amplitud</div>
                <div className="krow">
                  <Knob learn={`ch:${ch.id}:s:attack`} name="Ataque" label="A" value={sy.attack} min={0.001} max={4} def={0.005} log fmt={secFmt} onChange={(v) => up((c) => { c.synth.attack = v; })} />
                  <Knob learn={`ch:${ch.id}:s:decay`} name="Decaimiento" label="D" value={sy.decay} min={0.005} max={4} def={0.25} log fmt={secFmt} onChange={(v) => up((c) => { c.synth.decay = v; })} />
                  <Knob learn={`ch:${ch.id}:s:sustain`} name="Sostenido" label="S" value={sy.sustain} min={0} max={1} def={0.6} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => up((c) => { c.synth.sustain = v; })} />
                  <Knob learn={`ch:${ch.id}:s:release`} name="Release" label="R" value={sy.release} min={0.01} max={6} def={0.25} log fmt={secFmt} onChange={(v) => up((c) => { c.synth.release = v; })} />
                  <EnvDisplay a={sy.attack} d={sy.decay} s={sy.sustain} r={sy.release} />
                </div>
              </div>
              <div className="panel">
                <div className="ptitle">Filtro</div>
                <div className="krow">
                  <Knob name="Corte" label="CUT" value={sy.cutoff} min={40} max={18000} def={4000} log fmt={(v) => fmtParam({ key: '', label: '', min: 0, max: 0, def: 0, unit: 'Hz' }, v)} automation={`ch:${ch.id}:cutoff`} onChange={(v) => up((c) => { c.synth.cutoff = v; })} />
                  <Knob learn={`ch:${ch.id}:s:resonance`} name="Resonancia" label="RES" value={sy.resonance} min={0.1} max={20} def={1} log fmt={(v) => v.toFixed(2)} onChange={(v) => up((c) => { c.synth.resonance = v; })} />
                  <Knob learn={`ch:${ch.id}:s:filterEnv`} name="Envolvente de filtro" label="ENV" value={sy.filterEnv} min={0} max={1} def={0.3} fmt={(v) => `${Math.round(v * 100)}%`} onChange={(v) => up((c) => { c.synth.filterEnv = v; })} />
                  <Knob learn={`ch:${ch.id}:s:glide`} name="Portamento" label="GLIDE" value={sy.glide} min={0} max={0.5} def={0} fmt={secFmt} onChange={(v) => up((c) => { c.synth.glide = v; })} />
                </div>
              </div>
            </div>
          </>
        )}
        <MiniKeyboard chId={ch.id} />
      </div>
    </Window>
  );
}

// ---------------- Ventana de efecto ----------------
function FxDisplay({ track, slot }: { track: number; slot: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fx = useStore((s) => s.project.mixer[track]?.fx[slot]);
  useTicker(() => {
    const c = ref.current; if (!c || !fx) return;
    const W = (c.width = c.clientWidth), H = (c.height = c.clientHeight);
    const g = c.getContext('2d')!;
    g.fillStyle = '#151a1d'; g.fillRect(0, 0, W, H);
    const inst: any = engine.graph?.strip(track)?.fx[slot];
    if (fx.type === 'eq' || fx.type === 'filter') {
      const N = 200; const freqs = new Float32Array(N), mag = new Float32Array(N), ph = new Float32Array(N), tot = new Float32Array(N).fill(1);
      for (let i = 0; i < N; i++) freqs[i] = 20 * Math.pow(1000, i / (N - 1));
      const nodes: BiquadFilterNode[] = inst ? (fx.type === 'eq' ? [inst.low, inst.mid, inst.high] : [inst.f1, inst.f2]) : [];
      for (const n of nodes) { n.getFrequencyResponse(freqs, mag, ph); for (let i = 0; i < N; i++) tot[i] *= mag[i]; }
      g.strokeStyle = '#2a3237'; for (const f of [100, 1000, 10000]) { const x = (Math.log(f / 20) / Math.log(1000)) * W; g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
      g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
      g.strokeStyle = '#ffb46e'; g.lineWidth = 2; g.beginPath();
      for (let i = 0; i < N; i++) { const db = 20 * Math.log10(Math.max(1e-5, tot[i])); const y = H / 2 - (db / 24) * (H / 2); const x = (i / (N - 1)) * W; i ? g.lineTo(x, y) : g.moveTo(x, y); }
      g.stroke();
      if (!inst) { g.fillStyle = '#66717a'; g.fillText('Pulsa Play o toca una nota para activar el motor de audio', 8, 14); }
    } else if (fx.type === 'compressor') {
      const red = inst?.comp?.reduction ?? 0;
      g.fillStyle = '#2a3237'; g.fillRect(10, H / 2 - 8, W - 20, 16);
      g.fillStyle = '#e2544d'; g.fillRect(W - 10 - (Math.min(24, -red) / 24) * (W - 20), H / 2 - 8, (Math.min(24, -red) / 24) * (W - 20), 16);
      g.fillStyle = '#c7d0d7'; g.font = '11px sans-serif'; g.fillText(`Reducción de ganancia: ${red.toFixed(1)} dB`, 12, H / 2 - 14);
    } else if (fx.type === 'distortion') {
      const curve: Float32Array | null = inst?.shaper?.curve ?? null;
      g.strokeStyle = '#2a3237'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.moveTo(W / 2, 0); g.lineTo(W / 2, H); g.stroke();
      if (curve) { g.strokeStyle = '#ffb46e'; g.lineWidth = 2; g.beginPath(); for (let x = 0; x < W; x++) { const v = curve[Math.floor((x / W) * curve.length)]; const y = H / 2 - v * (H / 2 - 4); x ? g.lineTo(x, y) : g.moveTo(x, y); } g.stroke(); }
    } else {
      // reverb / delay: medidor de salida de la pista
      const s = engine.graph?.strip(track); const [l, r] = s ? s.readMeter() : [0, 0];
      g.fillStyle = '#6cc644'; g.fillRect(10, 16, (W - 20) * Math.min(1, l), 10); g.fillRect(10, 34, (W - 20) * Math.min(1, r), 10);
      g.fillStyle = '#8d989f'; g.font = '10px sans-serif'; g.fillText('Salida de la pista (L/R)', 10, 60);
      if (fx.type === 'delay') { const bpm = getState().project.bpm; const div = [1 / 8, 1 / 4, 1 / 3, 1 / 2, 3 / 4, 1, 2, 4][Math.round(fx.params.time)]; g.fillText(`Tiempo: ${Math.round((60 / bpm) * div * 1000)} ms a ${bpm} BPM`, W / 2, 60); }
    }
  }, [fx, track, slot]);
  return <canvas ref={ref} className="fxdisplay" style={{ width: '100%' }} />;
}

export function FxWindow({ id }: { id: string }) {
  const [, t, s] = id.split(':');
  const track = +t, slot = +s;
  const fx = useStore((st) => st.project.mixer[track]?.fx[slot]);
  const tname = useStore((st) => st.project.mixer[track]?.name);
  if (!fx) return <Window id={id} title="Slot vacío" plugin><div className="plugin">Este efecto se ha quitado.</div></Window>;
  const def = FX_DEFS[fx.type];
  return (
    <Window id={id} plugin icon={Icon.gear} minW={360} minH={200}
      title={<>{def.name} <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {tname} · slot {slot + 1}</span></>}
      titleExtra={<button className={`minibtn ${fx.enabled ? 'on' : ''}`} onPointerDown={(e) => e.stopPropagation()} title="Activar / bypass" onClick={() => mutate('Bypass', (d) => { const f = d.mixer[track].fx[slot]!; f.enabled = !f.enabled; })}>{fx.enabled ? 'ON' : 'OFF'}</button>}>
      <div className="plugin">
        <FxDisplay track={track} slot={slot} />
        <div className="panel">
          <div className="krow">
            {def.params.map((ps) => (
              <Knob key={ps.key} name={ps.label} label={ps.label.toUpperCase()} value={fx.params[ps.key] ?? ps.def} min={ps.min} max={ps.max} def={ps.def} log={ps.log} options={ps.options}
                bipolar={ps.min < 0 && ps.max > 0} fmt={(v) => fmtParam(ps, v)} size={34} automation={`fx:${track}:${slot}:${ps.key}`}
                onChange={(v) => mutateSilent((d) => { const f = d.mixer[track].fx[slot]; if (f) f.params[ps.key] = ps.options ? Math.round(v) : v; })} />
            ))}
            <div style={{ width: 1, alignSelf: 'stretch', background: '#1c2124' }} />
            <Knob name="Mezcla (dry/wet)" label="MIX" value={fx.mix} min={0} max={1} def={1} size={34} fmt={(v) => `${Math.round(v * 100)}% wet`} automation={`fx:${track}:${slot}:mix`}
              onChange={(v) => mutateSilent((d) => { const f = d.mixer[track].fx[slot]; if (f) f.mix = v; })} color="#63a4e0" />
          </div>
        </div>
      </div>
    </Window>
  );
}

// ---------------- Editor de automatización ----------------
export function AutomationWindow({ id }: { id: string }) {
  const autoId = id.slice(5);
  const a = useStore((s) => s.project.automations.find((x) => x.id === autoId));
  const p = useStore((s) => s.project);
  const ref = useRef<HTMLDivElement>(null);
  const [, force] = useState(0);
  useEffect(() => { const ro = new ResizeObserver(() => force((x) => x + 1)); if (ref.current) ro.observe(ref.current); return () => ro.disconnect(); }, []);
  if (!a) return <Window id={id} title="Automatización eliminada" plugin><div className="plugin">Esta automatización ya no existe.</div></Window>;
  const info = resolveTarget(p, a.target);
  const clips = p.clips.filter((c) => c.autoId === a.id);
  const len = Math.max(barTicks(p) * 4, ...clips.map((c) => c.length + c.offset), ...a.points.map((x) => x.t));
  const W = ref.current?.clientWidth ?? 600, H = ref.current?.clientHeight ?? 180;
  const pad = 8;
  const X = (t: number) => pad + (t / len) * (W - pad * 2), Y = (v: number) => pad + (1 - v) * (H - pad * 2);
  const fromXY = (cx: number, cy: number) => {
    const r = ref.current!.getBoundingClientRect();
    const g = snapTicks(getState().plSnap === 'bar' ? 'step' : getState().plSnap, p);
    return { t: Math.max(0, Math.min(len, snapRound(((cx - r.left - pad) / (W - pad * 2)) * len, g))), v: Math.max(0, Math.min(1, 1 - (cy - r.top - pad) / (H - pad * 2))) };
  };
  const setPts = (fn: (pts: { t: number; v: number }[]) => void) => mutateSilent((d) => { const x = d.automations.find((k) => k.id === autoId)!; fn(x.points); x.points.sort((m, n) => m.t - n.t); });
  const down = (e: React.PointerEvent, idx?: number) => {
    e.stopPropagation();
    if (e.button === 2) { if (idx != null && a.points.length > 1) { checkpoint('Borrar punto'); setPts((pts) => pts.splice(idx, 1)); } return; }
    checkpoint(idx == null ? 'Añadir punto' : 'Mover punto');
    let i = idx;
    if (i == null) { const q = fromXY(e.clientX, e.clientY); setPts((pts) => pts.push(q)); i = getState().project.automations.find((k) => k.id === autoId)!.points.findIndex((x) => x.t === q.t && x.v === q.v); }
    let cur = getState().project.automations.find((k) => k.id === autoId)!.points[i];
    startDrag(e, (_dx, _dy, ev) => {
      const q = fromXY(ev.clientX, ev.clientY);
      setPts((pts) => { const k = pts.findIndex((x) => x.t === cur.t && x.v === cur.v); if (k >= 0) { pts[k] = q; cur = q; } });
      if (info) hint(`${info.label}: ${fmtParam(info.spec, valOf(info.spec, q.v))}`);
    });
  };
  return (
    <Window id={id} plugin icon={Icon.wave} minW={420} minH={200} title={<>Automatización · <span style={{ color: '#ffd2a4' }}>{a.name}</span></>}>
      <div className="toolbar">
        <span className="lbl">Destino: {info?.label ?? a.target}</span>
        <span style={{ flex: 1 }} />
        <button className="tbtn" onClick={(e) => showMenu(e, [
          { label: 'Rampa ascendente', action: () => mutate('Forma', (d) => { d.automations.find((k) => k.id === autoId)!.points = [{ t: 0, v: 0 }, { t: len, v: 1 }]; }) },
          { label: 'Rampa descendente', action: () => mutate('Forma', (d) => { d.automations.find((k) => k.id === autoId)!.points = [{ t: 0, v: 1 }, { t: len, v: 0 }]; }) },
          { label: 'LFO (seno, 1 ciclo por compás)', action: () => mutate('Forma', (d) => { const b = barTicks(d); const pts = []; for (let t = 0; t <= len; t += b / 8) pts.push({ t, v: 0.5 + 0.45 * Math.sin((t / b) * Math.PI * 2) }); d.automations.find((k) => k.id === autoId)!.points = pts; }) },
          { label: 'Plana (valor actual)', action: () => mutate('Forma', (d) => { const v = a.points[0]?.v ?? 0.5; d.automations.find((k) => k.id === autoId)!.points = [{ t: 0, v }, { t: len, v }]; }) },
        ])}>Formas ▾</button>
        <button className="tbtn" onClick={() => mutate('Eliminar automatización', (d) => { d.automations = d.automations.filter((k) => k.id !== autoId); d.clips = d.clips.filter((c) => c.autoId !== autoId); })}>Eliminar</button>
      </div>
      <div ref={ref} style={{ flex: 1, position: 'relative', background: '#1b2023', margin: 6, borderRadius: 3, border: '1px solid #0e1113', cursor: 'crosshair' }}
        onPointerDown={(e) => down(e)} onContextMenu={(e) => e.preventDefault()} onMouseEnter={() => hint('Clic: añadir punto · arrastrar: mover · clic der. sobre un punto: borrar')}>
        <svg width={W} height={H} style={{ position: 'absolute', inset: 0 }}>
          {Array.from({ length: Math.ceil(len / barTicks(p)) + 1 }, (_, b) => <line key={b} x1={X(b * barTicks(p))} x2={X(b * barTicks(p))} y1={0} y2={H} stroke="#2a3136" />)}
          <polyline points={a.points.map((pt) => `${X(pt.t)},${Y(pt.v)}`).join(' ')} fill="none" stroke="#e8b45e" strokeWidth={2} />
          {a.points.map((pt, i) => <circle key={i} cx={X(pt.t)} cy={Y(pt.v)} r={5} fill="#ffd08a" stroke="#3b2a10" style={{ cursor: 'move' }} onPointerDown={(e) => down(e as any, i)} />)}
        </svg>
      </div>
    </Window>
  );
}
