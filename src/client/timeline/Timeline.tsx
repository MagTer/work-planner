import { useMemo, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  addDays,
  dominantAbsence,
  isoWeekLabel,
  isoWeekStart,
  isWeekend,
  type AbsenceStatus,
  type CapacityIndex,
  type DeploySlot,
  type Evaluation,
  type Finding,
  type HolidayEntry,
  type Person,
  type PlanningItem,
  type Severity,
  type WorkspaceSnapshot,
} from '../../shared/index.js';
import type { CapacityResponse } from '../api.js';
import {
  formatDate,
  formatList,
  formatMonth,
  formatNumber,
  formatWeekdayInitial,
  t,
  type MessageKey,
} from '../i18n/index.js';
import { packLanes, type Span } from './lanes.js';
import { coalesceAbsenceRuns, groupPeopleByTeam, partitionRoles } from './people.js';
import {
  ABSENCE_CLASS,
  ABSENCE_STYLE,
  DEPLOY_CLASS,
  SEVERITY_CLASS,
  SEVERITY_PILL_CLASS,
  SEVERITY_RING,
  STREAM_CLASS,
  personAvatarClass,
  personInitials,
  shareStyle,
  worstSeverity,
} from './styles.js';
import { DAY_WIDTH, type Zoom } from './view.js';

export const LABEL_WIDTH = 256;
const LANE_HEIGHT = 22;

export type PaintTool = 'off' | 'erase' | AbsenceStatus;

export interface PaintStroke {
  personId: string;
  startDate: string;
  endDate: string;
}

export interface TimelineProps {
  days: string[];
  zoom: Zoom;
  today: string;
  snapshot: WorkspaceSnapshot;
  index: CapacityIndex;
  capacity: CapacityResponse | undefined;
  evaluation: Evaluation | undefined;
  people: Person[];
  selectedRole?: string | null;
  paintTool: PaintTool;
  busy: boolean;
  onPaint: (stroke: PaintStroke) => void;
  onOpenSlot: (deployDate: string) => void;
  onOpenFindings: (date: string | null) => void;
}

type BandKey = 'operations' | 'capacity' | 'hr' | 'people';

const EVENT_STREAMS = new Set(['impacting_event', 'release', 'freeze_window', 'demo']);
const HR_STREAMS = new Set(['hr', 'ceremony']);
const UNAVAILABLE_KINDS = new Set(['public_holiday', 'company_bridge']);

const STREAM_KEY: Record<PlanningItem['stream'], MessageKey> = {
  demo: 'stream.demo',
  impacting_event: 'stream.impacting_event',
  hr: 'stream.hr',
  ceremony: 'stream.ceremony',
  freeze_window: 'stream.freeze_window',
  release: 'stream.release',
};
export const ABSENCE_KEY: Record<AbsenceStatus, MessageKey> = {
  confirmed: 'absence.confirmed',
  preliminary: 'absence.preliminary',
  half_day: 'absence.half_day',
  parental_leave: 'absence.parental_leave',
  other_leave: 'absence.other_leave',
};
export const DEPLOY_KEY: Record<DeploySlot['status'], MessageKey> = {
  deploy: 'deploy.deploy',
  no_deploy: 'deploy.no_deploy',
  bugfix_only: 'deploy.bugfix_only',
  freeze: 'deploy.freeze',
};

