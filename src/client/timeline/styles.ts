import type { CSSProperties } from 'react';
import type { AbsenceStatus, DeployStatus, PlanningStream, Severity } from '../../shared/index.js';

// Colour per code. Class strings are written out whole so Tailwind's scanner finds them.

export const ABSENCE_CLASS: Record<AbsenceStatus, string> = {
  confirmed: 'bg-sky-600',
  preliminary: 'bg-sky-200',
  half_day: 'bg-sky-400',
  parental_leave: 'bg-violet-500',
  other_leave: 'bg-slate-500',
};

/** Preliminary is hatched and a half day half-filled, so neither reads as a whole confirmed day. */
export const ABSENCE_STYLE: Partial<Record<AbsenceStatus, CSSProperties>> = {
  preliminary: {
    backgroundImage:
      'repeating-linear-gradient(135deg, rgba(2,132,199,0.55) 0 3px, transparent 3px 6px)',
  },
  half_day: { backgroundImage: 'linear-gradient(to top, transparent 50%, white 50%)' },
};

export const DEPLOY_CLASS: Record<DeployStatus, string> = {
  deploy: 'bg-emerald-500 text-white',
  bugfix_only: 'bg-amber-300 text-amber-950',
  no_deploy: 'bg-slate-300 text-slate-700',
  freeze: 'bg-indigo-400 text-white',
};

export const STREAM_CLASS: Record<PlanningStream, string> = {
  impacting_event: 'bg-orange-200 border-orange-400 text-orange-950',
  release: 'bg-fuchsia-200 border-fuchsia-400 text-fuchsia-950',
  freeze_window: 'bg-indigo-100 border-indigo-400 text-indigo-950',
  demo: 'bg-teal-100 border-teal-400 text-teal-950',
  hr: 'bg-rose-100 border-rose-400 text-rose-950',
  ceremony: 'bg-lime-100 border-lime-500 text-lime-950',
};

export const SEVERITY_CLASS: Record<Severity, string> = {
  error: 'bg-red-600 text-white',
  warning: 'bg-amber-400 text-amber-950',
  info: 'bg-sky-200 text-sky-950',
};

export const SEVERITY_RING: Record<Severity, string> = {
  error: 'ring-2 ring-inset ring-red-600',
  warning: 'ring-2 ring-inset ring-amber-500',
  info: 'ring-1 ring-inset ring-sky-400',
};

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export function worstSeverity(severities: Iterable<Severity>): Severity | null {
  let worst: Severity | null = null;
  for (const s of severities) if (worst === null || SEVERITY_ORDER[s] < SEVERITY_ORDER[worst]) worst = s;
  return worst;
}

/** Neutral heat for a share 0..1: how full a cell is, not whether that is enough. */
export function shareStyle(share: number): CSSProperties {
  const clamped = Math.max(0, Math.min(1, share));
  return { backgroundColor: `rgba(100, 116, 139, ${0.08 + clamped * 0.42})` };
}
