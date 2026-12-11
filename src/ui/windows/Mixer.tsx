import { useRef } from 'react';
import { useStore, getState, setState, mutate, mutateSilent, openPlugin, hint } from '../../state/store';
import { Window } from '../components/Window';
import { Icon } from '../components/Icons';
import { Fader, Knob } from '../components/Controls';
import { fmtDb, fmtPan, PALETTE, gainToDb } from '../../util/misc';
import type { MixerTrack } from '../../state/types';
import { engine } from '../../audio/engine';
import { useTicker } from '../ticker';
import { FX_DEFS, FX_TYPES } from '../../audio/fxdefs';
import { nativeFxMenu } from './NativePlugins';
import { FX_PRESETS } from '../../state/fxpresets';
import { addMixerTrack, applyFxPreset, setFxSlot, toggleRoute, createAutomation } from '../../state/actions';
import { showMenu, askText, type MenuItem } from '../dialog';
import { getDrag, endDrag } from '../dnd';

const peaks = new Map<number, { l: number; r: number; hl: number; hr: number; ht: number }>();

function Strip({ mt, selected, routedFromSel, selId }: { mt: MixerTrack; selected: boolean; routedFromSel: boolean; selId: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const clipRef = useRef<HTMLDivElement>(null);
  const inputCount = useStore((s) => s.project.channels.filter((c) => c.mixerTrack === mt.id).length);
  useTicker(() => {
    const el = ref.current; if (!el) return;
    const strip = engine.graph?.strip(mt.id);
    let [l, r] = strip ? strip.readMeter() : [0, 0];
    const pk = peaks.get(mt.id) ?? { l: 0, r: 0, hl: 0, hr: 0, ht: 0 };
    pk.l = Math.max(l, pk.l * 0.86); pk.r = Math.max(r, pk.r * 0.86);
    const now = performance.now();
    if (l >= pk.hl || r >= pk.hr || now - pk.ht > 1200) { pk.hl = Math.max(l, now - pk.ht > 1200 ? 0 : pk.hl); pk.hr = Math.max(r, now - pk.ht > 1200 ? 0 : pk.hr); pk.ht = now; }
    peaks.set(mt.id, pk);
    const toH = (v: number) => Math.max(0, Math.min(1, (gainToDb(v) + 60) / 66)) * 100;
    const fills = el.querySelectorAll<HTMLDivElement>('.fill');
    const pks = el.querySelectorAll<HTMLDivElement>('.pk');
    if (fills[0]) fills[0].style.height = toH(pk.l) + '%';
    if (fills[1]) fills[1].style.height = toH(pk.r) + '%';
    if (pks[0]) pks[0].style.bottom = toH(pk.hl) + '%';
    if (pks[1]) pks[1].style.bottom = toH(pk.hr) + '%';
    if (clipRef.current) clipRef.current.classList.toggle('on', !!strip?.clip);
  });
  const isMaster = mt.id === 0;
  const upd = (fn: (m: MixerTrack) => void) => mutateSilent((d) => fn(d.mixer[mt.id]));
  const menu = (e: React.MouseEvent) => {
    e.preventDefault();
    const items: MenuItem[] = [
      { label: mt.name, disabled: true }, { separator: true },
      { label: 'Renombrar…', shortcut: 'F2', action: async () => { const n = await askText('Nombre de la pista', mt.name); if (n) mutate('Renombrar pista de mixer', (d) => { d.mixer[mt.id].name = n; }); } },
      { label: 'Color', submenu: PALETTE.map((c) => ({ label: c, color: c, action: () => mutate('Color', (d) => { d.mixer[mt.id].color = c; }) })) },
      { label: 'Automatizar volumen', action: () => createAutomation(`mx:${mt.id}:vol`) },
      { label: 'Automatizar paneo', action: () => createAutomation(`mx:${mt.id}:pan`) },
    ];
    if (!isMaster) items.push(
      { separator: true },
      { label: 'Enrutar solo a esta pista desde la seleccionada', disabled: selId === mt.id || selId === 0, action: () => mutate('Enrutar', (d) => { d.mixer[selId].routes = [mt.id]; }) },
      { label: 'Restablecer salida a Master', action: () => mutate('Enrutar', (d) => { d.mixer[mt.id].routes = [0]; }) },
    );
    showMenu(e, items);
  };
  return (
    <div className={`mx-strip ${isMaster ? 'master' : ''} ${selected ? 'sel' : ''}`} ref={ref}
      onPointerDown={() => setState({ selectedMixer: mt.id })} onContextMenu={menu}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { const d = getDrag(e); endDrag(); if (d?.kind === 'fxpreset') { setState({ selectedMixer: mt.id }); applyFxPreset(mt.id, FX_PRESETS[d.index]); } }}>
      <div className="mname" style={{ borderBottom: `2px solid ${mt.color}` }} onDoubleClick={async () => { const n = await askText('Nombre de la pista', mt.name); if (n) mutate('Renombrar pista de mixer', (d) => { d.mixer[mt.id].name = n; }); }}
        onMouseEnter={() => hint(`${mt.name}${inputCount ? ` · ${inputCount} canal(es) entrando` : ''} · salida → ${isMaster ? 'altavoces' : mt.routes.map((r) => (r === 0 ? 'Master' : r)).join(', ') || 'ninguna'}`)}>{mt.name}</div>
      <div className="mnum">{isMaster ? 'M' : mt.id}</div>
      <div style={{ display: 'flex', gap: 3 }}>
        <button className={`minibtn ${mt.mute ? '' : 'on'}`} title="Mute (activo = verde)" onClick={() => mutate('Mute', (d) => { d.mixer[mt.id].mute = !d.mixer[mt.id].mute; })}>●</button>
        {!isMaster && <button className={`minibtn solo ${mt.solo ? 'on' : ''}`} title="Solo" onClick={(e) => mutate('Solo', (d) => { const on = !d.mixer[mt.id].solo; if (!e.ctrlKey) d.mixer.forEach((m) => (m.solo = false)); d.mixer[mt.id].solo = on; })}>S</button>}
      </div>
      <Knob name={`${mt.name} paneo`} value={mt.pan} min={-1} max={1} def={0} bipolar size={24} fmt={fmtPan} automation={`mx:${mt.id}:pan`} onChange={(v) => upd((m) => { m.pan = v; })} />
      <Knob name={`${mt.name} ganancia de entrada`} value={mt.gain} min={0} max={2} def={1} size={18} fmt={fmtDb} color="#63a4e0" onChange={(v) => upd((m) => { m.gain = v; })} />
      <div ref={clipRef} className="clipled" title="Indicador de clipping (clic para reiniciar)" onClick={() => { const s = engine.graph?.strip(mt.id); if (s) s.clip = false; }} />
      <div className="fader-wrap">
        <div className="meters">
          <div className="meter"><div className="fill" /><div className="pk" /></div>
          <div className="meter"><div className="fill" /><div className="pk" /></div>
        </div>
        <Fader name={`${mt.name} volumen`} value={mt.vol} def={0.8} fmt={fmtDb} automation={`mx:${mt.id}:vol`} onChange={(v) => upd((m) => { m.vol = v; })} />
      </div>
      <div style={{ fontFamily: 'var(--mono)', fontSize: 9, color: '#aab4bb' }}>{fmtDb(mt.vol).replace(' dB', '')}</div>
      {!isMaster && selId !== mt.id ? (
        <div className={`route-btn ${routedFromSel ? 'on' : ''}`} title={`Enrutar la pista seleccionada a ${mt.name}`}
          onPointerDown={(e) => e.stopPropagation()} onClick={() => toggleRoute(selId, mt.id)} />
      ) : <div style={{ height: 10, fontSize: 8, color: '#8d979f' }}>{isMaster ? '' : '◆'}</div>}
    </div>
  );
}

