import { absenceStatusSchema, type Team } from '../../shared/index.js';
import { formatDate, t } from '../i18n/index.js';
import { ABSENCE_CLASS, ABSENCE_STYLE } from './styles.js';
import { ABSENCE_KEY, type PaintTool } from './Timeline.js';
import { EMPTY_FILTER, ZOOMS, type PeopleFilter, type ViewState, type Zoom } from './view.js';

const ZOOM_KEY = { '2w': 'zoom.2w', '6w': 'zoom.6w', quarter: 'zoom.quarter' } as const;

const button =
  'rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const select = 'rounded border border-slate-300 bg-white px-1.5 py-1 text-xs text-slate-800';

export function Toolbar(props: {
  view: ViewState;
  to: string;
  teams: Team[];
  options: { roles: string[]; managers: string[]; countries: string[] };
  shown: number;
  total: number;
  paintTool: PaintTool;
  onPaintTool: (tool: PaintTool) => void;
  onToday: () => void;
  onShift: (step: 'week' | 'page', direction: 1 | -1) => void;
  onZoom: (zoom: Zoom) => void;
  onFilter: (filter: PeopleFilter) => void;
}) {
  const f = props.view.filter;
  const set = (patch: Partial<PeopleFilter>) => props.onFilter({ ...f, ...patch });
  const filtered = JSON.stringify(f) !== JSON.stringify(EMPTY_FILTER);
  return (
    <div className="space-y-2 border-b border-slate-200 bg-white px-4 py-2">
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={() => props.onShift('page', -1)} title={t('nav.prevPage')}>
          {t('nav.prevPageGlyph')}
        </button>
        <button type="button" className={button} onClick={() => props.onShift('week', -1)} title={t('nav.prevWeek')}>
          {t('nav.prevWeekGlyph')}
        </button>
        <button type="button" className={`${button} font-semibold`} onClick={props.onToday}>
          {t('nav.today')}
        </button>
        <button type="button" className={button} onClick={() => props.onShift('week', 1)} title={t('nav.nextWeek')}>
          {t('nav.nextWeekGlyph')}
        </button>
        <button type="button" className={button} onClick={() => props.onShift('page', 1)} title={t('nav.nextPage')}>
          {t('nav.nextPageGlyph')}
        </button>
        <span className="text-sm font-medium text-slate-800" title={t('nav.keys')}>
          {t('nav.range', { from: formatDate(props.view.from), to: formatDate(props.to) })}
        </span>
        <span className="ml-4 text-xs text-slate-500">{t('zoom.label')}</span>
        <div className="flex">
          {ZOOMS.map((z) => (
            <button
              type="button"
              key={z}
              aria-pressed={props.view.zoom === z}
              className={`border border-slate-300 px-2 py-1 text-xs first:rounded-l last:rounded-r ${
                props.view.zoom === z ? 'bg-slate-800 text-white' : 'bg-white text-slate-700 hover:bg-slate-50'
              }`}
              onClick={() => props.onZoom(z)}
            >
              {t(ZOOM_KEY[z])}
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <label className="flex items-center gap-1">
          {t('filter.team')}
          <select className={select} value={f.team ?? ''} onChange={(e) => set({ team: e.target.value || null })}>
            <option value="">{t('filter.any')}</option>
            {props.teams.map((tm) => (
              <option key={tm.id} value={tm.name}>
                {tm.name}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          {t('filter.role')}
          <select className={select} value={f.role ?? ''} onChange={(e) => set({ role: e.target.value || null })}>
            <option value="">{t('filter.any')}</option>
            {props.options.roles.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          {t('filter.manager')}
          <select className={select} value={f.manager ?? ''} onChange={(e) => set({ manager: e.target.value || null })}>
            <option value="">{t('filter.any')}</option>
            {props.options.managers.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          {t('filter.country')}
          <select className={select} value={f.country ?? ''} onChange={(e) => set({ country: e.target.value || null })}>
            <option value="">{t('filter.any')}</option>
            {props.options.countries.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={f.collisionsOnly} onChange={(e) => set({ collisionsOnly: e.target.checked })} />
          {t('filter.collisionsOnly')}
        </label>
        {filtered && (
          <button type="button" className={button} onClick={() => props.onFilter(EMPTY_FILTER)}>
            {t('filter.clear')}
          </button>
        )}
        <span className="text-slate-500">{t('filter.showing', { shown: props.shown, total: props.total })}</span>
      </div>

      <div className="flex flex-wrap items-center gap-1 text-xs text-slate-600" title={t('paint.hint')}>
        <span className="mr-1">{t('paint.label')}</span>
        <PaintButton active={props.paintTool === 'off'} onClick={() => props.onPaintTool('off')} label={t('paint.off')} />
        {absenceStatusSchema.options.map((s) => (
          <PaintButton
            key={s}
            active={props.paintTool === s}
            onClick={() => props.onPaintTool(s)}
            label={t(ABSENCE_KEY[s])}
            swatch={<span className={`inline-block h-3 w-3 rounded-sm ${ABSENCE_CLASS[s]}`} style={ABSENCE_STYLE[s]} />}
          />
        ))}
        <PaintButton
          active={props.paintTool === 'erase'}
          onClick={() => props.onPaintTool('erase')}
          label={t('paint.erase')}
          swatch={<span className="inline-block h-3 w-3 rounded-sm border border-red-500 bg-white" />}
        />
      </div>
    </div>
  );
}

function PaintButton(props: { active: boolean; onClick: () => void; label: string; swatch?: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      onClick={props.onClick}
      className={`flex items-center gap-1 rounded border px-2 py-1 ${
        props.active ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
      }`}
    >
      {props.swatch}
      {props.label}
    </button>
  );
}
