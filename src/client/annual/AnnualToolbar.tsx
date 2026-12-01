import {
  planningStreamSchema,
  processAreaSchema,
  type PlanningStream,
  type ProcessArea,
} from '../../shared/index.js';
import { t, type MessageKey } from '../i18n/index.js';
import { ANNUAL_LAYOUTS, clampYear, type AnnualLayout, type AnnualViewState } from './annualView.js';

const AREA_KEY: Record<ProcessArea, MessageKey> = {
  HR: 'area.HR',
  WEB: 'area.WEB',
  EXTERNAL: 'area.EXTERNAL',
  HOLIDAY: 'area.HOLIDAY',
};

const STREAM_KEY: Record<PlanningStream, MessageKey> = {
  hr: 'stream.hr',
  release: 'stream.release',
  impacting_event: 'stream.impacting_event',
  freeze_window: 'stream.freeze_window',
  demo: 'stream.demo',
  ceremony: 'stream.ceremony',
};

const LAYOUT_KEY: Record<AnnualLayout, MessageKey> = {
  wheel: 'annual.layout.wheel',
  swimlane: 'annual.layout.swimlane',
};

const pillSelect =
  'rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:border-slate-300 focus:border-slate-400 focus:outline-none';
const secondaryBtn =
  'rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50';

export function AnnualToolbar(props: {
  state: AnnualViewState;
  currentYear: number;
  onChange: (next: AnnualViewState) => void;
  onNewPeriod: () => void;
  onOpenBootstrap: () => void;
  onOpenHolidays: () => void;
}) {
  const { state, onChange } = props;
  const filtered = state.area !== null || state.stream !== null;

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200/90 bg-white px-4 py-2">
      {/* Left: Year stepper + layout segmented control */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="flex items-center rounded-lg border border-slate-200 bg-slate-50 p-0.5">
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-white hover:text-slate-900"
            title={t('annual.prevYear')}
            aria-label={t('annual.prevYear')}
            onClick={() => onChange({ ...state, year: clampYear(state.year - 1) })}
          >
            {t('nav.prevWeekGlyph')}
          </button>
          <span
            className="min-w-14 px-2 text-center text-xs font-semibold text-slate-900 tabular-nums"
            title={t('annual.keys')}
          >
            {String(state.year)}
          </span>
          <button
            type="button"
            className="rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition-colors hover:bg-white hover:text-slate-900"
            title={t('annual.nextYear')}
            aria-label={t('annual.nextYear')}
            onClick={() => onChange({ ...state, year: clampYear(state.year + 1) })}
          >
            {t('nav.nextWeekGlyph')}
          </button>
        </div>

        {state.year !== props.currentYear && (
          <button
            type="button"
            className={secondaryBtn}
            onClick={() => onChange({ ...state, year: props.currentYear })}
          >
            {t('annual.thisYear')}
          </button>
        )}

        <div
          className="flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
          role="group"
          aria-label={t('annual.layout.label')}
        >
          {ANNUAL_LAYOUTS.map((layout) => (
            <button
              key={layout}
              type="button"
              aria-pressed={state.layout === layout}
              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                state.layout === layout
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
              onClick={() => onChange({ ...state, layout })}
            >
              {t(LAYOUT_KEY[layout])}
            </button>
          ))}
        </div>
      </div>

      {/* Center: Filters */}
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <label className="flex items-center gap-1">
          <span className="text-slate-500">{t('annual.filter.area')}</span>
          <select
            className={pillSelect}
            value={state.area ?? ''}
            onChange={(e) => onChange({ ...state, area: (e.target.value || null) as ProcessArea | null })}
          >
            <option value="">{t('annual.filter.any')}</option>
            {processAreaSchema.options.map((a) => (
              <option key={a} value={a}>
                {t(AREA_KEY[a])}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <span className="text-slate-500">{t('annual.filter.stream')}</span>
          <select
            className={pillSelect}
            value={state.stream ?? ''}
            onChange={(e) => onChange({ ...state, stream: (e.target.value || null) as PlanningStream | null })}
          >
            <option value="">{t('annual.filter.any')}</option>
            {planningStreamSchema.options.map((s) => (
              <option key={s} value={s}>
                {t(STREAM_KEY[s])}
              </option>
            ))}
          </select>
        </label>
        {filtered && (
          <button
            type="button"
            className="rounded-lg px-2 py-1 text-xs font-medium text-slate-500 underline decoration-slate-300 underline-offset-2 hover:text-slate-900"
            onClick={() => onChange({ ...state, area: null, stream: null })}
          >
            {t('annual.filter.clear')}
          </button>
        )}
      </div>

      {/* Right: Actions */}
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-slate-800"
          onClick={props.onNewPeriod}
        >
          {t('annual.action.newPeriod')}
        </button>
        <button type="button" className={secondaryBtn} onClick={props.onOpenBootstrap}>
          {t('annual.action.bootstrap')}
        </button>
        <button type="button" className={secondaryBtn} onClick={props.onOpenHolidays}>
          {t('annual.action.holidays')}
        </button>
      </div>
    </div>
  );
}