function FxSlots({ mt }: { mt: MixerTrack }) {
  const plugins = useStore((s) => s.project.plugins);
  const pluginName = (ref?: string) => `⧉ ${plugins.find((x) => x.id === ref)?.name ?? 'Plugin'}`;
  const slotMenu = (e: React.MouseEvent, i: number) => {
    const slot = mt.fx[i];
    const items: MenuItem[] = [
      ...FX_TYPES.map((t) => ({ label: FX_DEFS[t].name, checked: slot?.type === t, action: () => setFxSlot(mt.id, i, t) })),
      { separator: true },
      ...nativeFxMenu(mt.id, i),
      { label: 'Presets', submenu: FX_PRESETS.map((p) => ({ label: p.name, action: () => applyFxPreset(mt.id, p, i) })) },
    ];
    if (slot) items.push({ separator: true },
      { label: 'Abrir ventana', action: () => openPlugin(`fx:${mt.id}:${i}`) },
      { label: slot.enabled ? 'Desactivar (bypass)' : 'Activar', action: () => mutate('Bypass', (d) => { const f = d.mixer[mt.id].fx[i]!; f.enabled = !f.enabled; }) },
      { label: 'Subir', disabled: i === 0, action: () => mutate('Mover efecto', (d) => { const a = d.mixer[mt.id].fx; [a[i - 1], a[i]] = [a[i], a[i - 1]]; }) },
      { label: 'Bajar', disabled: i === 7, action: () => mutate('Mover efecto', (d) => { const a = d.mixer[mt.id].fx; [a[i + 1], a[i]] = [a[i], a[i + 1]]; }) },
      { label: 'Automatizar mezcla (wet)', action: () => createAutomation(`fx:${mt.id}:${i}:mix`) },
      { label: 'Quitar', action: () => setFxSlot(mt.id, i, null) },
    );
    showMenu(e, items);
  };
  return (
    <>
      {mt.fx.map((slot, i) => (
        <div key={i} className="fxslot" onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => { e.stopPropagation(); const d = getDrag(e); endDrag(); if (d?.kind === 'fxpreset') applyFxPreset(mt.id, FX_PRESETS[d.index], i); }}>
          <span style={{ width: 12, color: '#7d8891', fontFamily: 'var(--mono)', fontSize: 9 }}>{i + 1}</span>
          <button className={`minibtn ${slot?.enabled ? 'on' : ''}`} disabled={!slot} title="Activar / bypass"
            onClick={() => slot && mutate('Bypass', (d) => { const f = d.mixer[mt.id].fx[i]!; f.enabled = !f.enabled; })}>●</button>
          <div className={`fxname ${slot ? '' : 'empty'}`} onClick={(e) => (slot ? openPlugin(`fx:${mt.id}:${i}`) : slotMenu(e, i))} onContextMenu={(e) => { e.preventDefault(); slotMenu(e, i); }}
            onMouseEnter={() => hint(slot ? `${FX_DEFS[slot.type].name} · clic: abrir · clic der.: cambiar / presets / quitar` : 'Slot vacío · clic para insertar un efecto · arrastra un preset del Browser')}>
            {slot ? (slot.type === 'plugin' ? pluginName(slot.pluginRef) : FX_DEFS[slot.type].name) : '(vacío)'}
          </div>
          {slot && <Knob name={`${FX_DEFS[slot.type].short} mezcla`} value={slot.mix} min={0} max={1} def={1} size={18} fmt={(v) => `${Math.round(v * 100)}% wet`} automation={`fx:${mt.id}:${i}:mix`}
            onChange={(v) => mutateSilent((d) => { d.mixer[mt.id].fx[i]!.mix = v; })} />}
        </div>
      ))}
    </>
  );
}

