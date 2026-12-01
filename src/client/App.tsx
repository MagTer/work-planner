import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CapacityIndex,
  DEFAULT_ENGINE_OPTIONS,
  OPERATIONS_TIME_ZONE,
  metaResponseSchema,
  todayInTimeZone,
  type MetaResponse,
} from '../shared/index.js';
import { describeError, fetchCapacity, fetchFindings, fetchWorkspace, useWrite } from './api.js';
import type { NameLookup } from './i18n/findings.js';
import { formatDate, t } from './i18n/index.js';
import { DeployPanel } from './panels/DeployPanel.js';
import { FindingsPanel } from './panels/FindingsPanel.js';
import { filterOptions, filterPeople, implicatedPeople, orderPeople } from './timeline/people.js';
import { Timeline, type PaintStroke, type PaintTool } from './timeline/Timeline.js';
import { Toolbar } from './timeline/Toolbar.js';
import {
  parseViewState,
  serializeViewState,
  shiftView,
  todayView,
  viewDays,
  viewEnd,
  type ViewState,
} from './timeline/view.js';

async function fetchMeta(): Promise<MetaResponse> {
  const response = await fetch('/api/meta');
  if (!response.ok) throw new Error(`/api/meta ${response.status}`);
  return metaResponseSchema.parse(await response.json());
}

/**
 * Today in the operations timezone, re-read every minute so a page left open over midnight moves
 * its today marker, its *Jump to today* and the findings' `today` with the date (PR #8 review).
 */
