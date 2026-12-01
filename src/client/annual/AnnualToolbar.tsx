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

const button =
  'rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const select = 'rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800';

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
    <div className="space-y-2 border-b border-slate-200 bg-white px-4 py-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className={button}
            title={t('annual.prevYear')}
            aria-label={t('annual.prevYear')}
            onClick={() => onChange({ ...state, year: clampYear(state.year - 1) })}
          >
            {t('nav.prevWeekGlyph')}
          </button>
          <span className="min-w-14 text-center text-sm font-semibold text-slate-900" title={t('annual.keys')}>
            {state.year}
          </span>
          <button
            type="button"
            className={button}
            title={t('annual.nextYear')}
            aria-label={t('annual.nextYear')}
            onClick={() => onChange({ ...state, year: clampYear(state.year + 1) })}
          >
            {t('nav.nextWeekGlyph')}
          </button>
          {state.year !== props.currentYear && (
            <button
              type="button"
              className={`${button} font-semibold`}
              onClick={() => onChange({ ...state, year: props.currentYear })}
            >
              {t('annual.thisYear')}
            </button>
          )}

          <span className="ml-3 text-xs text-slate-500">{t('annual.layout.label')}</span>
          <div className="flex">
            {ANNUAL_LAYOUTS.map((layout) => (
              <button
                key={layout}
                type="button"
                aria-pressed={state.layout === layout}
                className={`border border-slate-300 px-2.5 py-1 text-xs first:rounded-l last:rounded-r ${
                  state.layout === layout
                    ? 'bg-slate-800 text-white'
                    : 'bg-white text-slate-700 hover:bg-slate-50'
                }`}
                onClick={() => onChange({ ...state, layout })}
              >
                {t(LAYOUT_KEY[layout])}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            className="rounded bg-slate-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-700"
            onClick={props.onNewPeriod}
          >
            {t('annual.action.newPeriod')}
          </button>
          <button type="button" className={button} onClick={props.onOpenBootstrap}>
            {t('annual.action.bootstrap')}
          </button>
          <button type="button" className={button} onClick={props.onOpenHolidays}>
            {t('annual.action.holidays')}
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <label className="flex items-center gap-1">
          {t('annual.filter.area')}
          <select
            className={select}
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
          {t('annual.filter.stream')}
          <select
            className={select}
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
            className={button}
            onClick={() => onChange({ ...state, area: null, stream: null })}
          >
            {t('annual.filter.clear')}
          </button>
        )}
      </div>
    </div>
  );
}
