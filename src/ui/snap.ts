import { STEP_TICKS, barTicks, beatTicks, type Project } from '../state/types';

export const SNAP_OPTIONS = [
  { key: 'none', label: '(ninguno)' },
  { key: '1/6step', label: '1/6 step' },
  { key: '1/4step', label: '1/4 step' },
  { key: '1/3step', label: '1/3 step' },
  { key: '1/2step', label: '1/2 step' },
  { key: 'step', label: 'Step' },
  { key: '1/3beat', label: '1/3 beat' },
  { key: '1/2beat', label: '1/2 beat' },
  { key: 'beat', label: 'Beat' },
  { key: 'bar', label: 'Bar' },
];

export function snapTicks(key: string, p: Pick<Project, 'timeSig'>): number {
  switch (key) {
    case 'none': return 1;
    case '1/6step': return STEP_TICKS / 6;
    case '1/4step': return STEP_TICKS / 4;
    case '1/3step': return STEP_TICKS / 3;
    case '1/2step': return STEP_TICKS / 2;
    case 'step': return STEP_TICKS;
    case '1/3beat': return beatTicks(p) / 3;
    case '1/2beat': return beatTicks(p) / 2;
    case 'beat': return beatTicks(p);
    case 'bar': return barTicks(p);
  }
  return STEP_TICKS;
}

export const snapFloor = (t: number, g: number) => Math.floor(t / g) * g;
export const snapRound = (t: number, g: number) => Math.round(t / g) * g;
