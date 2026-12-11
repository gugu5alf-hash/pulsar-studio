// Propiedades de un clip de audio: time-stretch (phase vocoder) o resample, tono y ajuste al tempo.
import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useStore, getState, mutate, hint, openWindow } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { getSample } from '../../audio/samples';
import { engine } from '../../audio/engine';
import { bpmAt, tickAfterSeconds, secondsBetween } from '../../audio/tempo';
import { effectiveStretch, ensureStretch, derivedKey, onStretchReady, stretchBusy, guessSampleBpm } from '../../audio/stretch';
import type React from 'react';
import { PPQ, type Clip, type ClipStretch, type Project } from '../../state/types';

export const useClipEdit = create<{ clipId: string | null }>(() => ({ clipId: null }));
export function openClipProps(clipId: string) { useClipEdit.setState({ clipId }); openWindow('clipProps'); }

/** Aplica parámetros de stretch a un clip y ajusta su longitud al contenido resultante. */
export function applyStretch(clipId: string, st: ClipStretch | undefined, label = 'Time-stretch') {
  mutate(label, (d) => {
    const c = d.clips.find((x) => x.id === clipId);
    if (!c || c.kind !== 'audio') return;
    const oldEff = effectiveStretch(c, d)?.ratio ?? 1;
    if (st) c.stretch = st; else delete c.stretch;
    const eff = effectiveStretch(c, d)?.ratio ?? 1;
    const smp = getSample(c.sampleId);
    if (!smp) return;
    // el offset (inicio dentro del sample) se mantiene en proporción
    c.offset = Math.round((c.offset * eff) / oldEff);
    const offSec = (c.offset * 60) / (PPQ * bpmAt(d, c.start));
    const contentSec = Math.max(0.01, smp.buffer.duration * eff - offSec);
    c.length = Math.max(PPQ / 4, Math.round(tickAfterSeconds(d, c.start, contentSec) - c.start));
  });
}

const fmt = (v: number, n = 2) => (Math.round(v * 10 ** n) / 10 ** n).toString();

export function ClipPropsWindow() {
  const clipId = useClipEdit((s) => s.clipId);
  const p = useStore((s) => s.project);
  const clip = p.clips.find((c) => c.id === clipId && c.kind === 'audio');
  const [busy, setBusy] = useState(stretchBusy());
  useEffect(() => onStretchReady(() => setBusy(stretchBusy())), []);
  return (
    <Window id="clipProps" title="Propiedades del clip de audio" icon={Icon.wave} minW={420} minH={300}>
      {clip ? <Body clip={clip} p={p} busy={busy} setBusy={setBusy} /> : <div className="form"><span className="lbl">Elige un clip de audio en el Playlist (clic derecho en su título › Propiedades / time-stretch…).</span></div>}
    </Window>
  );
}

