import type { CSSProperties } from 'react';
import type { AbsenceStatus, DeployStatus, PlanningStream, Severity } from '../../shared/index.js';

// Colour per code. Class strings are written out whole so Tailwind's scanner finds them.

export const ABSENCE_CLASS: Record<AbsenceStatus, string> = {
  confirmed: 'bg-sky-500 text-white',
  preliminary: 'bg-sky-100 text-sky-900 ring-1 ring-inset ring-sky-300',
  half_day: 'bg-sky-400 text-white',
  parental_leave: 'bg-violet-500 text-white',
  other_leave: 'bg-slate-400 text-white',
};

/** Preliminary is hatched and a half day half-filled, so neither reads as a whole confirmed day. */
export const ABSENCE_STYLE: Partial<Record<AbsenceStatus, CSSProperties>> = {
  preliminary: {
    backgroundImage:
      'repeating-linear-gradient(135deg, rgba(14,165,233,0.28) 0 3px, transparent 3px 6px)',
  },
  half_day: {
    backgroundImage: 'linear-gradient(to top, transparent 50%, rgba(255,255,255,0.88) 50%)',
  },
};

export const DEPLOY_CLASS: Record<DeployStatus, string> = {
  deploy: 'bg-emerald-600 text-white shadow-2xs',
  bugfix_only: 'bg-amber-100 text-amber-900 ring-1 ring-inset ring-amber-400',
  no_deploy: 'bg-slate-100 text-slate-600 ring-1 ring-inset ring-slate-300',
  freeze: 'bg-indigo-100 text-indigo-900 ring-1 ring-inset ring-indigo-300',
};

export const STREAM_CLASS: Record<PlanningStream, string> = {
  impacting_event: 'bg-amber-50/95 border-amber-300 text-amber-950',
  release: 'bg-purple-50/95 border-purple-300 text-purple-950',
  freeze_window: 'bg-indigo-50/95 border-indigo-300 text-indigo-950',
  demo: 'bg-teal-50/95 border-teal-300 text-teal-950',
  hr: 'bg-rose-50/95 border-rose-300 text-rose-950',
  ceremony: 'bg-emerald-50/95 border-emerald-300 text-emerald-950',
};

export const SEVERITY_CLASS: Record<Severity, string> = {
  error: 'bg-red-600 text-white',
  warning: 'bg-amber-400 text-amber-950',
  info: 'bg-sky-100 text-sky-900',
};

export const SEVERITY_PILL_CLASS: Record<Severity, string> = {
  error: 'bg-red-50 text-red-800 ring-1 ring-inset ring-red-400 font-semibold',
  warning: 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-400 font-semibold',
  info: 'bg-sky-50 text-sky-900 ring-1 ring-inset ring-sky-300 font-medium',
};

export const SEVERITY_RING: Record<Severity, string> = {
  error: 'ring-2 ring-inset ring-red-500',
  warning: 'ring-2 ring-inset ring-amber-500',
  info: 'ring-1 ring-inset ring-sky-400',
};

const SEVERITY_ORDER: Record<Severity, number> = { error: 0, warning: 1, info: 2 };

export function worstSeverity(severities: Iterable<Severity>): Severity | null {
  let worst: Severity | null = null;
  for (const s of severities) if (worst === null || SEVERITY_ORDER[s] < SEVERITY_ORDER[worst]) worst = s;
  return worst;
}

/**
 * Quiet-when-healthy neutral wash for an availability share 0..1 (work-planner:ADR-003):
 * 100 % availability returns an empty style (pure white), while partial absence applies a
 * whisper-soft cool-slate tint proportional to 1 - share. Never compares against capacity floors.
 */
export function shareStyle(share: number): CSSProperties {
  const clamped = Math.max(0, Math.min(1, share));
  const absenceShare = 1 - clamped;
  if (absenceShare <= 0.001) return {};
  const alpha = Number((0.04 + absenceShare * 0.22).toFixed(3));
  return { backgroundColor: `rgba(148, 163, 184, ${alpha})` };
}

const AVATAR_PALETTE = [
  'bg-sky-100 text-sky-800 ring-sky-200/80',
  'bg-violet-100 text-violet-800 ring-violet-200/80',
  'bg-emerald-100 text-emerald-800 ring-emerald-200/80',
  'bg-amber-100 text-amber-900 ring-amber-200/80',
  'bg-rose-100 text-rose-800 ring-rose-200/80',
  'bg-indigo-100 text-indigo-800 ring-indigo-200/80',
] as const;

export function personInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length >= 2) {
    return `${words[0]![0]!.toUpperCase()}${words[words.length - 1]![0]!.toUpperCase()}`;
  }
  return name
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase())
    .slice(0, 2)
    .join('');
}

export function personAvatarClass(name: string): string {
  let hash = 0;
  for (let i = 0; i < name.length; i += 1) {
    hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]!;
}
