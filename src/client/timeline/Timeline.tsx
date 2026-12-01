import { useMemo, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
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
import {
  ABSENCE_CLASS,
  ABSENCE_STYLE,
  DEPLOY_CLASS,
  SEVERITY_CLASS,
  SEVERITY_RING,
  STREAM_CLASS,
  shareStyle,
  worstSeverity,
} from './styles.js';
import { DAY_WIDTH, type Zoom } from './view.js';

export const LABEL_WIDTH = 232;
const LANE_HEIGHT = 20;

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
  paintTool: PaintTool;
  busy: boolean;
  onPaint: (stroke: PaintStroke) => void;
  onOpenSlot: (deployDate: string) => void;
  onOpenFindings: (date: string | null) => void;
}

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

function initials(name: string): string {
  return name
    .split(/[\s-]+/)
    .filter(Boolean)
    .map((p) => p[0]!.toUpperCase())
    .slice(0, 2)
    .join('');
}

/** One band row: a sticky label on the left and a day grid on the right. */
function Row(props: {
  label: ReactNode;
  title?: string;
  days: number;
  dayWidth: number;
  height: number;
  children?: ReactNode;
  className?: string;
  contentProps?: React.HTMLAttributes<HTMLDivElement>;
}) {
  return (
    <div className={`flex border-b border-slate-200 ${props.className ?? ''}`} style={{ height: props.height }}>
      <div
        className="sticky left-0 z-10 flex shrink-0 items-center overflow-hidden border-r border-slate-200 bg-white px-2 text-xs text-slate-700"
        style={{ width: LABEL_WIDTH }}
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

function BandTitle({ label, width }: { label: string; width: number }) {
  return (
    <div className="flex border-b border-slate-300 bg-slate-100" style={{ width }}>
      <div
        className="sticky left-0 z-10 bg-slate-100 px-2 py-1 text-[11px] font-semibold tracking-wide text-slate-600 uppercase"
        style={{ width: LABEL_WIDTH }}
      >
        {label}
      </div>
    </div>
  );
}

/** Background day cells (weekends shaded) for a row whose content is placed on top. */
function DayBackground({ days }: { days: string[] }) {
  return (
    <>
      {days.map((d, i) => (
        <div
          key={d}
          className={`border-r border-slate-100 ${isWeekend(d) ? 'bg-slate-100' : ''}`}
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
  items: T[];
  render: (item: T, span: number) => { className: string; text: string; title: string; dashed?: boolean };
  onClick?: (item: T) => void;
}) {
  const from = props.days[0]!;
  const to = props.days[props.days.length - 1]!;
  const { placed, laneCount } = packLanes(props.items, from, to);
  const height = Math.max(1, laneCount) * LANE_HEIGHT + 6;
  return (
    <Row label={props.label} days={props.days.length} dayWidth={props.dayWidth} height={height}>
      <DayBackground days={props.days} />
      {placed.map((p) => {
        const r = props.render(p.item, p.span);
        return (
          <button
            type="button"
            key={p.item.id}
            title={r.title}
            onClick={props.onClick ? () => props.onClick!(p.item) : undefined}
            className={`absolute truncate rounded-sm border px-1 text-left text-[11px] leading-[18px] ${r.className} ${
              r.dashed ? 'border-dashed' : ''
            } ${props.onClick ? 'cursor-pointer' : 'cursor-default'}`}
            style={{
              left: p.startCol * props.dayWidth + 1,
              width: p.span * props.dayWidth - 2,
              top: 3 + p.lane * LANE_HEIGHT,
              height: LANE_HEIGHT - 2,
            }}
          >
            {p.span * props.dayWidth >= 24 ? r.text : ''}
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

  // The active deploy team of a week is the lead team of that week's earliest slot with one (K3
  // in plan §8). The lane and the developer row both read this map, so they cannot disagree.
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
  const roles = capacity?.days[0]?.roles.map((r) => r.role) ?? [];
  const sortedRoles = [...roles].sort(
    (a, b) => Number(roleFloors.has(b)) - Number(roleFloors.has(a)) || a.localeCompare(b),
  );

  // --- paint stroke (People band) ---
  const [stroke, setStroke] = useState<{ personId: string; start: number; end: number } | null>(null);
  const colAt = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return Math.max(0, Math.min(n - 1, Math.floor((e.clientX - rect.left) / dw)));
  };
  const painting = props.paintTool !== 'off' && !props.busy;

  const todayIdx = days.indexOf(props.today);
  const rowHeight = wide ? 30 : 24;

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

  return (
    <div className="relative" style={{ width }}>
      {todayIdx >= 0 && (
        <div
          aria-hidden
          className="pointer-events-none absolute top-0 bottom-0 z-[5] border-x-2 border-sky-500/60"
          style={{ left: LABEL_WIDTH + todayIdx * dw, width: dw }}
        />
      )}

      {/* Header */}
      <div className="sticky top-0 z-20 bg-white shadow-sm">
        <Row label="" days={n} dayWidth={dw} height={22}>
          {monthSpans.map((m) => (
            <div
              key={m.key}
              className="truncate border-r border-slate-300 px-1 text-[11px] font-semibold text-slate-700"
              style={{ gridColumn: `${m.start + 1} / span ${m.span}` }}
            >
              {m.span * dw >= 60 ? m.label : ''}
            </div>
          ))}
        </Row>
        <Row label="" days={n} dayWidth={dw} height={20}>
          {weekSpans.map((w) => (
            <div
              key={w.key}
              className="truncate border-r border-slate-300 px-1 text-[11px] text-slate-500"
              style={{ gridColumn: `${w.start + 1} / span ${w.span}` }}
              title={w.key}
            >
              {w.label}
            </div>
          ))}
        </Row>
        <Row label="" days={n} dayWidth={dw} height={narrow ? 18 : 32}>
          {days.map((d, i) => (
            <div
              key={d}
              title={formatDate(d)}
              className={`flex flex-col items-center justify-center border-r border-slate-100 text-[10px] leading-tight ${
                isWeekend(d) ? 'bg-slate-100 text-slate-400' : 'text-slate-600'
              } ${d === props.today ? 'bg-sky-100 font-bold text-sky-800' : ''}`}
              style={{ gridColumn: i + 1 }}
            >
              {!narrow && <span>{formatWeekdayInitial(d)}</span>}
              <span>{Number(d.slice(8))}</span>
            </div>
          ))}
        </Row>
        <Row label={<span className="text-slate-400">{t('header.holidays')}</span>} days={n} dayWidth={dw} height={18}>
          {days.map((d, i) => {
            const hs = holidaysByDate.get(d) ?? [];
            if (hs.length === 0) return <div key={d} style={{ gridColumn: i + 1 }} />;
            const codes = [...new Set(hs.map((h) => h.code))];
            return (
              <div
                key={d}
                title={t('header.holidaysOn', { list: formatList(hs.map((h) => t('cell.holiday', { name: h.name, code: h.code }))) })}
                className="flex items-center justify-center gap-px overflow-hidden"
                style={{ gridColumn: i + 1 }}
              >
                {narrow ? (
                  <span className="h-2 w-2 rounded-full bg-rose-500" />
                ) : (
                  codes.slice(0, wide ? 3 : 1).map((c) => (
                    <span key={c} className="rounded bg-rose-100 px-0.5 text-[9px] font-semibold text-rose-800">
                      {codes.length > 1 && !wide ? `${codes.length}` : c}
                    </span>
                  ))
                )}
              </div>
            );
          })}
        </Row>
      </div>

      {/* Operations */}
      <BandTitle label={t('band.operations')} width={width} />
      {opsCalendar ? (
        <LaneRow
          label={t('row.holidays', { code: opsCode })}
          days={days}
          dayWidth={dw}
          items={opsCalendar.entries as HolidayEntry[]}
          render={(e) => ({
            className:
              e.kind === 'school_break'
                ? 'border-rose-200 bg-white text-rose-700'
                : 'border-rose-400 bg-rose-200 text-rose-950',
            dashed: e.kind === 'school_break',
            text: e.name,
            title: t('cell.itemRange', { title: e.name, from: formatDate(e.startDate), to: formatDate(e.endDate) }),
          })}
        />
      ) : (
        <Row label={<span className="font-semibold text-red-700">{t('row.holidaysMissing', { code: opsCode })}</span>} days={n} dayWidth={dw} height={rowHeight}>
          <DayBackground days={days} />
        </Row>
      )}
      <Row label={t('row.deploys')} days={n} dayWidth={dw} height={rowHeight}>
        <DayBackground days={days} />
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
              className={`z-[1] m-px flex cursor-pointer items-center justify-center overflow-hidden rounded-sm text-[10px] font-semibold ${
                DEPLOY_CLASS[s.status]
              } ${sev ? SEVERITY_RING[sev] : ''}`}
              style={{ gridColumn: i + 1, gridRow: 1 }}
            >
              {narrow
                ? ''
                : wide && lead
                  ? t('cell.slotLabel', { team: team?.shortCode ?? t('cell.none'), lead: initials(lead.displayName) })
                  : (team?.shortCode ?? t('cell.none'))}
            </button>
          );
        })}
      </Row>
      <LaneRow
        label={t('row.events')}
        days={days}
        dayWidth={dw}
        items={snapshot.planningItems.filter((i) => EVENT_STREAMS.has(i.stream))}
        render={(item) => ({
          className: STREAM_CLASS[item.stream],
          dashed: item.isTentative,
          text: item.title,
          title: describeItem(item),
        })}
      />

      {/* Collision warnings */}
      <BandTitle label={t('band.collisions')} width={width} />
      <Row
        label={
          <button type="button" className="text-left underline decoration-dotted" onClick={() => props.onOpenFindings(null)}>
            {evaluation ? t('row.warningsCount', { count: evaluation.findings.length }) : t('row.warnings')}
          </button>
        }
        days={n}
        dayWidth={dw}
        height={rowHeight}
      >
        <DayBackground days={days} />
        {days.map((d, i) => {
          const fs = lookups.byDate.get(d);
          if (!fs || fs.length === 0) return null;
          const sev = worstSeverity(fs.map((f) => f.severity))!;
          return (
            <button
              type="button"
              key={d}
              onClick={() => props.onOpenFindings(d)}
              title={t('cell.findings', { count: fs.length })}
              className={`z-[1] m-px flex cursor-pointer items-center justify-center rounded-sm text-[10px] font-bold ${SEVERITY_CLASS[sev]}`}
              style={{ gridColumn: i + 1, gridRow: 1 }}
            >
              {narrow ? '' : fs.length}
            </button>
          );
        })}
      </Row>

      {/* Active deploy team & role availability */}
      <BandTitle label={t('band.availability')} width={width} />
      <LaneRow
        label={t('row.leadTeam')}
        days={days}
        dayWidth={dw}
        items={leadWeekSpans}
        onClick={(s) => props.onOpenSlot(s.slot.deployDate)}
        render={(s) => {
          const team = teamsById.get(s.slot.leadTeamId!);
          return {
            className: 'border-slate-400 bg-white text-slate-800',
            text: team ? t('cell.teamLabel', { code: team.shortCode, name: team.name }) : t('cell.none'),
            title: team?.name ?? '',
          };
        }}
      />
      <Row label={t('row.leadTeamDevs')} days={n} dayWidth={dw} height={rowHeight}>
        {days.map((d, i) => {
          const teamId = leadSlotByWeek.get(isoWeekStart(d))?.leadTeamId;
          const dev = teamId ? capacityByDate.get(d)?.teams.find((x) => x.teamId === teamId)?.developers : undefined;
          const sev = teamId ? worstSeverity(lookups.lowCapacityByTeamDate.get(`${teamId}|${d}`) ?? []) : null;
          return (
            <div
              key={d}
              className={`flex items-center justify-center border-r border-slate-100 text-[10px] text-slate-800 ${
                isWeekend(d) ? 'opacity-40' : ''
              } ${sev ? SEVERITY_RING[sev] : ''}`}
              style={{ gridColumn: i + 1, ...(dev && dev.total > 0 ? shareStyle(dev.confirmed / dev.total) : {}) }}
              title={
                dev
                  ? t('cell.capacity', { confirmed: dev.confirmed, worstCase: dev.worstCase, total: dev.total })
                  : t('cell.noLeadTeam')
              }
            >
              {dev && !narrow ? (wide ? t('cell.share', { confirmed: dev.confirmed, total: dev.total }) : formatNumber(dev.confirmed)) : ''}
            </div>
          );
        })}
      </Row>
      {sortedRoles.map((role) => {
        const rule = roleFloors.get(role);
        return (
          <Row
            key={role}
            label={
              rule
                ? t('row.roleFloor', { role, weekday: rule.minAvailableWeekdays, deploy: rule.minAvailableDeployDays })
                : t('row.role', { role })
            }
            days={n}
            dayWidth={dw}
            height={narrow ? 18 : 22}
          >
            {days.map((d, i) => {
              const r = capacityByDate.get(d)?.roles.find((x) => x.role === role);
              const sev = worstSeverity(lookups.byRoleDate.get(`${role}|${d}`) ?? []);
              return (
                <div
                  key={d}
                  className={`flex items-center justify-center border-r border-slate-100 text-[10px] text-slate-800 ${
                    isWeekend(d) ? 'opacity-40' : ''
                  } ${sev ? SEVERITY_RING[sev] : ''}`}
                  style={{ gridColumn: i + 1, ...(r && r.total > 0 ? shareStyle(r.confirmed / r.total) : {}) }}
                  title={r ? t('cell.capacity', { confirmed: r.confirmed, worstCase: r.worstCase, total: r.total }) : ''}
                >
                  {r && !narrow ? (wide ? t('cell.share', { confirmed: r.confirmed, total: r.total }) : formatNumber(r.confirmed)) : ''}
                </div>
              );
            })}
          </Row>
        );
      })}

      {/* HR */}
      <BandTitle label={t('band.hr')} width={width} />
      <LaneRow
        label={t('row.hrItems')}
        days={days}
        dayWidth={dw}
        items={snapshot.planningItems.filter((i) => HR_STREAMS.has(i.stream))}
        render={(item) => ({
          className: STREAM_CLASS[item.stream],
          dashed: item.isTentative,
          text: item.title,
          title: describeItem(item),
        })}
      />
      <LaneRow
        label={t('row.reminders')}
        days={days}
        dayWidth={dw}
        items={reminderMarks}
        render={(m) => ({
          className: m.kind === 'deadline' ? 'border-red-500 bg-red-100 text-red-900' : 'border-sky-500 bg-sky-100 text-sky-900',
          text: t(m.kind === 'deadline' ? 'cell.deadlineMark' : 'cell.reminderMark'),
          title: t(m.kind === 'deadline' ? 'cell.deadline' : 'cell.reminder', { title: m.item.title }),
        })}
      />

      {/* People / absences */}
      <BandTitle label={t('band.people')} width={width} />
      {props.people.length === 0 && (
        <Row label={<span className="italic text-slate-500">{t('row.noPeople')}</span>} days={n} dayWidth={dw} height={rowHeight} />
      )}
      {props.people.map((p) => {
        const cal = calendarById.get(p.calendarId);
        const teamCodes = p.teams
          .map((m) => teamsById.get(m.teamId))
          .filter((x) => x !== undefined)
          .map((tm) => tm.shortCode);
        const active = stroke && stroke.personId === p.id ? stroke : null;
        const lo = active ? Math.min(active.start, active.end) : -1;
        const hi = active ? Math.max(active.start, active.end) : -1;
        return (
          <Row
            key={p.id}
            label={
              <div className="flex w-full items-center gap-1 overflow-hidden">
                <span className="truncate font-medium text-slate-900">{p.displayName}</span>
                <span className="shrink-0 text-[10px] text-slate-500">
                  {teamCodes.length > 0
                    ? t('row.personMetaTeams', { role: p.role, code: cal?.code ?? t('cell.unknown'), teams: teamCodes.join(t('cell.teamJoin')) })
                    : t('row.personMeta', { role: p.role, code: cal?.code ?? t('cell.unknown') })}
                </span>
              </div>
            }
            title={
              p.managerName
                ? t('row.personTitleManager', { name: p.displayName, role: p.role, manager: p.managerName })
                : t('row.personTitle', { name: p.displayName, role: p.role })
            }
            days={n}
            dayWidth={dw}
            height={rowHeight}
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
                  title={t('cell.personDay', { name: p.displayName, date: formatDate(d), reasons: reasonText })}
                  className={`relative border-r border-slate-100 ${isWeekend(d) ? 'bg-slate-100' : ''}`}
                  style={{ gridColumn: i + 1 }}
                >
                  {absence && (
                    <div
                      className={`absolute inset-x-0 inset-y-1 ${ABSENCE_CLASS[absence.status]}`}
                      style={ABSENCE_STYLE[absence.status]}
                    />
                  )}
                  {holiday && holiday.kind === 'holiday' && !absence && (
                    <div className="absolute inset-x-0 inset-y-1 flex items-center justify-center bg-rose-200 text-[9px] font-semibold text-rose-800">
                      {narrow ? '' : holiday.calendarCode}
                    </div>
                  )}
                  {inStroke && (
                    <div
                      className={`absolute inset-0 ${
                        props.paintTool === 'erase' ? 'bg-white/70 ring-2 ring-inset ring-red-500' : 'ring-2 ring-inset ring-sky-700'
                      }`}
                    />
                  )}
                </div>
              );
            })}
          </Row>
        );
      })}
    </div>
  );
}
