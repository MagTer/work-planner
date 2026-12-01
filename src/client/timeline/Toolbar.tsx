import { useEffect, useRef, useState } from 'react';
import { absenceStatusSchema, type Finding, type Team } from '../../shared/index.js';
import { formatDate, t } from '../i18n/index.js';
import { ABSENCE_CLASS, ABSENCE_STYLE, worstSeverity } from './styles.js';
import { ABSENCE_KEY, type PaintTool } from './Timeline.js';
import { EMPTY_FILTER, ZOOMS, type PeopleFilter, type ViewState, type Zoom } from './view.js';

const ZOOM_KEY = { '2w': 'zoom.2w', '6w': 'zoom.6w', quarter: 'zoom.quarter' } as const;

const navBtn =
  'rounded-md px-1.5 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-white hover:text-slate-900 disabled:opacity-50';
const pillSelect =
  'rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:border-slate-300 focus:border-slate-400 focus:outline-none';

export function Toolbar(props: {
  view: ViewState;
  to: string;
  teams: Team[];
  options: { roles: string[]; managers: string[]; countries: string[] };
  shown: number;
  total: number;
  findings: readonly Finding[] | undefined;
  paintTool: PaintTool;
  onPaintTool: (tool: PaintTool) => void;
  onOpenFindings: () => void;
  onToday: () => void;
  onShift: (step: 'week' | 'page', direction: 1 | -1) => void;
  onZoom: (zoom: Zoom) => void;
  onFilter: (filter: PeopleFilter) => void;
}) {
  const f = props.view.filter;
  const set = (patch: Partial<PeopleFilter>) => props.onFilter({ ...f, ...patch });
  const filtered = JSON.stringify(f) !== JSON.stringify(EMPTY_FILTER);
  const extraCount = f.manager ? 1 : 0;

  const [moreOpen, setMoreOpen] = useState(false);
  const [paintOpen, setPaintOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const paintRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (moreRef.current && target && !moreRef.current.contains(target)) {
        setMoreOpen(false);
      }
      if (paintRef.current && target && !paintRef.current.contains(target)) {
        setPaintOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setPaintOpen(false);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, []);

  const topSeverity = props.findings ? worstSeverity(props.findings.map((item) => item.severity)) : null;
  const warningPillClass =
    topSeverity === 'error'
      ? 'border-red-200 bg-red-50 text-red-800 hover:bg-red-100'
      : topSeverity === 'warning'
        ? 'border-amber-200 bg-amber-50 text-amber-900 hover:bg-amber-100'
        : topSeverity === 'info'
          ? 'border-sky-200 bg-sky-50 text-sky-900 hover:bg-sky-100'
          : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100';
  const warningDotClass =
    topSeverity === 'error'
      ? 'bg-red-500'
      : topSeverity === 'warning'
        ? 'bg-amber-500'
        : topSeverity === 'info'
          ? 'bg-sky-500'
          : 'bg-slate-400';

  const activeToolLabel =
    props.paintTool === 'off'
      ? null
      : props.paintTool === 'erase'
        ? t('paint.erase')
        : t(ABSENCE_KEY[props.paintTool]);

  return (
    <div data-testid="timeline-toolbar" className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/90 bg-white px-4 py-2">
      {/* Left: Date navigation + range + zoom */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          <button
            type="button"
            className={navBtn}
            onClick={() => props.onShift('page', -1)}
            title={t('nav.prevPage')}
            aria-label={t('nav.prevPage')}
          >
            {t('nav.prevPageGlyph')}
          </button>
          <button
            type="button"
            className={navBtn}
            onClick={() => props.onShift('week', -1)}
            title={t('nav.prevWeek')}
            aria-label={t('nav.prevWeek')}
          >
            {t('nav.prevWeekGlyph')}
          </button>
          <button
            type="button"
            className="rounded-md bg-white px-2.5 py-1 text-xs font-semibold text-slate-800 shadow-2xs transition-colors hover:bg-slate-100"
            onClick={props.onToday}
          >
            {t('nav.today')}
          </button>
          <button
            type="button"
            className={navBtn}
            onClick={() => props.onShift('week', 1)}
            title={t('nav.nextWeek')}
            aria-label={t('nav.nextWeek')}
          >
            {t('nav.nextWeekGlyph')}
          </button>
          <button
            type="button"
            className={navBtn}
            onClick={() => props.onShift('page', 1)}
            title={t('nav.nextPage')}
            aria-label={t('nav.nextPage')}
          >
            {t('nav.nextPageGlyph')}
          </button>
        </div>

        <span className="text-xs font-semibold text-slate-800 tabular-nums" title={t('nav.keys')}>
          {t('nav.range', { from: formatDate(props.view.from), to: formatDate(props.to) })}
        </span>

        <div
          className="flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
          role="group"
          aria-label={t('zoom.label')}
        >
          {ZOOMS.map((z) => (
            <button
              type="button"
              key={z}
              aria-pressed={props.view.zoom === z}
              className={`rounded-md px-2 py-1 text-xs font-medium transition-colors ${
                props.view.zoom === z
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              onClick={() => props.onZoom(z)}
            >
              {t(ZOOM_KEY[z])}
            </button>
          ))}
        </div>
      </div>

      {/* Center: Compact filter pills */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
        <label className="flex items-center gap-1">
          <span className="text-slate-500">{t('filter.team')}</span>
          <select
            className={pillSelect}
            value={f.team ?? ''}
            onChange={(e) => set({ team: e.target.value || null })}
          >
            <option value="">{t('filter.any')}</option>
            {props.teams.map((tm) => (
              <option key={tm.id} value={tm.name}>
                {tm.name}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          <span className="text-slate-500">{t('filter.role')}</span>
          <select
            className={pillSelect}
            value={f.role ?? ''}
            onChange={(e) => set({ role: e.target.value || null })}
          >
            <option value="">{t('filter.any')}</option>
            {props.options.roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>

        <label className="flex items-center gap-1">
          <span className="text-slate-500">{t('filter.country')}</span>
          <select
            className={pillSelect}
            value={f.country ?? ''}
            onChange={(e) => set({ country: e.target.value || null })}
          >
            <option value="">{t('filter.any')}</option>
            {props.options.countries.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>

        {/* Secondary Manager filter tucked inside More popover */}
        <div ref={moreRef} className="relative">
          <button
            type="button"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((v) => !v)}
            className={`rounded-lg border px-2.5 py-1 text-xs font-medium shadow-2xs transition-colors ${
              extraCount > 0 || moreOpen
                ? 'border-slate-800 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {extraCount > 0 ? t('filter.moreActive', { count: extraCount }) : t('filter.more')}
          </button>
          {moreOpen && (
            <div className="absolute left-0 z-30 mt-1.5 w-56 rounded-xl border border-slate-200 bg-white p-3 shadow-lg">
              <label className="block text-xs font-medium text-slate-700">
                {t('filter.manager')}
                <select
                  className="mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-800 focus:border-slate-400 focus:outline-none"
                  value={f.manager ?? ''}
                  onChange={(e) => set({ manager: e.target.value || null })}
                >
                  <option value="">{t('filter.any')}</option>
                  {props.options.managers.map((m) => (
                    <option key={m} value={m}>
                      {m}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}
        </div>

        <label
          className={`flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium shadow-2xs transition-colors ${
            f.collisionsOnly
              ? 'border-amber-300 bg-amber-50 text-amber-900'
              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
          }`}
        >
          <input
            type="checkbox"
            className="accent-amber-600"
            checked={f.collisionsOnly}
            onChange={(e) => set({ collisionsOnly: e.target.checked })}
          />
          {t('filter.collisionsOnly')}
        </label>

        {filtered && (
          <button
            type="button"
            className="rounded-lg px-2 py-1 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900"
            onClick={() => props.onFilter(EMPTY_FILTER)}
          >
            {t('filter.clear')}
          </button>
        )}

        <span className="px-1 text-slate-500 tabular-nums">
          {t('filter.showing', { shown: props.shown, total: props.total })}
        </span>
      </div>

      {/* Right: Summary Warnings pill + Paint absences popover */}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={props.onOpenFindings}
          className={`flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-semibold shadow-2xs transition-colors tabular-nums ${warningPillClass}`}
        >
          <span className={`inline-block h-2 w-2 rounded-full ${warningDotClass}`} aria-hidden="true" />
          {props.findings ? t('row.warningsCount', { count: props.findings.length }) : t('row.warnings')}
        </button>

        <div ref={paintRef} className="relative flex items-center gap-1">
          <button
            type="button"
            aria-expanded={paintOpen}
            onClick={() => setPaintOpen((v) => !v)}
            className={`flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium shadow-2xs transition-colors ${
              props.paintTool !== 'off' || paintOpen
                ? 'border-slate-900 bg-slate-900 text-white'
                : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
            }`}
          >
            {props.paintTool !== 'off' && props.paintTool !== 'erase' && (
              <span
                className={`inline-block h-2.5 w-2.5 rounded-xs ring-1 ring-white/40 ${ABSENCE_CLASS[props.paintTool]}`}
                style={ABSENCE_STYLE[props.paintTool]}
                aria-hidden="true"
              />
            )}
            {props.paintTool === 'erase' && (
              <span
                className="inline-block h-2.5 w-2.5 rounded-xs border border-red-400 bg-white"
                aria-hidden="true"
              />
            )}
            {t('paint.label')}
          </button>

          {activeToolLabel && (
            <div className="flex items-center gap-1 rounded-lg border border-sky-200 bg-sky-50 px-2 py-1 text-xs text-sky-900">
              <span className="font-medium">{t('paint.active', { tool: activeToolLabel })}</span>
              <button
                type="button"
                className="ml-1 rounded px-1.5 py-0.5 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                onClick={() => {
                  props.onPaintTool('off');
                  setPaintOpen(false);
                }}
              >
                {t('paint.done')}
              </button>
            </div>
          )}

          {paintOpen && (
            <div
              className="absolute top-full right-0 z-30 mt-1.5 w-64 rounded-xl border border-slate-200 bg-white p-2.5 shadow-xl"
              title={t('paint.hint')}
            >
              <p className="mb-2 text-[11px] leading-snug text-slate-500">{t('paint.hint')}</p>
              <div className="grid grid-cols-1 gap-1 text-xs">
                <PaintButton
                  active={props.paintTool === 'off'}
                  onClick={() => {
                    props.onPaintTool('off');
                    setPaintOpen(false);
                  }}
                  label={t('paint.off')}
                />
                {absenceStatusSchema.options.map((s) => (
                  <PaintButton
                    key={s}
                    active={props.paintTool === s}
                    onClick={() => {
                      props.onPaintTool(s);
                      setPaintOpen(false);
                    }}
                    label={t(ABSENCE_KEY[s])}
                    swatch={
                      <span
                        className={`inline-block h-3 w-3 rounded-xs ${ABSENCE_CLASS[s]}`}
                        style={ABSENCE_STYLE[s]}
                      />
                    }
                  />
                ))}
                <PaintButton
                  active={props.paintTool === 'erase'}
                  onClick={() => {
                    props.onPaintTool('erase');
                    setPaintOpen(false);
                  }}
                  label={t('paint.erase')}
                  swatch={<span className="inline-block h-3 w-3 rounded-xs border border-red-500 bg-white" />}
                />
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function PaintButton(props: {
  active: boolean;
  onClick: () => void;
  label: string;
  swatch?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left font-medium transition-colors ${
        props.active
          ? 'bg-slate-900 text-white'
          : 'text-slate-700 hover:bg-slate-100'
      }`}
    >
      {props.swatch ?? <span className="inline-block h-3 w-3 rounded-xs border border-slate-300 bg-slate-50" />}
      {props.label}
    </button>
  );
}