/** One band row: a sticky label on the left and a day grid on the right. */
function Row(props: {
  label: ReactNode;
  title?: string;
  days: number;
  dayWidth: number;
  height: number;
  children?: ReactNode;
  className?: string;
  labelClassName?: string;
  labelStyle?: CSSProperties;
  contentProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  return (
    <div className={`flex border-b border-slate-100 ${props.className ?? ''}`} style={{ height: props.height }}>
      <div
        className={`sticky left-0 z-10 flex shrink-0 items-center overflow-hidden border-r border-slate-200/90 bg-white px-3 text-xs text-slate-700 ${props.labelClassName ?? ''}`}
        style={{ width: LABEL_WIDTH, ...props.labelStyle }}
        title={props.title}
      >
        {props.label}
      </div>
      <div
        {...props.contentProps}
        className={`relative grid ${props.contentProps?.className ?? ''}`}
        style={{
          gridTemplateColumns: `repeat(${props.days}, ${props.dayWidth}px)`,
          gridAutoRows: '100%',
          width: props.days * props.dayWidth,
        }}
      >
        {props.children}
      </div>
    </div>
  );
}

function SectionHeader(props: {
  label: string;
  width: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  return (
    <div className="flex border-b border-slate-200/90 bg-slate-50/95" style={{ width: props.width }}>
      <button
        type="button"
        aria-expanded={!props.collapsed}
        aria-label={t(props.collapsed ? 'band.expand' : 'band.collapse', { band: props.label })}
        onClick={props.onToggle}
        className="sticky left-0 z-10 flex items-center gap-1.5 border-r border-slate-200/90 bg-slate-50/95 px-3 py-1.5 text-left text-[11px] font-semibold tracking-wide text-slate-700 transition-colors hover:bg-slate-100/90"
        style={{ width: LABEL_WIDTH }}
      >
        <span className="w-3 text-[10px] text-slate-400" aria-hidden="true">
          {props.collapsed ? '▸' : '▾'}
        </span>
        <span className="truncate">{props.label}</span>
      </button>
    </div>
  );
}

/** Background day cells (weekends softly shaded, operations red days softly tinted). */
function DayBackground({ days, opsHolidayDates }: { days: string[]; opsHolidayDates: ReadonlySet<string> }) {
  return (
    <>
      {days.map((d, i) => (
        <div
          key={d}
          className={`border-r border-slate-100/80 ${
            opsHolidayDates.has(d)
              ? 'bg-rose-50/45'
              : isWeekend(d)
                ? 'bg-slate-50/80'
                : 'bg-white'
          }`}
          style={{ gridColumn: i + 1, gridRow: 1 }}
        />
      ))}
    </>
  );
}

/** Spans on packed lanes, laid over the day grid. */
function LaneRow<T extends Span & { id: string }>(props: {
  label: ReactNode;
  days: string[];
  dayWidth: number;
  opsHolidayDates: ReadonlySet<string>;
  items: T[];
  render: (
    item: T,
    span: number,
  ) => { className: string; text: string; title: string; dashed?: boolean; accentColor?: string };
  onClick?: (item: T) => void;
}) {
  const from = props.days[0]!;
  const to = props.days[props.days.length - 1]!;
  const { placed, laneCount } = packLanes(props.items, from, to);
  const height = Math.max(1, laneCount) * LANE_HEIGHT + 6;
  return (
    <Row label={props.label} days={props.days.length} dayWidth={props.dayWidth} height={height}>
      <DayBackground days={props.days} opsHolidayDates={props.opsHolidayDates} />
      {placed.map((p) => {
        const r = props.render(p.item, p.span);
        return (
          <button
            type="button"
            key={p.item.id}
            title={r.title}
            onClick={props.onClick ? () => props.onClick!(p.item) : undefined}
            className={`absolute flex items-center gap-1.5 truncate rounded-md border px-1.5 text-left text-[11px] font-medium leading-[18px] ${r.className} ${
              r.dashed ? 'border-dashed' : ''
            } ${props.onClick ? 'cursor-pointer transition-opacity hover:opacity-90' : 'cursor-default'}`}
            style={{
              left: p.startCol * props.dayWidth + 1,
              width: p.span * props.dayWidth - 2,
              top: 3 + p.lane * LANE_HEIGHT,
              height: LANE_HEIGHT - 2,
            }}
          >
            {r.accentColor && p.span * props.dayWidth >= 36 && (
              <span
                className="inline-block h-2 w-2 shrink-0 rounded-full"
                style={{ backgroundColor: r.accentColor }}
                aria-hidden="true"
              />
            )}
            <span className="truncate">{p.span * props.dayWidth >= 24 ? r.text : ''}</span>
          </button>
        );
      })}
    </Row>
  );
}

export function Timeline(props: TimelineProps) {
  const { days, zoom, snapshot, index, capacity, evaluation } = props;
  const dw = DAY_WIDTH[zoom];
  const n = days.length;
  const width = LABEL_WIDTH + n * dw;
  const from = days[0]!;
  const to = days[n - 1]!;
  const wide = zoom === '2w';
  const narrow = zoom === 'quarter';

  const [collapsedBands, setCollapsedBands] = useState<Record<BandKey, boolean>>({
    operations: false,
    capacity: false,
    hr: false,
    people: false,
  });
  const [showOtherRoles, setShowOtherRoles] = useState(false);
  const [collapsedTeams, setCollapsedTeams] = useState<ReadonlySet<string>>(() => new Set());

  const toggleBand = (band: BandKey) =>
    setCollapsedBands((prev) => ({ ...prev, [band]: !prev[band] }));
  const toggleTeam = (key: string) =>
    setCollapsedTeams((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const teamsById = index.teamsById;
  const findings = evaluation?.findings ?? [];

  const lookups = useMemo(() => {
    const byDate = new Map<string, Finding[]>();
    const bySlot = new Map<string, Severity[]>();
    const byRoleDate = new Map<string, Severity[]>();
    // Keyed by team and date: the developer row shows the week's earliest lead team (K3), and a
    // later deploy that week with another team must not ring that team's numbers (PR #8 review).
    const lowCapacityByTeamDate = new Map<string, Severity[]>();
    for (const f of findings) {
      byDate.set(f.date, [...(byDate.get(f.date) ?? []), f]);
      if ('slotId' in f.details) bySlot.set(f.details.slotId, [...(bySlot.get(f.details.slotId) ?? []), f.severity]);
      if (f.rule === 'role_floor_breach') {
        const k = `${f.details.role}|${f.date}`;
        byRoleDate.set(k, [...(byRoleDate.get(k) ?? []), f.severity]);
      }
      if (f.rule === 'deploy_team_low_capacity' && f.details.reason === 'below_min_devs') {
        const k = `${f.details.teamId}|${f.date}`;
        lowCapacityByTeamDate.set(k, [...(lowCapacityByTeamDate.get(k) ?? []), f.severity]);
      }
    }
    return { byDate, bySlot, byRoleDate, lowCapacityByTeamDate };
  }, [findings]);

  const slotsInView = useMemo(
    () => snapshot.deploySlots.filter((s) => s.deployDate >= from && s.deployDate <= to),
    [snapshot.deploySlots, from, to],
  );
  const slotDatesInView = useMemo(
    () => new Set(slotsInView.map((s) => s.deployDate)),
    [slotsInView],
  );

  // The active deploy team of a week is the lead team of that week's earliest slot with one (K3).
  const leadSlotByWeek = useMemo(() => {
    const m = new Map<string, DeploySlot>();
    for (const s of [...snapshot.deploySlots].sort((a, b) => a.deployDate.localeCompare(b.deployDate))) {
      const wk = isoWeekStart(s.deployDate);
      if (s.leadTeamId && !m.has(wk)) m.set(wk, s);
    }
    return m;
  }, [snapshot.deploySlots]);

  const capacityByDate = useMemo(() => new Map((capacity?.days ?? []).map((d) => [d.date, d])), [capacity]);

  const opsCode = capacity?.operationsCalendarCode ?? index.options.operationsCalendarCode;
  const opsCalendar = snapshot.calendars.find((c) => c.code === opsCode);
  const calendarById = useMemo(() => new Map(snapshot.calendars.map((c) => [c.id, c])), [snapshot.calendars]);

  // Operations-calendar public holidays / bridge days for calm vertical column wash (R4.4).
  const opsHolidayDates = useMemo(() => {
    const set = new Set<string>();
    if (!opsCalendar) return set;
    for (const e of opsCalendar.entries) {
      if (!UNAVAILABLE_KINDS.has(e.kind) || e.endDate < from || e.startDate > to) continue;
      for (const d of days) {
        if (d >= e.startDate && d <= e.endDate) set.add(d);
      }
    }
    return set;
  }, [opsCalendar, days, from, to]);

  // Holidays of every calendar per day, for the header badges (R3.3: multi-country staff).
  const holidaysByDate = useMemo(() => {
    const m = new Map<string, Array<{ code: string; name: string }>>();
    for (const cal of snapshot.calendars) {
      for (const e of cal.entries) {
        if (!UNAVAILABLE_KINDS.has(e.kind) || e.endDate < from || e.startDate > to) continue;
        for (const d of days) {
          if (d < e.startDate || d > e.endDate) continue;
          m.set(d, [...(m.get(d) ?? []), { code: cal.code, name: e.name }]);
        }
      }
    }
    return m;
  }, [snapshot.calendars, days, from, to]);

  const roleFloors = useMemo(
    () => new Map(snapshot.roleCapacityRules.map((r) => [r.role, r])),
    [snapshot.roleCapacityRules],
  );
  const floorRoleSet = useMemo(() => new Set(roleFloors.keys()), [roleFloors]);
  const allRoles = useMemo(() => capacity?.days[0]?.roles.map((r) => r.role) ?? [], [capacity]);
  const { primary: primaryRoles, secondary: secondaryRoles } = useMemo(
    () => partitionRoles(allRoles, floorRoleSet, findings, props.selectedRole ?? null),
    [allRoles, floorRoleSet, findings, props.selectedRole],
  );
  const visibleRoles = useMemo(
    () => (showOtherRoles ? [...primaryRoles, ...secondaryRoles] : primaryRoles),
    [primaryRoles, secondaryRoles, showOtherRoles],
  );

  const teamGroups = useMemo(
    () => groupPeopleByTeam(props.people, snapshot.teams),
    [props.people, snapshot.teams],
  );

  // --- paint stroke (People band) ---
  const [stroke, setStroke] = useState<{ personId: string; start: number; end: number } | null>(null);
  const colAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - rect.left) / dw)));
  };
  const painting = props.paintTool !== 'off' && !props.busy;

  const todayIdx = days.indexOf(props.today);
  const rowHeight = wide ? 32 : 26;
  const capacityRowHeight = narrow ? 20 : 24;

  // --- header: months and weeks as spans ---
  const monthSpans: Array<{ key: string; label: string; start: number; span: number }> = [];
  const weekSpans: Array<{ key: string; label: string; start: number; span: number }> = [];
  days.forEach((d, i) => {
    const m = d.slice(0, 7);
    const lastM = monthSpans[monthSpans.length - 1];
    if (lastM && lastM.key === m) lastM.span += 1;
    else monthSpans.push({ key: m, label: formatMonth(d), start: i, span: 1 });
    const w = isoWeekLabel(d);
    const lastW = weekSpans[weekSpans.length - 1];
    if (lastW && lastW.key === w) lastW.span += 1;
    else weekSpans.push({ key: w, label: t('header.week', { week: w.slice(-2) }), start: i, span: 1 });
  });

  const describeItem = (item: PlanningItem) => {
    const base = t('cell.itemRange', { title: item.title, from: formatDate(item.startDate), to: formatDate(item.endDate) });
    const withStream = t('cell.streamItem', { stream: t(STREAM_KEY[item.stream]), text: base });
    return item.isTentative ? t('cell.tentative', { title: withStream }) : withStream;
  };

  const reminderMarks = snapshot.planningItems.flatMap((item) => {
    const marks: Array<{ id: string; startDate: string; endDate: string; kind: 'reminder' | 'deadline'; item: PlanningItem }> = [];
    if (item.reminderDate && item.reminderDate >= from && item.reminderDate <= to) {
      marks.push({ id: `${item.id}:r`, startDate: item.reminderDate, endDate: item.reminderDate, kind: 'reminder', item });
    }
    if (item.deadlineDate && item.deadlineDate >= from && item.deadlineDate <= to) {
      marks.push({ id: `${item.id}:d`, startDate: item.deadlineDate, endDate: item.deadlineDate, kind: 'deadline', item });
    }
    return marks;
  });

  const leadWeekSpans = [...new Set(days.map(isoWeekStart))].flatMap((wk) => {
    const s = leadSlotByWeek.get(wk);
    return s ? [{ id: s.id, startDate: wk, endDate: addDays(wk, 6), slot: s }] : [];
  });

  const dayBeforeView = addDays(from, -1);
  const dayAfterView = addDays(to, 1);

  return (
    <div className="p-3 sm:p-4">
      <div
        className="relative inline-block rounded-xl border border-slate-200/90 bg-white shadow-xs"
        style={{ width }}
      >
        {todayIdx >= 0 && (
          <div
            aria-hidden
            className="pointer-events-none absolute top-0 bottom-0 z-[6] border-x-2 border-sky-500/45 bg-sky-500/[0.03]"
            style={{ left: LABEL_WIDTH + todayIdx * dw, width: dw }}
          />
        )}

        {/* Sticky Calendar Header with folded date-level warning indicators (R3.1) */}
        <div className="sticky top-0 z-20 rounded-t-xl border-b border-slate-200/90 bg-white/95 shadow-2xs backdrop-blur-xs">
          <Row label="" days={n} dayWidth={dw} height={22} labelClassName="rounded-tl-xl bg-white/95">
            {monthSpans.map((m) => (
              <div
                key={m.key}
                className="flex items-center truncate border-r border-slate-200 px-2 text-[11px] font-semibold text-slate-800"
                style={{ gridColumn: `${m.start + 1} / span ${m.span}` }}
              >
                {m.span * dw >= 60 ? m.label : ''}
              </div>
            ))}
          </Row>
          <Row label="" days={n} dayWidth={dw} height={20} labelClassName="bg-white/95">
            {weekSpans.map((w) => (
              <div
                key={w.key}
                className="flex items-center truncate border-r border-slate-200 px-1.5 text-[10px] font-medium text-slate-500 tabular-nums"
                style={{ gridColumn: `${w.start + 1} / span ${w.span}` }}
                title={w.key}
              >
                {w.label}
              </div>
            ))}
          </Row>
          <Row label="" days={n} dayWidth={dw} height={narrow ? 28 : 42} labelClassName="bg-white/95">
            {days.map((d, i) => {
              const fs = lookups.byDate.get(d);
              const sev = fs && fs.length > 0 ? worstSeverity(fs.map((f) => f.severity)) : null;
              const isToday = d === props.today;
              const weekend = isWeekend(d);
              return (
                <div
                  key={d}
                  title={formatDate(d)}
                  className={`flex flex-col items-center justify-center gap-0.5 border-r border-slate-100 text-[10px] leading-tight tabular-nums ${
                    opsHolidayDates.has(d)
                      ? 'bg-rose-50/55 text-rose-700'
                      : weekend
                        ? 'bg-slate-50/90 text-slate-400'
                        : 'text-slate-600'
                  } ${isToday ? 'bg-sky-50/90 font-semibold text-sky-900' : ''}`}
                  style={{ gridColumn: i + 1 }}
                >
                  {!narrow && (
                    <span className={isToday ? 'text-[9px] font-semibold text-sky-700' : 'text-[9px] text-slate-400'}>
                      {formatWeekdayInitial(d)}
                    </span>
                  )}
                  <span
                    className={
                      isToday && !narrow
                        ? 'rounded-full bg-sky-600 px-1.5 py-0.5 text-[10px] leading-none font-bold text-white'
                        : ''
                    }
                  >
                    {Number(d.slice(8))}
                  </span>
                  {fs && fs.length > 0 && sev && (
                    <button
                      type="button"
                      onClick={() => props.onOpenFindings(d)}
                      aria-label={t('header.dayWarnings', { date: formatDate(d), count: fs.length })}
                      title={t('header.dayWarnings', { date: formatDate(d), count: fs.length })}
                      className={
                        narrow
                          ? `h-2 w-2 cursor-pointer rounded-full ${
                              sev === 'error'
                                ? 'bg-red-600'
                                : sev === 'warning'
                                  ? 'bg-amber-400'
                                  : 'bg-sky-400'
                            }`
                          : `inline-flex h-3.5 min-w-3.5 cursor-pointer items-center justify-center rounded-full px-1 text-[9px] leading-none font-bold tabular-nums shadow-2xs transition-transform hover:scale-110 ${SEVERITY_CLASS[sev]}`
                      }
                    >
                      {narrow ? '' : fs.length}
                    </button>
                  )}
                </div>
              );
            })}
          </Row>
          <Row
            label={<span className="text-[11px] text-slate-400">{t('header.holidays')}</span>}
            days={n}
            dayWidth={dw}
            height={18}
            className="border-b-0"
            labelClassName="bg-white/95"
          >
            {days.map((d, i) => {
              const hs = holidaysByDate.get(d) ?? [];
              if (hs.length === 0) return <div key={d} style={{ gridColumn: i + 1 }} />;
              const codes = [...new Set(hs.map((h) => h.code))];
              return (
                <div
                  key={d}
                  title={t('header.holidaysOn', {
                    list: formatList(hs.map((h) => t('cell.holiday', { name: h.name, code: h.code }))),
                  })}
                  className="flex items-center justify-center gap-0.5 overflow-hidden"
                  style={{ gridColumn: i + 1 }}
                >
                  {narrow ? (
                    <span className="h-1.5 w-1.5 rounded-full bg-rose-400" />
                  ) : (
                    codes.slice(0, wide ? 3 : 1).map((c) => (
                      <span
                        key={c}
                        className="rounded bg-rose-50 px-1 text-[9px] font-semibold text-rose-700 ring-1 ring-inset ring-rose-200"
                      >
                        {codes.length > 1 && !wide ? `${codes.length}` : c}
                      </span>
                    ))
                  )}
                </div>
              );
            })}
          </Row>
        </div>

        {/* 1. Operations */}
        <SectionHeader
          label={t('band.operations')}
          width={width}
          collapsed={collapsedBands.operations}
          onToggle={() => toggleBand('operations')}
        />
        {!collapsedBands.operations && (
          <>
            {opsCalendar ? (
              <LaneRow
                label={<span className="text-slate-600">{t('row.holidays', { code: opsCode })}</span>}
                days={days}
                dayWidth={dw}
                opsHolidayDates={opsHolidayDates}
                items={opsCalendar.entries as HolidayEntry[]}
                render={(e) => ({
                  className:
                    e.kind === 'school_break'
                      ? 'border-rose-200 bg-white/90 text-rose-700'
                      : 'border-rose-300 bg-rose-50/95 text-rose-900',
                  dashed: e.kind === 'school_break',
                  text: e.name,
                  title: t('cell.itemRange', {
                    title: e.name,
                    from: formatDate(e.startDate),
                    to: formatDate(e.endDate),
                  }),
                })}
              />
            ) : (
              <Row
                label={<span className="font-semibold text-red-700">{t('row.holidaysMissing', { code: opsCode })}</span>}
                days={n}
                dayWidth={dw}
                height={rowHeight}
              >
                <DayBackground days={days} opsHolidayDates={opsHolidayDates} />
              </Row>
            )}
            <Row label={<span className="font-medium text-slate-700">{t('row.deploys')}</span>} days={n} dayWidth={dw} height={rowHeight}>
              <DayBackground days={days} opsHolidayDates={opsHolidayDates} />
              {slotsInView.map((s) => {
                const i = days.indexOf(s.deployDate);
                const team = s.leadTeamId ? teamsById.get(s.leadTeamId) : undefined;
                const lead = s.leadPersonId ? index.peopleById.get(s.leadPersonId) : undefined;
                const sev = worstSeverity(lookups.bySlot.get(s.id) ?? []);
                return (
                  <button
                    type="button"
                    key={s.id}
                    onClick={() => props.onOpenSlot(s.deployDate)}
                    title={t('cell.slot', {
                      date: formatDate(s.deployDate),
                      status: t(DEPLOY_KEY[s.status]),
                      team: team?.name ?? t('cell.nobody'),
                      lead: lead?.displayName ?? t('cell.nobody'),
                    })}
                    className={`z-[1] m-0.5 flex cursor-pointer items-center justify-center overflow-hidden rounded-md text-[10px] font-semibold transition-transform hover:scale-[1.03] ${
                      DEPLOY_CLASS[s.status]
                    } ${sev ? SEVERITY_RING[sev] : ''}`}
                    style={{ gridColumn: i + 1, gridRow: 1 }}
                  >
                    {narrow
                      ? ''
                      : wide && lead
                        ? t('cell.slotLabel', {
                            team: team?.shortCode ?? t('cell.none'),
                            lead: personInitials(lead.displayName),
                          })
                        : (team?.shortCode ?? t('cell.none'))}
                  </button>
                );
              })}
            </Row>
            <LaneRow
              label={<span className="text-slate-600">{t('row.events')}</span>}
              days={days}
              dayWidth={dw}
              opsHolidayDates={opsHolidayDates}
              items={snapshot.planningItems.filter((i) => EVENT_STREAMS.has(i.stream))}
              render={(item) => ({
                className: STREAM_CLASS[item.stream],
                dashed: item.isTentative,
                text: item.title,
                title: describeItem(item),
              })}
            />
          </>
        )}

        {/* 2. Capacity & Deploy Lead (R2, D2, ADR-003) */}
        <SectionHeader
          label={t('band.capacity')}
          width={width}
          collapsed={collapsedBands.capacity}
          onToggle={() => toggleBand('capacity')}
        />
        {!collapsedBands.capacity && (
          <>
            <LaneRow
              label={<span className="font-medium text-slate-700">{t('row.leadTeam')}</span>}
              days={days}
              dayWidth={dw}
              opsHolidayDates={opsHolidayDates}
              items={leadWeekSpans}
              onClick={(s) => props.onOpenSlot(s.slot.deployDate)}
              render={(s) => {
                const team = teamsById.get(s.slot.leadTeamId!);
                return {
                  className: 'border-slate-200 bg-slate-50/95 text-slate-800 shadow-2xs',
                  accentColor: team?.color,
                  text: team ? t('cell.teamLabel', { code: team.shortCode, name: team.name }) : t('cell.none'),
                  title: team?.name ?? '',
                };
              }}
            />
            <Row
              label={<span className="font-medium text-slate-700">{t('row.leadTeamDevs')}</span>}
              days={n}
              dayWidth={dw}
              height={capacityRowHeight}
            >
              {days.map((d, i) => {
                const teamId = leadSlotByWeek.get(isoWeekStart(d))?.leadTeamId;
                const dev = teamId ? capacityByDate.get(d)?.teams.find((x) => x.teamId === teamId)?.developers : undefined;
                const sev = teamId ? worstSeverity(lookups.lowCapacityByTeamDate.get(`${teamId}|${d}`) ?? []) : null;
                const quietWeekend = isWeekend(d) && !slotDatesInView.has(d) && !sev;

                if (quietWeekend) {
                  return (
                    <div
                      key={d}
                      className="border-r border-slate-100/80 bg-slate-50/80"
                      style={{ gridColumn: i + 1 }}
                    />
                  );
                }

                const share = dev && dev.total > 0 ? dev.confirmed / dev.total : 1;
                const labelText =
                  dev && !narrow
                    ? wide
                      ? t('cell.share', { confirmed: dev.confirmed, total: dev.total })
                      : formatNumber(dev.confirmed)
                    : '';

                return (
                  <div
                    key={d}
                    className={`flex items-center justify-center border-r border-slate-100/80 text-[10px] tabular-nums ${
                      sev && narrow ? SEVERITY_RING[sev] : ''
                    } ${opsHolidayDates.has(d) && !sev ? 'bg-rose-50/35' : ''}`}
                    style={{
                      gridColumn: i + 1,
                      ...(!sev && dev && dev.total > 0 ? shareStyle(share) : {}),
                    }}
                    title={
                      dev
                        ? t('cell.capacity', { confirmed: dev.confirmed, worstCase: dev.worstCase, total: dev.total })
                        : teamId ? undefined : t('cell.noLeadTeam')
                    }
                  >
                    {sev && !narrow ? (
                      <span className={`rounded px-1 py-0.5 leading-none ${SEVERITY_PILL_CLASS[sev]}`}>
                        {labelText}
                      </span>
                    ) : (
                      <span className={share < 1 ? 'font-medium text-slate-700' : 'text-slate-400'}>
                        {labelText}
                      </span>
                    )}
                  </div>
                );
              })}
            </Row>

            {visibleRoles.map((role) => {
              const rule = roleFloors.get(role);
              return (
                <Row
                  key={role}
                  label={
                    <span className={rule ? 'font-medium text-slate-700' : 'text-slate-500'}>
                      {rule
                        ? t('row.roleFloor', {
                            role,
                            weekday: rule.minAvailableWeekdays,
                            deploy: rule.minAvailableDeployDays,
                          })
                        : t('row.role', { role })}
                    </span>
                  }
                  days={n}
                  dayWidth={dw}
                  height={capacityRowHeight}
                >
                  {days.map((d, i) => {
                    const r = capacityByDate.get(d)?.roles.find((x) => x.role === role);
                    const sev = worstSeverity(lookups.byRoleDate.get(`${role}|${d}`) ?? []);
                    const quietWeekend = isWeekend(d) && !slotDatesInView.has(d) && !sev;

                    if (quietWeekend) {
                      return (
                        <div
                          key={d}
                          className="border-r border-slate-100/80 bg-slate-50/80"
                          style={{ gridColumn: i + 1 }}
                        />
                      );
                    }

                    const share = r && r.total > 0 ? r.confirmed / r.total : 1;
                    const labelText =
                      r && !narrow
                        ? wide
                          ? t('cell.share', { confirmed: r.confirmed, total: r.total })
                          : formatNumber(r.confirmed)
                        : '';

                    return (
                      <div
                        key={d}
                        className={`flex items-center justify-center border-r border-slate-100/80 text-[10px] tabular-nums ${
                          sev && narrow ? SEVERITY_RING[sev] : ''
                        } ${opsHolidayDates.has(d) && !sev ? 'bg-rose-50/35' : ''}`}
                        style={{
                          gridColumn: i + 1,
                          ...(!sev && r && r.total > 0 ? shareStyle(share) : {}),
                        }}
                        title={
                          r
                            ? t('cell.capacity', { confirmed: r.confirmed, worstCase: r.worstCase, total: r.total })
                            : ''
                        }
                      >
                        {sev && !narrow ? (
                          <span className={`rounded px-1 py-0.5 leading-none ${SEVERITY_PILL_CLASS[sev]}`}>
                            {labelText}
                          </span>
                        ) : (
                          <span className={share < 1 ? 'font-medium text-slate-700' : 'text-slate-400'}>
                            {labelText}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </Row>
              );
            })}

            {secondaryRoles.length > 0 && (
              <Row
                label={
                  <button
                    type="button"
                    data-testid="toggle-other-roles"
                    aria-expanded={showOtherRoles}
                    onClick={() => setShowOtherRoles((v) => !v)}
                    className="text-left text-[11px] font-medium text-slate-500 transition-colors hover:text-slate-900"
                  >
                    {showOtherRoles
                      ? t('roles.hideMore')
                      : t('roles.showMore', { count: secondaryRoles.length })}
                  </button>
                }
                days={n}
                dayWidth={dw}
                height={24}
                labelClassName="bg-slate-50/60"
              >
                <DayBackground days={days} opsHolidayDates={opsHolidayDates} />
              </Row>
            )}
          </>
        )}

        {/* 3. HR & Reminders */}
        <SectionHeader
          label={t('band.hrReminders')}
          width={width}
          collapsed={collapsedBands.hr}
          onToggle={() => toggleBand('hr')}
        />
        {!collapsedBands.hr && (
          <>
            <LaneRow
              label={<span className="text-slate-600">{t('row.hrItems')}</span>}
              days={days}
              dayWidth={dw}
              opsHolidayDates={opsHolidayDates}
              items={snapshot.planningItems.filter((i) => HR_STREAMS.has(i.stream))}
              render={(item) => ({
                className: STREAM_CLASS[item.stream],
                dashed: item.isTentative,
                text: item.title,
                title: describeItem(item),
              })}
            />
            <LaneRow
              label={<span className="text-slate-600">{t('row.reminders')}</span>}
              days={days}
              dayWidth={dw}
              opsHolidayDates={opsHolidayDates}
              items={reminderMarks}
              render={(m) => ({
                className:
                  m.kind === 'deadline'
                    ? 'border-red-300 bg-red-50 text-red-800 font-semibold'
                    : 'border-sky-300 bg-sky-50 text-sky-900 font-semibold',
                text: t(m.kind === 'deadline' ? 'cell.deadlineMark' : 'cell.reminderMark'),
                title: t(m.kind === 'deadline' ? 'cell.deadline' : 'cell.reminder', { title: m.item.title }),
              })}
            />
          </>
        )}

        {/* 4. Team & Absences (R4) */}
        <SectionHeader
          label={t('band.teamAbsences')}
          width={width}
          collapsed={collapsedBands.people}
          onToggle={() => toggleBand('people')}
        />
        {!collapsedBands.people && (
          <>
            {props.people.length === 0 && (
              <Row
                label={<span className="italic text-slate-500">{t('row.noPeople')}</span>}
                days={n}
                dayWidth={dw}
                height={rowHeight}
              />
            )}

            {teamGroups.map((group) => {
              const teamCollapsed = collapsedTeams.has(group.key);
              const stripeColor = group.team?.color ?? '#94a3b8';
              const groupTitle = group.team?.name ?? t('team.crossTeam');
              return (
                <div key={group.key}>
                  <Row
                    label={
                      <button
                        type="button"
                        aria-expanded={!teamCollapsed}
                        onClick={() => toggleTeam(group.key)}
                        className="flex w-full items-center gap-1.5 overflow-hidden py-1 text-left text-[11px] font-semibold text-slate-700 transition-colors hover:text-slate-950"
                      >
                        <span className="w-3 text-[10px] text-slate-400" aria-hidden="true">
                          {teamCollapsed ? '▸' : '▾'}
                        </span>
                        <span
                          className="inline-block h-2 w-2 shrink-0 rounded-full"
                          style={{ backgroundColor: stripeColor }}
                          aria-hidden="true"
                        />
                        <span className="truncate tabular-nums">
                          {t('team.groupHeader', { name: groupTitle, count: group.people.length })}
                        </span>
                      </button>
                    }
                    days={n}
                    dayWidth={dw}
                    height={25}
                    labelClassName="bg-slate-50/85"
                    labelStyle={{ borderLeft: `3px solid ${stripeColor}` }}
                  >
                    <DayBackground days={days} opsHolidayDates={opsHolidayDates} />
                  </Row>

                  {!teamCollapsed &&
                    group.people.map((p) => {
                      const cal = calendarById.get(p.calendarId);
                      const teamCodes = p.teams
                        .map((m) => teamsById.get(m.teamId))
                        .filter((x) => x !== undefined)
                        .map((tm) => tm.shortCode);
                      const active = stroke && stroke.personId === p.id ? stroke : null;
                      const lo = active ? Math.min(active.start, active.end) : -1;
                      const hi = active ? Math.max(active.start, active.end) : -1;

                      const statusAt = (date: string): AbsenceStatus | null =>
                        dominantAbsence(index.personDay(p.id, date).reasons)?.status ?? null;
                      const absenceRuns = coalesceAbsenceRuns(days, statusAt, {
                        beforeFirst: statusAt(dayBeforeView),
                        afterLast: statusAt(dayAfterView),
                      });

                      const metaTooltip =
                        teamCodes.length > 0
                          ? t('row.personMetaTeams', {
                              role: p.role,
                              code: cal?.code ?? t('cell.unknown'),
                              teams: teamCodes.join(t('cell.teamJoin')),
                            })
                          : t('row.personMeta', { role: p.role, code: cal?.code ?? t('cell.unknown') });
                      const baseTitle = p.managerName
                        ? t('row.personTitleManager', {
                            name: p.displayName,
                            role: metaTooltip,
                            manager: p.managerName,
                          })
                        : t('row.personTitle', { name: p.displayName, role: metaTooltip });

                      return (
                        <Row
                          key={p.id}
                          label={
                            <div className="flex w-full items-center gap-2 overflow-hidden">
                              <span
                                className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[9px] font-semibold ring-1 ${personAvatarClass(p.displayName)}`}
                                aria-hidden="true"
                              >
                                {personInitials(p.displayName)}
                              </span>
                              <span className="min-w-0 flex-1 truncate font-medium text-slate-900">
                                {p.displayName}
                              </span>
                              <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500">
                                {t('row.personMeta', {
                                  role: p.role,
                                  code: cal?.code ?? t('cell.unknown'),
                                })}
                              </span>
                            </div>
                          }
                          title={baseTitle}
                          days={n}
                          dayWidth={dw}
                          height={rowHeight}
                          labelStyle={{ borderLeft: `3px solid ${stripeColor}` }}
                          contentProps={{
                            className: painting ? 'cursor-crosshair touch-none select-none' : '',
                            onPointerDown: (e) => {
                              if (!painting || e.button !== 0) return;
                              e.currentTarget.setPointerCapture(e.pointerId);
                              const c = colAt(e);
                              setStroke({ personId: p.id, start: c, end: c });
                            },
                            onPointerMove: (e) => {
                              if (!active) return;
                              const c = colAt(e);
                              if (c !== active.end) setStroke({ ...active, end: c });
                            },
                            onPointerUp: () => {
                              if (!active) return;
                              setStroke(null);
                              props.onPaint({ personId: p.id, startDate: days[lo]!, endDate: days[hi]! });
                            },
                            onPointerCancel: () => setStroke(null),
                          }}
                        >
                          {days.map((d, i) => {
                            const pd = index.personDay(p.id, d);
                            const absence = dominantAbsence(pd.reasons);
                            const holiday = pd.reasons.find((r) => r.kind === 'holiday');
                            const isLocalNonOpsHoliday =
                              Boolean(holiday && holiday.kind === 'holiday') && !opsHolidayDates.has(d);
                            const reasonText = pd.reasons.length
                              ? formatList(
                                  pd.reasons.map((r) =>
                                    r.kind === 'holiday'
                                      ? t('cell.holiday', { name: r.name, code: r.calendarCode })
                                      : t(ABSENCE_KEY[r.status]),
                                  ),
                                )
                              : t('cell.available');
                            const inStroke = i >= lo && i <= hi;

                            return (
                              <div
                                key={d}
                                title={t('cell.personDay', {
                                  name: p.displayName,
                                  date: formatDate(d),
                                  reasons: reasonText,
                                })}
                                className={`relative border-r border-slate-100/80 ${
                                  opsHolidayDates.has(d)
                                    ? 'bg-rose-50/50'
                                    : isLocalNonOpsHoliday
                                      ? 'bg-rose-50/70'
                                      : isWeekend(d)
                                        ? 'bg-slate-50/80'
                                        : 'bg-white'
                                }`}
                                style={{ gridColumn: i + 1, gridRow: 1 }}
                              >
                                {isLocalNonOpsHoliday && holiday?.kind === 'holiday' && !absence && (
                                  <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[9px] font-medium text-rose-400">
                                    {narrow ? '·' : holiday.calendarCode}
                                  </span>
                                )}
                                {inStroke && (
                                  <div
                                    className={`pointer-events-none absolute inset-0 z-[3] ${
                                      props.paintTool === 'erase'
                                        ? 'bg-white/75 ring-2 ring-inset ring-red-500'
                                        : 'bg-sky-500/10 ring-2 ring-inset ring-sky-600'
                                    }`}
                                  />
                                )}
                              </div>
                            );
                          })}

                          {/* Coalesced continuous rounded absence bars (R4.3) */}
                          {absenceRuns.map((run) => {
                            const leftOffset = run.clippedStart ? 0 : 2;
                            const rightTrim = run.clippedEnd ? 0 : 2;
                            const barWidth = Math.max(2, run.span * dw - leftOffset - rightTrim);
                            const roundLeft = run.clippedStart ? 'rounded-l-none' : 'rounded-l-md';
                            const roundRight = run.clippedEnd ? 'rounded-r-none' : 'rounded-r-md';
                            return (
                              <div
                                key={`${run.startCol}-${run.status}`}
                                aria-hidden="true"
                                className={`pointer-events-none absolute top-1 bottom-1 z-[2] flex items-center overflow-hidden px-1.5 text-[10px] font-medium shadow-2xs ${roundLeft} ${roundRight} ${ABSENCE_CLASS[run.status]}`}
                                style={{
                                  left: run.startCol * dw + leftOffset,
                                  width: barWidth,
                                  ...ABSENCE_STYLE[run.status],
                                }}
                              >
                                {barWidth >= 56 && !narrow ? (
                                  <span className="truncate">{t(ABSENCE_KEY[run.status])}</span>
                                ) : null}
                              </div>
                            );
                          })}
                        </Row>
                      );
                    })}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}
