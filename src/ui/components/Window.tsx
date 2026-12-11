import type { ReactNode } from 'react';
import { closePlugin, closeWindow, focusWindow, setWindow, useStore, type WinId } from '../../state/store';
import { Icon } from './Icons';
import { startDrag } from './Controls';

export function Window(props: { id: WinId; title: ReactNode; icon?: ReactNode; children: ReactNode; minW?: number; minH?: number; plugin?: boolean; titleExtra?: ReactNode }) {
  const w = useStore((s) => s.windows[props.id]);
  const top = useStore((s) => s.zTop);
  if (!w || !w.open) return null;
  const minW = props.minW ?? 260, minH = props.minH ?? 140;
  const focused = w.z === top;

  const dragTitle = (e: React.PointerEvent) => {
    if (e.button !== 0 || w.max) return;
    focusWindow(props.id);
    const { x, y } = w;
    const ws = (e.currentTarget as HTMLElement).closest('.workspace') as HTMLElement;
    const W = ws.clientWidth, H = ws.clientHeight;
    startDrag(e, (dx, dy) => setWindow(props.id, { x: Math.max(-w.w + 80, Math.min(W - 60, x + dx)), y: Math.max(0, Math.min(H - 24, y + dy)) }));
  };
  const resize = (mode: 'r' | 'b' | 'rb' | 'l') => (e: React.PointerEvent) => {
    e.stopPropagation();
    if (w.max) return;
    focusWindow(props.id);
    const s = { ...w };
    startDrag(e, (dx, dy) => {
      const patch: any = {};
      if (mode.includes('r')) patch.w = Math.max(minW, s.w + dx);
      if (mode.includes('b')) patch.h = Math.max(minH, s.h + dy);
      if (mode === 'l') { const nw = Math.max(minW, s.w - dx); patch.w = nw; patch.x = s.x + (s.w - nw); }
      setWindow(props.id, patch);
    });
  };
  const close = () => (props.plugin ? closePlugin(props.id) : closeWindow(props.id));
  const style = w.max ? { left: 0, top: 0, right: 0, bottom: 0, zIndex: w.z } : { left: w.x, top: w.y, width: w.w, height: w.h, zIndex: w.z };
  return (
    <div className={`win ${focused ? 'focused' : ''}`} style={style} onPointerDownCapture={() => focusWindow(props.id)} data-win={props.id}>
      <div className="win-title" onPointerDown={dragTitle} onDoubleClick={() => setWindow(props.id, { max: !w.max })}>
        {props.icon && <span style={{ display: 'flex', width: 14, height: 14, color: '#f2c08a' }}>{props.icon}</span>}
        <span className="grow">{props.title}</span>
        {props.titleExtra}
        <span className="wbtn" title="Minimizar (cerrar ventana)" onPointerDown={(e) => e.stopPropagation()} onClick={close}>{Icon.min}</span>
        <span className="wbtn" title={w.max ? 'Restaurar' : 'Maximizar'} onPointerDown={(e) => e.stopPropagation()} onClick={() => setWindow(props.id, { max: !w.max })}>{Icon.max}</span>
        <span className="wbtn close" title="Cerrar" onPointerDown={(e) => e.stopPropagation()} onClick={close}>{Icon.close}</span>
      </div>
      <div className="win-body">{props.children}</div>
      {!w.max && <>
        <div className="win-edge-r" onPointerDown={resize('r')} />
        <div className="win-edge-b" onPointerDown={resize('b')} />
        <div className="win-edge-l" onPointerDown={resize('l')} />
        <div className="win-resize" onPointerDown={resize('rb')} />
      </>}
    </div>
  );
}
