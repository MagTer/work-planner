import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CapacityIndex,
  DEFAULT_ENGINE_OPTIONS,
  OPERATIONS_TIME_ZONE,
  metaResponseSchema,
  todayInTimeZone,
  type MetaResponse,
  type PlanningItem,
} from '../shared/index.js';
import {
  describeError,
  fetchCapacity,
  fetchFindings,
  fetchWeeklyCapacity,
  fetchWorkspace,
  useWrite,
} from './api.js';
import { AnnualToolbar } from './annual/AnnualToolbar.js';
import {
  clampYear,
  defaultAnnualState,
  drillDownItem,
  drillDownMonth,
  drillDownQuarter,
  drillDownWeek,
  filterAnnualItems,
  parseAppRoute,
  serializeAppRoute,
  type AnnualViewState,
  type AppRoute,
} from './annual/annualView.js';
import { AnnualWheelSvg } from './annual/AnnualWheelSvg.js';
import { BootstrapPanel } from './annual/BootstrapPanel.js';
import { HolidayPanel } from './annual/HolidayPanel.js';
import { PeriodPanel } from './annual/PeriodPanel.js';
import { RemindersBanner } from './annual/RemindersBanner.js';
import { SwimlaneView } from './annual/SwimlaneView.js';
import { buildWeekHeatSummaries, yearEnd, yearStart } from './annual/wheelGeometry.js';
import type { NameLookup } from './i18n/findings.js';
import { formatDate, t } from './i18n/index.js';
import { AdminPanel } from './panels/AdminPanel.js';
import { DeployPanel } from './panels/DeployPanel.js';
import { FindingsPanel } from './panels/FindingsPanel.js';
import { ImportPanel } from './panels/ImportPanel.js';
import { SandboxBanner } from './panels/SandboxBanner.js';
import { filterOptions, filterPeople, implicatedPeople, orderPeople } from './timeline/people.js';
import { Timeline, type PaintStroke, type PaintTool } from './timeline/Timeline.js';
import { Toolbar } from './timeline/Toolbar.js';
import {
  EMPTY_FILTER,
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

type Panel =
  | { kind: 'deploy'; date: string }
  | { kind: 'findings'; date: string | null }
  | { kind: 'period-new' }
  | { kind: 'period-edit'; itemId: string }
  | { kind: 'bootstrap' }
  | { kind: 'holidays' }
  | { kind: 'import' }
  | { kind: 'admin' }
  | null;

function useAppRoute(today: string): [AppRoute, (next: AppRoute) => void] {
  const [route, setRoute] = useState<AppRoute>(() =>
    parseAppRoute(new URLSearchParams(window.location.search), today),
  );
  useEffect(() => {
    const onPop = () => setRoute(parseAppRoute(new URLSearchParams(window.location.search), today));
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [today]);
  // pushState, so Back and Forward step through views and Årshjul drill-downs (PR #8 review).
  const update = useCallback((next: AppRoute) => {
    setRoute(next);
    const search = `?${serializeAppRoute(next)}`;
    if (search !== window.location.search) {
      window.history.pushState(null, '', `${window.location.pathname}${search}`);
    }
  }, []);
  return [route, update];
}

export function App() {
  const today = useToday();
  const currentYear = Number(today.slice(0, 4));
  const [route, setRoute] = useAppRoute(today);
  const [panel, setPanel] = useState<Panel>(null);
  const [paintTool, setPaintTool] = useState<PaintTool>('off');
  const writer = useWrite();

  // Remember the last state of each tab when toggling via the header switch.
  const lastTimelineRef = useRef<ViewState>(
    route.tab === 'timeline' ? route.timeline : { ...todayView(today, '6w'), filter: EMPTY_FILTER },
  );
  const lastAnnualRef = useRef<AnnualViewState>(
    route.tab === 'annual' ? route.annual : defaultAnnualState(today),
  );
  if (route.tab === 'timeline') lastTimelineRef.current = route.timeline;
  if (route.tab === 'annual') lastAnnualRef.current = route.annual;

  const setTimelineView = useCallback(
    (next: ViewState) => setRoute({ tab: 'timeline', timeline: next }),
    [setRoute],
  );
  const setAnnualView = useCallback(
    (next: AnnualViewState) => setRoute({ tab: 'annual', annual: next }),
    [setRoute],
  );
  const drillDownToTimeline = useCallback(
    (next: ViewState) => {
      setPanel(null);
      setPaintTool('off');
      setRoute({ tab: 'timeline', timeline: next });
    },
    [setRoute],
  );

  const timelineView = route.tab === 'timeline' ? route.timeline : lastTimelineRef.current;
  const annualView = route.tab === 'annual' ? route.annual : lastAnnualRef.current;

  const days = useMemo(() => viewDays(timelineView), [timelineView]);
  const timelineTo = viewEnd(timelineView);
  const annualFrom = yearStart(annualView.year);
  const annualTo = yearEnd(annualView.year);

  const meta = useQuery({ queryKey: ['meta'], queryFn: fetchMeta });
  const workspace = useQuery({ queryKey: ['workspace'], queryFn: fetchWorkspace });

  const capacity = useQuery({
    queryKey: ['capacity', timelineView.from, timelineTo],
    queryFn: () => fetchCapacity(timelineView.from, timelineTo),
    enabled: route.tab === 'timeline',
    placeholderData: (prev) => prev,
  });
  const timelineFindings = useQuery({
    queryKey: ['findings', timelineView.from, timelineTo, today],
    queryFn: () => fetchFindings(timelineView.from, timelineTo, today),
    enabled: route.tab === 'timeline',
    placeholderData: (prev) => prev,
  });

  const weeklyCapacity = useQuery({
    queryKey: ['weekly-capacity', annualFrom, annualTo],
    queryFn: () => fetchWeeklyCapacity(annualFrom, annualTo),
    enabled: route.tab === 'annual',
    placeholderData: (prev) => prev,
  });
  const annualFindings = useQuery({
    queryKey: ['findings', annualFrom, annualTo, today],
    queryFn: () => fetchFindings(annualFrom, annualTo, today),
    enabled: route.tab === 'annual',
    placeholderData: (prev) => prev,
  });

  const snapshot = workspace.data;
  const activeEvaluation = route.tab === 'timeline' ? timelineFindings.data : annualFindings.data;

  // The engine's own person-day reading, so the grid shows exactly what capacity counts.
  const index = useMemo(
    () => (snapshot ? new CapacityIndex(snapshot, DEFAULT_ENGINE_OPTIONS) : null),
    [snapshot],
  );

  const names: NameLookup = useMemo(
    () => ({
      team: (id) => (id ? index?.teamsById.get(id)?.name : undefined),
      person: (id) => (id ? index?.peopleById.get(id)?.displayName : undefined),
    }),
    [index],
  );

  const ordered = useMemo(
    () => (snapshot ? orderPeople(snapshot.people, snapshot.teams) : []),
    [snapshot],
  );
  const implicated = useMemo(
    () => (index && timelineFindings.data ? implicatedPeople(timelineFindings.data.findings, index) : null),
    [index, timelineFindings.data],
  );
  const shownPeople = useMemo(
    () =>
      snapshot
        ? filterPeople(ordered, snapshot.teams, snapshot.calendars, timelineView.filter, implicated)
        : [],
    [snapshot, ordered, timelineView.filter, implicated],
  );
  const options = useMemo(
    () =>
      snapshot
        ? filterOptions(snapshot.people, snapshot.calendars)
        : { roles: [], managers: [], countries: [] },
    [snapshot],
  );

  const itemsById = useMemo(() => {
    const map = new Map<string, PlanningItem>();
    for (const it of snapshot?.planningItems ?? []) map.set(it.id, it);
    return map;
  }, [snapshot]);

  const annualItems = useMemo(
    () => (snapshot ? filterAnnualItems(snapshot.planningItems, annualView) : []),
    [snapshot, annualView],
  );

  const opsCalendarCode = DEFAULT_ENGINE_OPTIONS.operationsCalendarCode;
  const opsHolidays = useMemo(() => {
    const cal = snapshot?.calendars.find((c) => c.code === opsCalendarCode);
    return cal?.entries ?? [];
  }, [snapshot, opsCalendarCode]);

  const weekHeat = useMemo(
    () =>
      buildWeekHeatSummaries(
        weeklyCapacity.data?.weeks ?? [],
        annualFindings.data?.findings ?? [],
        annualView.year,
      ),
    [weeklyCapacity.data, annualFindings.data, annualView.year],
  );

  const annualWarningCount = useMemo(
    () =>
      (annualFindings.data?.findings ?? []).filter((f) => f.severity === 'error' || f.severity === 'warning')
        .length,
    [annualFindings.data],
  );
  const annualReminderCount = useMemo(
    () =>
      (annualFindings.data?.findings ?? []).filter((f) => f.rule === 'upcoming_reminder_or_deadline')
        .length,
    [annualFindings.data],
  );

  // Close any open drawer when switching between annual and timeline views (including browser Back/Forward).
  useEffect(() => {
    setPanel(null);
  }, [route.tab]);

  // Keyboard navigation (R1.1 & R1.2). Ignored while typing in a form field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'SELECT', 'TEXTAREA'].includes(el.tagName))) return;
      if (e.altKey || e.ctrlKey || e.metaKey) return;

      if (e.key === 'Escape') {
        setPanel(null);
        setPaintTool('off');
        e.preventDefault();
        return;
      }

      if (route.tab === 'timeline') {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
          setTimelineView(
            shiftView(route.timeline, e.shiftKey ? 'page' : 'week', e.key === 'ArrowLeft' ? -1 : 1),
          );
        } else if (e.key === 'PageUp' || e.key === 'PageDown') {
          setTimelineView(shiftView(route.timeline, 'page', e.key === 'PageUp' ? -1 : 1));
        } else if (e.key === 't' || e.key === 'T') {
          setTimelineView({ ...route.timeline, ...todayView(today, route.timeline.zoom) });
        } else if (e.key === '1' || e.key === '2' || e.key === '3') {
          setTimelineView({
            ...route.timeline,
            zoom: (['2w', '6w', 'quarter'] as const)[Number(e.key) - 1]!,
          });
        } else {
          return;
        }
        e.preventDefault();
        return;
      }

      // Annual wheel shortcuts
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        setAnnualView({
          ...route.annual,
          year: clampYear(route.annual.year + (e.key === 'ArrowLeft' ? -1 : 1)),
        });
      } else if (e.key === 'w' || e.key === 'W') {
        setAnnualView({ ...route.annual, layout: 'wheel' });
      } else if (e.key === 's' || e.key === 'S') {
        setAnnualView({ ...route.annual, layout: 'swimlane' });
      } else {
        return;
      }
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [route, setTimelineView, setAnnualView, today]);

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
    workspace.isError &&
      t('app.loadFailed', { what: t('app.what.workspace'), error: describeError(workspace.error) }),
    route.tab === 'timeline' &&
      capacity.isError &&
      t('app.loadFailed', { what: t('app.what.capacity'), error: describeError(capacity.error) }),
    route.tab === 'timeline' &&
      timelineFindings.isError &&
      t('app.loadFailed', { what: t('app.what.findings'), error: describeError(timelineFindings.error) }),
    route.tab === 'annual' &&
      weeklyCapacity.isError &&
      t('app.loadFailed', {
        what: t('annual.what.weeklyCapacity'),
        error: describeError(weeklyCapacity.error),
      }),
    route.tab === 'annual' &&
      annualFindings.isError &&
      t('app.loadFailed', { what: t('app.what.findings'), error: describeError(annualFindings.error) }),
  ].filter(Boolean) as string[];
  const unknownCalendar = activeEvaluation?.unknowns.find((u) => u.check === 'operations_calendar');

  const selectedPeriodId = panel?.kind === 'period-edit' ? panel.itemId : null;
  const selectedPeriodItem = selectedPeriodId ? (itemsById.get(selectedPeriodId) ?? null) : null;

  return (
    <div className="flex h-screen flex-col bg-[#f4f6f9] text-slate-900">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200/90 bg-white px-4 py-2">
        <div className="flex items-center gap-2.5">
          <div
            className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-xs font-bold text-white shadow-2xs"
            aria-hidden="true"
          >
            {t('app.brandMark')}
          </div>
          <h1 className="text-sm font-semibold tracking-tight text-slate-900">{t('app.title')}</h1>
        </div>

        <nav
          className="flex items-center rounded-lg border border-slate-200 bg-slate-100/80 p-0.5"
          aria-label={t('app.title')}
        >
          <button
            type="button"
            aria-pressed={route.tab === 'timeline'}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              route.tab === 'timeline'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            onClick={() => {
              if (route.tab === 'timeline') return;
              setPanel(null);
              setRoute({ tab: 'timeline', timeline: lastTimelineRef.current });
            }}
          >
            {t('tab.timeline')}
          </button>
          <button
            type="button"
            aria-pressed={route.tab === 'annual'}
            className={`rounded-md px-3 py-1 text-xs font-medium transition-colors ${
              route.tab === 'annual'
                ? 'bg-white text-slate-900 shadow-2xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
            onClick={() => {
              if (route.tab === 'annual') return;
              setPanel(null);
              setPaintTool('off');
              setRoute({ tab: 'annual', annual: lastAnnualRef.current });
            }}
          >
            {t('tab.annual')}
          </button>
        </nav>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          {writer.busy && <span className="text-slate-500">{t('app.saving')}</span>}
          {session && (
            <>
              <button
                type="button"
                aria-expanded={panel?.kind === 'import'}
                className={`rounded-lg border px-2.5 py-1 font-medium shadow-2xs transition-colors ${
                  panel?.kind === 'import'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                onClick={() => setPanel(panel?.kind === 'import' ? null : { kind: 'import' })}
              >
                {t('header.importExport')}
              </button>
              <button
                type="button"
                aria-expanded={panel?.kind === 'admin'}
                className={`rounded-lg border px-2.5 py-1 font-medium shadow-2xs transition-colors ${
                  panel?.kind === 'admin'
                    ? 'border-slate-900 bg-slate-900 text-white'
                    : session.isAdmin
                      ? 'border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                }`}
                onClick={() => setPanel(panel?.kind === 'admin' ? null : { kind: 'admin' })}
              >
                {session.isAdmin ? t('header.admin') : t('header.adminUnlock')}
              </button>
              <span
                className={`rounded-full px-2.5 py-1 font-medium ${
                  session.mode === 'sandbox'
                    ? 'bg-amber-100 text-amber-900'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {session.mode === 'sandbox'
                  ? t('app.mode.sandbox', {
                      expires: session.sandboxExpiresAt
                        ? formatDate(session.sandboxExpiresAt.slice(0, 10))
                        : t('cell.unknown'),
                    })
                  : t('app.mode.canonical')}
                {session.isAdmin ? t('app.mode.adminSuffix', { admin: t('app.mode.admin') }) : ''}
              </span>
            </>
          )}
          <span className="rounded-full bg-slate-100/80 px-2.5 py-1 text-[11px] text-slate-500 tabular-nums">
            {meta.isLoading
              ? t('app.connecting')
              : meta.isError
                ? t('app.apiOffline')
                : t('app.version', { name: meta.data?.name ?? '', version: meta.data?.version ?? '' })}
          </span>
        </div>
      </header>

      {session && (
        <SandboxBanner
          session={session}
          writer={writer}
          onOpenAdmin={() => setPanel({ kind: 'admin' })}
          onResetDone={() => {
            setPanel(null);
            writer.dismissForkedNotice();
          }}
        />
      )}

      {snapshot && route.tab === 'timeline' && (
        <Toolbar
          view={route.timeline}
          to={timelineTo}
          teams={snapshot.teams}
          options={options}
          shown={shownPeople.length}
          total={ordered.length}
          findings={timelineFindings.isError ? undefined : timelineFindings.data?.findings}
          paintTool={paintTool}
          onPaintTool={setPaintTool}
          onOpenFindings={() => setPanel({ kind: 'findings', date: null })}
          onToday={() => setTimelineView({ ...route.timeline, ...todayView(today, route.timeline.zoom) })}
          onShift={(step, dir) => setTimelineView(shiftView(route.timeline, step, dir))}
          onZoom={(zoom) => setTimelineView({ ...route.timeline, zoom })}
          onFilter={(filter) => setTimelineView({ ...route.timeline, filter })}
        />
      )}

      {snapshot && route.tab === 'annual' && (
        <AnnualToolbar
          state={route.annual}
          currentYear={currentYear}
          onChange={setAnnualView}
          onNewPeriod={() => setPanel({ kind: 'period-new' })}
          onOpenBootstrap={() => setPanel({ kind: 'bootstrap' })}
          onOpenHolidays={() => setPanel({ kind: 'holidays' })}
        />
      )}

      {loadError.map((msg) => (
        <div
          key={msg}
          role="alert"
          className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          {msg}
        </div>
      ))}
      {unknownCalendar && (
        <div
          role="alert"
          className="border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900"
        >
          {t('findings.unknownCalendar', { code: unknownCalendar.calendarCode })}
        </div>
      )}
      {writer.error && (
        <div
          role="alert"
          className="flex justify-between border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800"
        >
          <span>{t('app.saveFailed', { error: describeError(writer.error) })}</span>
          <button type="button" className="text-xs underline" onClick={writer.clearError}>
            {t('app.dismiss')}
          </button>
        </div>
      )}
      {writer.refusedNotice && (
        <div
          role="alert"
          className="flex justify-between border-b border-amber-200 bg-amber-50 px-4 py-2 text-sm text-amber-900"
        >
          <span>{t('app.writeRefused')}</span>
          <button type="button" className="text-xs underline" onClick={writer.dismissRefusedNotice}>
            {t('app.dismiss')}
          </button>
        </div>
      )}
      {writer.forkedNotice && (
        <div className="flex justify-between border-b border-amber-200 bg-amber-50 px-4 py-1.5 text-xs text-amber-900">
          <span>{t('app.forked')}</span>
          <button type="button" className="text-xs font-medium underline" onClick={writer.dismissForkedNotice}>
            {t('app.dismiss')}
          </button>
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        <main className="min-w-0 flex-1 overflow-auto" aria-busy={writer.busy}>
          {snapshot && index ? (
            route.tab === 'timeline' ? (
              <Timeline
                days={days}
                zoom={route.timeline.zoom}
                today={today}
                snapshot={snapshot}
                index={index}
                capacity={capacity.data}
                evaluation={timelineFindings.data}
                people={shownPeople}
                selectedRole={route.timeline.filter.role}
                paintTool={paintTool}
                busy={writer.busy}
                onPaint={onPaint}
                onOpenSlot={(date) => setPanel({ kind: 'deploy', date })}
                onOpenFindings={(date) => setPanel({ kind: 'findings', date })}
              />
            ) : (
              <div>
                <RemindersBanner
                  evaluation={annualFindings.data}
                  itemsById={itemsById}
                  names={names}
                  onEditItem={(item) => setPanel({ kind: 'period-edit', itemId: item.id })}
                  onDrillDownItem={(item) => drillDownToTimeline(drillDownItem(item))}
                />
                {route.annual.layout === 'wheel' ? (
                  <AnnualWheelSvg
                    year={route.annual.year}
                    today={today}
                    items={annualItems}
                    opsHolidays={opsHolidays}
                    weekHeat={weekHeat}
                    warningCount={annualWarningCount}
                    reminderCount={annualReminderCount}
                    selectedItemId={selectedPeriodId}
                    onSelectItem={(item) => setPanel({ kind: 'period-edit', itemId: item.id })}
                    onDrillDownQuarter={(q) => drillDownToTimeline(drillDownQuarter(route.annual.year, q))}
                    onDrillDownMonth={(m) => drillDownToTimeline(drillDownMonth(route.annual.year, m))}
                    onDrillDownWeek={(ws) => drillDownToTimeline(drillDownWeek(ws))}
                    onDrillDownItem={(it) => drillDownToTimeline(drillDownItem(it))}
                    onOpenHolidays={() => setPanel({ kind: 'holidays' })}
                  />
                ) : (
                  <SwimlaneView
                    year={route.annual.year}
                    today={today}
                    opsCalendarCode={opsCalendarCode}
                    items={annualItems}
                    opsHolidays={opsHolidays}
                    weekHeat={weekHeat}
                    selectedItemId={selectedPeriodId}
                    onSelectItem={(item) => setPanel({ kind: 'period-edit', itemId: item.id })}
                    onDrillDownQuarter={(q) => drillDownToTimeline(drillDownQuarter(route.annual.year, q))}
                    onDrillDownMonth={(m) => drillDownToTimeline(drillDownMonth(route.annual.year, m))}
                    onDrillDownWeek={(ws) => drillDownToTimeline(drillDownWeek(ws))}
                    onOpenHolidays={() => setPanel({ kind: 'holidays' })}
                  />
                )}
              </div>
            )
          ) : (
            !workspace.isError && <p className="p-6 text-sm text-slate-500">{t('app.connecting')}</p>
          )}
        </main>

        {snapshot && panel?.kind === 'deploy' && (
          <DeployPanel
            key={panel.date}
            deployDate={panel.date}
            snapshot={snapshot}
            evaluation={timelineFindings.data}
            names={names}
            writer={writer}
            onClose={() => setPanel(null)}
          />
        )}
        {panel?.kind === 'findings' && (
          <FindingsPanel
            date={panel.date}
            evaluation={timelineFindings.data}
            names={names}
            onShowAll={() => setPanel({ kind: 'findings', date: null })}
            onOpenSlot={(date) => setPanel({ kind: 'deploy', date })}
            onClose={() => setPanel(null)}
          />
        )}
        {snapshot && (panel?.kind === 'period-new' || panel?.kind === 'period-edit') && (
          <PeriodPanel
            key={panel.kind === 'period-new' ? 'new' : panel.itemId}
            item={panel.kind === 'period-edit' ? selectedPeriodItem : null}
            isNew={panel.kind === 'period-new'}
            defaultYear={annualView.year}
            roles={options.roles}
            writer={writer}
            onSaved={(saved) => setPanel({ kind: 'period-edit', itemId: saved.id })}
            onDrillDown={(it) => drillDownToTimeline(drillDownItem(it))}
            onClose={() => setPanel(null)}
          />
        )}
        {snapshot && panel?.kind === 'bootstrap' && (
          <BootstrapPanel
            currentYear={annualView.year}
            writer={writer}
            onBootstrapped={(bootYear) => setAnnualView({ ...annualView, year: bootYear })}
            onClose={() => setPanel(null)}
          />
        )}
        {snapshot && panel?.kind === 'holidays' && (
          <HolidayPanel
            calendars={snapshot.calendars}
            year={annualView.year}
            defaultCalendarCode={opsCalendarCode}
            writer={writer}
            onClose={() => setPanel(null)}
          />
        )}
        {session && panel?.kind === 'import' && (
          <ImportPanel
            session={session}
            writer={writer}
            onClose={() => setPanel(null)}
          />
        )}
        {session && panel?.kind === 'admin' && (
          <AdminPanel
            session={session}
            writer={writer}
            onWorkspaceReplaced={() => {
              writer.dismissForkedNotice();
            }}
            onClose={() => setPanel(null)}
          />
        )}
      </div>
    </div>
  );
}
