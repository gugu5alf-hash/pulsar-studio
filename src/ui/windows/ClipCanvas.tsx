import { useEffect, useRef } from 'react';
import type { Clip, Project } from '../../state/types';
import { PPQ, STEP_TICKS } from '../../state/types';
import { patternLength } from '../../audio/sequence';
import { getPeaks, getSample } from '../../audio/samples';
import { bpmAt, ticksToSeconds } from '../../audio/tempo';
import { effectiveStretch } from '../../audio/stretch';

/** Dibuja el contenido de un clip (patrón, audio o automatización) en un canvas. */
export function ClipCanvas({ clip, p, w, h }: { clip: Clip; p: Project; w: number; h: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const pat = clip.kind === 'pattern' ? p.patterns.find((x) => x.id === clip.patternId) : undefined;
  const auto = clip.kind === 'automation' ? p.automations.find((x) => x.id === clip.autoId) : undefined;
  const W = Math.max(1, Math.min(4096, Math.round(w))), H = Math.max(1, Math.round(h));
  useEffect(() => {
    const c = ref.current; if (!c) return;
    c.width = W; c.height = H;
    const g = c.getContext('2d')!;
    g.clearRect(0, 0, W, H);
    const ppt = w / clip.length;
    if (pat) {
      const L = patternLength(p, pat);
      const rows = p.channels.filter((ch) => pat.steps[ch.id]?.some((s) => s.on) || pat.notes[ch.id]?.length);
      const allNotes = rows.flatMap((ch) => pat.notes[ch.id] ?? []);
      const hasNotes = allNotes.length > 0;
      const lo = hasNotes ? Math.min(...allNotes.map((n) => n.key)) : 0, hi = hasNotes ? Math.max(...allNotes.map((n) => n.key)) : 1;
      g.fillStyle = 'rgba(10,20,15,.75)';
      for (let base = -clip.offset; base < clip.length; base += L) {
        if (base + L < 0) continue;
        rows.forEach((ch, ri) => {
          const steps = pat.steps[ch.id] ?? [];
          const rowH = Math.max(1, (H - 2) / Math.max(1, rows.length));
          steps.slice(0, pat.length).forEach((s, i) => {
            if (!s.on) return;
            const x = (base + i * STEP_TICKS) * ppt;
            if (x < 0 || x > W) return;
            g.fillRect(x, 1 + ri * rowH, Math.max(1, STEP_TICKS * ppt - 1), Math.max(1, rowH - 1));
          });
          for (const n of pat.notes[ch.id] ?? []) {
            const x = (base + n.start) * ppt;
            if (x + n.len * ppt < 0 || x > W) continue;
            const y = hi === lo ? H / 2 : 2 + (1 - (n.key - lo) / (hi - lo)) * (H - 6);
            g.fillRect(x, y, Math.max(1, n.len * ppt - 1), 2);
          }
        });
        if (base > 0) { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(base * ppt, 0, 1, H); g.fillStyle = 'rgba(10,20,15,.75)'; }
      }
    } else if (clip.kind === 'audio' && clip.sampleId) {
      const s = getSample(clip.sampleId);
      const pk = getPeaks(clip.sampleId, 4096);
      if (s && pk) {
        // misma conversión que la reproducción (playback.ts): offset al tempo del inicio + mapa de tempo
        const dur = s.buffer.duration;
        const rate = 1 / (effectiveStretch(clip, p)?.ratio ?? 1);
        const offSec = (clip.offset * 60) / (PPQ * bpmAt(p, clip.start));
        const s0 = ticksToSeconds(p, clip.start);
        g.fillStyle = 'rgba(15,25,30,.8)';
        for (let x = 0; x < W; x++) {
          const pos = (offSec + ticksToSeconds(p, clip.start + x / ppt) - s0) * rate;
          if (pos >= dur) break;
          const b = Math.floor((pos / dur) * 4096);
          const mn = pk[b * 2], mx = pk[b * 2 + 1];
          g.fillRect(x, H / 2 - mx * H * 0.48, 1, Math.max(1, (mx - mn) * H * 0.48));
        }
      }
    } else if (auto) {
      g.strokeStyle = 'rgba(20,15,5,.9)'; g.lineWidth = 1.5; g.beginPath();
      auto.points.forEach((pt, i) => { const x = (pt.t - clip.offset) * ppt, y = 2 + (1 - pt.v) * (H - 4); i ? g.lineTo(x, y) : g.moveTo(x, y); });
      g.stroke();
      g.fillStyle = 'rgba(20,15,5,.9)';
      auto.points.forEach((pt) => { const x = (pt.t - clip.offset) * ppt, y = 2 + (1 - pt.v) * (H - 4); g.fillRect(x - 2, y - 2, 4, 4); });
    }
  }, [W, H, clip, pat, auto, p.channels, p.bpm, p.tempo, w]);
  return <canvas ref={ref} style={{ width: '100%', height: '100%', display: 'block' }} />;
}