export function Mixer() {
  const mixer = useStore((s) => s.project.mixer);
  const sel = useStore((s) => s.selectedMixer);
  const channels = useStore((s) => s.project.channels);
  const selTrack = mixer[sel] ?? mixer[0];
  return (
    <Window id="mixer" title={<>Mixer <span style={{ color: '#9aa5ad', fontWeight: 400 }}>· {selTrack.name}</span></>} icon={Icon.mixer} minW={520} minH={300}>
      <div className="mixer">
        <div className="mx-strips" onWheel={(e) => { if (e.shiftKey) return; (e.currentTarget as HTMLElement).scrollLeft += e.deltaY; }}>
          {mixer.map((mt) => <Strip key={mt.id} mt={mt} selected={mt.id === sel} selId={sel} routedFromSel={selTrack.routes.includes(mt.id)} />)}
          <div style={{ display: 'flex', alignItems: 'center', padding: 6 }}>
            <button className="tbtn" title="Añadir pista de mixer" onClick={addMixerTrack}>{Icon.plus}</button>
          </div>
        </div>
        <div className="mx-side">
          <div className="shead" style={{ borderLeft: `3px solid ${selTrack.color}` }}>{selTrack.id === 0 ? 'Master' : `Insert ${selTrack.id}`} · {selTrack.name}</div>
          <FxSlots mt={selTrack} />
          <div className="shead" style={{ marginTop: 6 }}>Salida / enrutamiento</div>
          {selTrack.id === 0 ? <div style={{ padding: 8, color: '#8d989f' }}>Master → salida de audio</div> : (
            <div style={{ padding: '4px 8px', display: 'flex', flexDirection: 'column', gap: 2 }}>
              {mixer.filter((m) => m.id !== selTrack.id).map((m) => (
                <label key={m.id} style={{ display: 'flex', gap: 6, alignItems: 'center', color: selTrack.routes.includes(m.id) ? '#ffd2a4' : '#aab4bb' }}>
                  <input type="checkbox" checked={selTrack.routes.includes(m.id)} onChange={() => toggleRoute(selTrack.id, m.id)} />
                  {m.id === 0 ? 'Master' : `${m.id} · ${m.name}`}
                </label>
              ))}
            </div>
          )}
          <div className="shead" style={{ marginTop: 6 }}>Entradas</div>
          <div style={{ padding: '4px 8px', color: '#aab4bb' }}>
            {channels.filter((c) => c.mixerTrack === selTrack.id).map((c) => <div key={c.id}>▸ {c.name}</div>)}
            {mixer.filter((m) => m.routes.includes(selTrack.id)).map((m) => <div key={'m' + m.id}>◂ {m.name}</div>)}
            {!channels.some((c) => c.mixerTrack === selTrack.id) && !mixer.some((m) => m.routes.includes(selTrack.id)) && <div style={{ color: '#66717a' }}>(ninguna)</div>}
          </div>
        </div>
      </div>
    </Window>
  );
}

void getState;