function useToday(): string {
  const read = () => todayInTimeZone(new Date(), OPERATIONS_TIME_ZONE);
  const [today, setToday] = useState(read);
  useEffect(() => {
    const timer = window.setInterval(() => setToday(read()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return today;
}

type Panel = { kind: 'deploy'; date: string } | { kind: 'findings'; date: string | null } | null;

function useViewState(today: string): [ViewState, (next: ViewState) => void] {
  const [view, setView] = useState(() => parseViewState(new URLSearchParams(window.location.search), today));
  useEffect(() => {
    const onPop = () => setView(parseViewState(new URLSearchParams(window.location.search), today));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [today]);
  // pushState, so Back and Forward step through views (PR #8 review: with replaceState the
  // popstate listener above never had an entry to return to). An unchanged view adds no entry.
  const update = useCallback((next: ViewState) => {
    setView(next);
    const search = `?${serializeViewState(next)}`;
    if (search !== window.location.search) window.history.pushState(null, '', `${window.location.pathname}${search}`);
  }, []);
  return [view, update];
}

export function App() {
  const today = useToday();
  const [view, setView] = useViewState(today);
  const [panel, setPanel] = useState<Panel>(null);
  const [paintTool, setPaintTool] = useState<PaintTool>('off');
  const writer = useWrite();

  const days = useMemo(() => viewDays(view), [view]);
  const to = viewEnd(view);

  const meta = useQuery({ queryKey: ['meta'], queryFn: fetchMeta });
  const workspace = useQuery({ queryKey: ['workspace'], queryFn: fetchWorkspace });
  const capacity = useQuery({
    queryKey: ['capacity', view.from, to],
    queryFn: () => fetchCapacity(view.from, to),
    placeholderData: (prev) => prev,
  });
  const findings = useQuery({
    queryKey: ['findings', view.from, to, today],
    queryFn: () => fetchFindings(view.from, to, today),
    placeholderData: (prev) => prev,
  });

  const snapshot = workspace.data;
  // The engine's own person-day reading, so the grid shows exactly what capacity counts.
  const index = useMemo(() => (snapshot ? new CapacityIndex(snapshot, DEFAULT_ENGINE_OPTIONS) : null), [snapshot]);

  const names: NameLookup = useMemo(
    () => ({
      team: (id) => (id ? index?.teamsById.get(id)?.name : undefined),
      person: (id) => (id ? index?.peopleById.get(id)?.displayName : undefined),
    }),
    [index],
  );

  const ordered = useMemo(() => (snapshot ? orderPeople(snapshot.people, snapshot.teams) : []), [snapshot]);
  const implicated = useMemo(
    () => (index && findings.data ? implicatedPeople(findings.data.findings, index) : null),
    [index, findings.data],
  );
  const shownPeople = useMemo(
    () => (snapshot ? filterPeople(ordered, snapshot.teams, snapshot.calendars, view.filter, implicated) : []),
    [snapshot, ordered, view.filter, implicated],
  );
  const options = useMemo(
    () => (snapshot ? filterOptions(snapshot.people, snapshot.calendars) : { roles: [], managers: [], countries: [] }),
    [snapshot],
  );

  // Keyboard navigation (R1.2). Ignored while typing in a form field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName))) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        setView(shiftView(view, e.shiftKey ? 'page' : 'week', e.key === 'ArrowLeft' ? -1 : 1));
      } else if (e.key === 'PageUp' || e.key === 'PageDown') {
        setView(shiftView(view, 'page', e.key === 'PageUp' ? -1 : 1));
      } else if (e.key === 't' || e.key === 'T') {
        setView({ ...view, ...todayView(today, view.zoom) });
      } else if (e.key === '1' || e.key === '2' || e.key === '3') {
        setView({ ...view, zoom: (['2w', '6w', 'quarter'] as const)[Number(e.key) - 1]! });
      } else if (e.key === 'Escape') {
        setPanel(null);
        setPaintTool('off');
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [view, setView, today]);

  const onPaint = (stroke: PaintStroke) => {
    if (paintTool === 'off') return;
    void writer
      .write({
        method: 'POST',
        url: '/api/absences/paint',
        body: { ...stroke, status: paintTool === 'erase' ? null : paintTool },
      })
      .catch(() => undefined);
  };

  const session = snapshot?.session;
  const loadError = [
    workspace.isError && t('app.loadFailed', { what: t('app.what.workspace'), error: describeError(workspace.error) }),
    capacity.isError && t('app.loadFailed', { what: t('app.what.capacity'), error: describeError(capacity.error) }),
    findings.isError && t('app.loadFailed', { what: t('app.what.findings'), error: describeError(findings.error) }),
  ].filter(Boolean) as string[];
  const unknownCalendar = findings.data?.unknowns.find((u) => u.check === 'operations_calendar');

  return (
    <div className="flex h-screen flex-col bg-slate-50 text-slate-900">
      <header className="flex items-center justify-between border-b border-slate-200 bg-white px-4 py-2">
        <div>
          <h1 className="text-lg font-semibold tracking-tight">{t('app.title')}</h1>
          <p className="text-xs text-slate-500">{t('app.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {writer.busy && <span className="text-slate-500">{t('app.saving')}</span>}
          {session && (
            <span
              className={`rounded-full px-3 py-1 font-medium ${
                session.mode === 'sandbox' ? 'bg-amber-100 text-amber-900' : 'bg-slate-100 text-slate-700'
              }`}
            >
              {session.mode === 'sandbox'
                ? t('app.mode.sandbox', { expires: session.sandboxExpiresAt ? formatDate(session.sandboxExpiresAt.slice(0, 10)) : t('cell.unknown') })
                : t('app.mode.canonical')}
              {session.isAdmin ? t('app.mode.adminSuffix', { admin: t('app.mode.admin') }) : ''}
            </span>
          )}
          <span className="rounded-full bg-slate-100 px-3 py-1 text-slate-600">
            {meta.isLoading
              ? t('app.connecting')
              : meta.isError
                ? t('app.apiOffline')
                : t('app.version', { name: meta.data?.name ?? '', version: meta.data?.version ?? '' })}
          </span>
        </div>
      </header>

      {snapshot && (
        <Toolbar
          view={view}
          to={to}
          teams={snapshot.teams}
          options={options}
          shown={shownPeople.length}
          total={ordered.length}
          paintTool={paintTool}
          onPaintTool={setPaintTool}
          onToday={() => setView({ ...view, ...todayView(today, view.zoom) })}
          onShift={(step, dir) => setView(shiftView(view, step, dir))}
          onZoom={(zoom) => setView({ ...view, zoom })}
          onFilter={(filter) => setView({ ...view, filter })}
        />
      )}

      {loadError.map((msg) => (
        <div key={msg} role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          {msg}
        </div>
      ))}
      {unknownCalendar && (
        <div role="alert" className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          {t('findings.unknownCalendar', { code: unknownCalendar.calendarCode })}
        </div>
      )}
      {writer.error && (
        <div role="alert" className="flex justify-between border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          <span>{t('app.saveFailed', { error: describeError(writer.error) })}</span>
          <button type="button" className="text-xs underline" onClick={writer.clearError}>
            {t('app.dismiss')}
          </button>
        </div>
      )}
      {writer.refusedNotice && (
        <div role="alert" className="flex justify-between border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span>{t('app.writeRefused')}</span>
          <button type="button" className="text-xs underline" onClick={writer.dismissRefusedNotice}>
            {t('app.dismiss')}
          </button>
        </div>
      )}
      {writer.forkedNotice && (
        <div className="flex justify-between border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900">
          <span>{t('app.forked')}</span>
          <button type="button" className="text-xs underline" onClick={writer.dismissForkedNotice}>
            {t('app.dismiss')}
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-auto" aria-busy={writer.busy}>
          {snapshot && index ? (
            <Timeline
              days={days}
              zoom={view.zoom}
              today={today}
              snapshot={snapshot}
              index={index}
              capacity={capacity.data}
              evaluation={findings.data}
              people={shownPeople}
              paintTool={paintTool}
              busy={writer.busy}
              onPaint={onPaint}
              onOpenSlot={(date) => setPanel({ kind: 'deploy', date })}
              onOpenFindings={(date) => setPanel({ kind: 'findings', date })}
            />
          ) : (
            !workspace.isError && <p className="p-6 text-sm text-slate-500">{t('app.connecting')}</p>
          )}
        </main>
        {snapshot && panel?.kind === 'deploy' && (
          <DeployPanel
            key={panel.date}
            deployDate={panel.date}
            snapshot={snapshot}
            evaluation={findings.data}
            names={names}
            writer={writer}
            onClose={() => setPanel(null)}
          />
        )}
        {panel?.kind === 'findings' && (
          <FindingsPanel
            date={panel.date}
            evaluation={findings.data}
            names={names}
            onShowAll={() => setPanel({ kind: 'findings', date: null })}
            onOpenSlot={(date) => setPanel({ kind: 'deploy', date })}
            onClose={() => setPanel(null)}
          />
        )}
      </div>
    </div>
  );
}
