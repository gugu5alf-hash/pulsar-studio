import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { closeMenu, useDialog, type MenuItem } from '../dialog';
import { useStore } from '../../state/store';

function MenuList({ items, x, y, depth = 0 }: { items: MenuItem[]; x: number; y: number; depth?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ x, y });
  const [sub, setSub] = useState<{ i: number; x: number; y: number } | null>(null);
  useLayoutEffect(() => {
    const el = ref.current!;
    const r = el.getBoundingClientRect();
    let nx = x, ny = y;
    if (nx + r.width > window.innerWidth - 4) nx = depth ? x - r.width - (ref.current!.parentElement ? 190 : 0) : window.innerWidth - r.width - 4;
    if (ny + r.height > window.innerHeight - 4) ny = Math.max(4, window.innerHeight - r.height - 4);
    setPos({ x: Math.max(2, nx), y: ny });
  }, [x, y, depth]);
  return (
    <div className="ctxmenu" ref={ref} style={{ left: pos.x, top: pos.y }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => it.separator ? <div key={i} className="sepr" /> : (
        <div key={i} className={`mi ${it.disabled ? 'dis' : ''}`}
          onMouseEnter={(e) => { if (it.submenu) { const r = (e.currentTarget as HTMLElement).getBoundingClientRect(); setSub({ i, x: r.right - 2, y: r.top - 3 }); } else setSub(null); }}
          onClick={() => { if (it.disabled || it.submenu) return; closeMenu(); it.action?.(); }}>
          {it.checked && <span className="chk">✓</span>}
          {it.color && <span style={{ width: 10, height: 10, borderRadius: 2, background: it.color, border: '1px solid #0006' }} />}
          <span>{it.label}</span>
          {it.shortcut && <span className="sc">{it.shortcut}</span>}
          {it.submenu && <span className="arrow">▶</span>}
        </div>
      ))}
      {sub && items[sub.i]?.submenu && <MenuList items={items[sub.i].submenu!} x={sub.x} y={sub.y} depth={depth + 1} />}
    </div>
  );
}

export function ContextMenuHost() {
  const menu = useDialog((s) => s.menu);
  useEffect(() => {
    if (!menu) return;
    const close = () => closeMenu();
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') closeMenu(); };
    setTimeout(() => { window.addEventListener('pointerdown', close); window.addEventListener('keydown', key); window.addEventListener('blur', close); }, 0);
    return () => { window.removeEventListener('pointerdown', close); window.removeEventListener('keydown', key); window.removeEventListener('blur', close); };
  }, [menu]);
  if (!menu) return null;
  return <MenuList items={menu.items} x={menu.x} y={menu.y} />;
}

export function PromptHost() {
  const prompt = useDialog((s) => s.prompt);
  const confirm = useDialog((s) => s.confirm);
  const [val, setVal] = useState('');
  const inp = useRef<HTMLInputElement>(null);
  useEffect(() => { if (prompt) { setVal(prompt.value); setTimeout(() => { inp.current?.focus(); inp.current?.select(); }, 0); } }, [prompt]);
  if (prompt) {
    const done = (v: string | null) => { prompt.resolve(v); useDialog.setState({ prompt: null }); };
    return (
      <div className="modal-back" onPointerDown={() => done(null)}>
        <div className="modal" onPointerDown={(e) => e.stopPropagation()}>
          <div className="mt">{prompt.title}</div>
          <div className="mb">
            <input ref={inp} type="text" value={val} onChange={(e) => setVal(e.target.value)}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') done(val.trim() || null); if (e.key === 'Escape') done(null); }} />
            <div className="mbtns"><button className="tbtn" onClick={() => done(null)}>Cancelar</button><button className="tbtn on" onClick={() => done(val.trim() || null)}>Aceptar</button></div>
          </div>
        </div>
      </div>
    );
  }
  if (confirm) {
    const done = (v: boolean) => { confirm.resolve(v); useDialog.setState({ confirm: null }); };
    return (
      <div className="modal-back" onPointerDown={() => done(false)}>
        <div className="modal" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => { if (e.key === 'Enter') done(true); }}>
          <div className="mt">{confirm.title}</div>
          <div className="mb">
            <div>{confirm.text}</div>
            <div className="mbtns"><button className="tbtn" onClick={() => done(false)}>Cancelar</button><button className="tbtn on" autoFocus onClick={() => done(true)}>Aceptar</button></div>
          </div>
        </div>
      </div>
    );
  }
  return null;
}

export function ToastHost() {
  const t = useStore((s) => s.toast);
  return t ? <div className="toast">{t}</div> : null;
}