function Body({ clip, p, busy, setBusy }: { clip: Clip; p: Project; busy: boolean; setBusy: (b: boolean) => void }) {
  const smp = getSample(clip.sampleId);
  const dur = smp?.buffer.duration ?? 0;
  const st = clip.stretch;
  const eff = effectiveStretch(clip, p);
  const ratio = eff?.ratio ?? 1;
  const mode: 'none' | 'resample' | 'stretch' = st ? st.mode : 'none';
  const bpmHere = bpmAt(p, clip.start);
  const [bpmIn, setBpmIn] = useState(String(st?.sampleBpm ?? guessSampleBpm(dur || 1, bpmHere)));
  useEffect(() => { setBpmIn(String(st?.sampleBpm ?? guessSampleBpm(dur || 1, bpmHere))); }, [clip.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (patch: Partial<ClipStretch> | null, label?: string) => {
    if (patch === null) { applyStretch(clip.id, undefined, 'Quitar time-stretch'); return; }
    const base: ClipStretch = st ?? { mode: 'stretch', ratio: 1, pitch: 0 };
    const next = { ...base, ...patch };
    if (next.mode === 'resample') next.pitch = 0;
    applyStretch(clip.id, next, label);
    if (next.mode === 'stretch') setBusy(true); // el cálculo lo lanza main.tsx (con retardo) y avisa con onStretchReady
  };
  // campos numéricos: se aplican al pulsar Enter o al salir del campo (una sola entrada en el historial)
  const numProps = (cur: string, apply: (v: number) => void) => ({
    key: `${clip.id}:${cur}`, defaultValue: cur,
    onBlur: (e: React.FocusEvent<HTMLInputElement>) => { const v = parseFloat(e.target.value); if (isFinite(v) && e.target.value !== cur) apply(v); },
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') { (e.target as HTMLInputElement).value = cur; (e.target as HTMLInputElement).blur(); } },
  });

  const preview = async () => {
    if (!clip.sampleId) return;
    const e = effectiveStretch(clip, getState().project);
    if (!e || (e.mode === 'stretch' && Math.abs(e.ratio - 1) < 1e-5 && !e.pitch)) { engine.previewSample(clip.sampleId); return; }
    if (e.mode === 'resample') { engine.previewSample(clip.sampleId, 1 / e.ratio, 10); return; }
    setBusy(true);
    await ensureStretch(clip.sampleId, e);
    setBusy(stretchBusy());
    engine.previewSample(derivedKey(clip.sampleId, e), 1, 10);
  };

  const clipSec = secondsBetween(p, clip.start, clip.start + clip.length);
  const resamplePitch = -12 * Math.log2(ratio);
  const synced = !!st?.sampleBpm;

  return (
    <div className="form clipprops" style={{ gridTemplateColumns: '150px 1fr', alignContent: 'start' }}>
      <label>Sample</label>
      <span>{smp?.name ?? '—'} · {fmt(dur)} s · {smp?.buffer.numberOfChannels === 1 ? 'mono' : 'estéreo'} · {smp?.buffer.sampleRate} Hz</span>

      <label>Modo</label>
      <select className="sel" value={mode} onChange={(e) => {
        const m = e.target.value as 'none' | 'resample' | 'stretch';
        if (m === 'none') set(null); else set({ mode: m }, m === 'stretch' ? 'Modo time-stretch' : 'Modo resample');
      }}>
        <option value="none">Sin estirar (velocidad original)</option>
        <option value="resample">Resample: velocidad (cambia duración y tono a la vez)</option>
        <option value="stretch">Time-stretch: phase vocoder (duración y tono independientes)</option>
      </select>

      <label>Duración</label>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <input className="num" type="number" step={1} min={10} max={800} disabled={mode === 'none' || synced}
          {...numProps(fmt(ratio * 100, 2), (v) => { if (v >= 10 && v <= 800) set({ ratio: v / 100 }, 'Duración de time-stretch'); else hint('Duración: entre 10 % y 800 %'); })} />
        <span>% → {fmt(dur * ratio)} s</span>
        <button className="tbtn" disabled={mode === 'none' || synced} title="La duración del contenido pasa a ser la del clip tal como está en el Playlist"
          onClick={() => set({ ratio: Math.max(0.1, Math.min(8, clipSec / Math.max(0.01, dur))) }, 'Ajustar al clip')}>Ajustar al largo del clip ({fmt(clipSec)} s)</button>
      </span>

      <label>Tono</label>
      {mode === 'stretch' ? (
        <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
          <input className="num" type="number" step={1} min={-24} max={24}
            {...numProps(fmt(st?.pitch ?? 0, 2), (v) => { if (v >= -24 && v <= 24) set({ pitch: v }, 'Tono del clip'); else hint('Tono: entre -24 y +24 semitonos'); })} />
          <span>semitonos (decimales = cents) · independiente de la duración</span>
        </span>
      ) : <span className="lbl">{mode === 'resample' ? `${resamplePitch >= 0 ? '+' : ''}${fmt(resamplePitch)} semitonos (consecuencia de la velocidad)` : 'original'}</span>}

      <label>Seguir el tempo</label>
      <span style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
        <input type="checkbox" checked={synced} disabled={mode === 'none'} onChange={(e) => {
          const b = parseFloat(bpmIn);
          if (e.target.checked && b > 20) set({ sampleBpm: b }, 'Sincronizar al tempo'); else set({ sampleBpm: undefined, ratio }, 'Dejar de sincronizar');
        }} />
        <span>BPM original del sample</span>
        <input className="num" type="text" value={bpmIn} onChange={(e) => setBpmIn(e.target.value)}
          onBlur={() => { const b = parseFloat(bpmIn); if (synced && b > 20) set({ sampleBpm: b }, 'BPM del sample'); }}
          onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
        <button className="tbtn" title="Supone que el sample dura un número entero de compases" onClick={() => setBpmIn(String(guessSampleBpm(dur || 1, bpmHere)))}>Estimar</button>
        <span className="lbl">tempo del proyecto aquí: {fmt(bpmHere)} BPM{synced ? ` → ${fmt(ratio * 100)} %` : ''}</span>
      </span>

      <span />
      <span style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
        <button className="tbtn on" onClick={preview}>▶ Previsualizar</button>
        <button className="tbtn" onClick={() => engine.stopPreview()}>■</button>
        <button className="tbtn" disabled={mode === 'none'} onClick={() => set(null)}>Restablecer</button>
        <span className="lbl">{busy ? 'Procesando time-stretch…' : mode === 'stretch' ? 'Listo (se guarda con el proyecto; el audio se recalcula al abrirlo)' : ''}</span>
      </span>
      <span />
      <span className="lbl" onMouseEnter={() => hint('Ctrl+arrastrar el borde derecho de un clip de audio en el Playlist lo estira')}>
        Atajo: Ctrl+arrastrar el borde derecho del clip en el Playlist estira el audio (usa el modo elegido; time-stretch por defecto).
      </span>
    </div>
  );
}
