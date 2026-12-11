import { create } from 'zustand';

export interface MenuItem {
  label?: string;
  action?: () => void;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
  submenu?: MenuItem[];
  separator?: boolean;
  color?: string;
}

interface DialogState {
  menu: { x: number; y: number; items: MenuItem[] } | null;
  prompt: { title: string; value: string; resolve: (v: string | null) => void } | null;
  confirm: { title: string; text: string; resolve: (v: boolean) => void } | null;
}

export const useDialog = create<DialogState>(() => ({ menu: null, prompt: null, confirm: null }));

export function showMenu(e: { clientX: number; clientY: number } | { x: number; y: number }, items: MenuItem[]) {
  const x = 'clientX' in e ? e.clientX : e.x;
  const y = 'clientY' in e ? e.clientY : e.y;
  useDialog.setState({ menu: { x, y, items } });
}
export const closeMenu = () => useDialog.setState({ menu: null });

export function askText(title: string, value = ''): Promise<string | null> {
  return new Promise((resolve) => useDialog.setState({ prompt: { title, value, resolve } }));
}
export function askConfirm(title: string, text: string): Promise<boolean> {
  return new Promise((resolve) => useDialog.setState({ confirm: { title, text, resolve } }));
}
