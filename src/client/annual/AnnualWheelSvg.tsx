import { useMemo, useState, type KeyboardEvent } from 'react';
import type { HolidayEntry, PlanningItem } from '../../shared/index.js';
import { formatDate, formatMonthName, formatPercent, formatShortMonth, t, type MessageKey } from '../i18n/index.js';
import {
  dateToAngle,
  describeAnnularSector,
  describeArcStroke,
  heatFill,
  monthEnd,
  monthStart,
  packYearSpans,
  polarToCartesian,
  reminderDeadlineInYear,
  ringForStream,
  spanAngles,
  STREAM_SVG_STYLE,
  yearEnd,
  yearStart,
  type WeekHeatSummary,
  type WheelRingKey,
} from './wheelGeometry.js';

const CX = 380;
const CY = 380;

const RINGS: Record<WheelRingKey, { inner: number; outer: number; bg: string; labelKey: MessageKey }> = {
  hr: { inner: 224, outer: 270, bg: '#ffffff', labelKey: 'annual.ring.hr' },
  releases: { inner: 176, outer: 219, bg: '#f8fafc', labelKey: 'annual.ring.releases' },
  freezes: { inner: 146, outer: 171, bg: '#ffffff', labelKey: 'annual.ring.freezes' },
  ceremonies: { inner: 96, outer: 129, bg: '#f8fafc', labelKey: 'annual.ring.ceremonies' },
};

const HOLIDAY_BAND = { inner: 133, outer: 144 };
const CAPACITY_RING = { inner: 274, outer: 295 };
const MONTH_RING = { inner: 298, outer: 332 };
const QUARTER_RING = { inner: 334, outer: 362 };
const HUB_RADIUS = 90;

const HOLIDAY_FILL: Record<HolidayEntry['kind'], string> = {
  public_holiday: '#f43f5e',
  company_bridge: '#f59e0b',
  school_break: '#38bdf8',
};

type Hovered =
  | { kind: 'quarter'; quarter: 1 | 2 | 3 | 4 }
  | { kind: 'month'; month: number }
  | { kind: 'week'; summary: WeekHeatSummary }
  | { kind: 'item'; item: PlanningItem }
  | { kind: 'holiday'; entry: HolidayEntry }
  | null;

function activateOnKey(e: KeyboardEvent, fn: () => void) {
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    fn();
  }
}

function shortLabel(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, Math.max(3, maxChars - 1))}\u2026`;
}

export function AnnualWheelSvg(props: {
  year: number;
  today: string;
  items: readonly PlanningItem[];
  opsHolidays: readonly HolidayEntry[];
  weekHeat: readonly WeekHeatSummary[];
  warningCount: number;
  reminderCount: number;
  selectedItemId: string | null;
  onSelectItem: (item: PlanningItem) => void;
  onDrillDownQuarter: (quarter: 1 | 2 | 3 | 4) => void;
  onDrillDownMonth: (month1Based: number) => void;
  onDrillDownWeek: (weekStart: string) => void;
  onDrillDownItem: (item: Pick<PlanningItem, 'startDate' | 'endDate'>) => void;
  onOpenHolidays: () => void;
}) {
  const { year, today } = props;
  const [hovered, setHovered] = useState<Hovered>(null);

  const yStart = yearStart(year);
  const yEnd = yearEnd(year);

  // Partition items into the 4 concentric rings and pack overlapping items into sub-lanes.
  const packedByRing = useMemo(() => {
    const groups: Record<WheelRingKey, PlanningItem[]> = {
      hr: [],
      releases: [],
      freezes: [],
      ceremonies: [],
    };
    for (const item of props.items) {
      groups[ringForStream(item.stream)].push(item);
    }
    return {
      hr: packYearSpans(groups.hr, year, 1),
      releases: packYearSpans(groups.releases, year, 1),
      freezes: packYearSpans(groups.freezes, year, 1),
      ceremonies: packYearSpans(groups.ceremonies, year, 1),
    };
  }, [props.items, year]);

  const visibleItemCount =
    packedByRing.hr.placed.length +
    packedByRing.releases.placed.length +
    packedByRing.freezes.placed.length +
    packedByRing.ceremonies.placed.length;

  const yearHolidays = useMemo(
    () => props.opsHolidays.filter((h) => h.startDate <= yEnd && h.endDate >= yStart),
    [props.opsHolidays, yStart, yEnd],
  );

  // Compute reminder->deadline arcs for all items whose reminder or deadline sits in `year`.
  const reminderArcs = useMemo(() => {
    const out: Array<{
      item: PlanningItem;
      radius: number;
      rd: NonNullable<ReturnType<typeof reminderDeadlineInYear>>;
    }> = [];
    for (const ringKey of ['hr', 'releases', 'freezes', 'ceremonies'] as const) {
      const ring = RINGS[ringKey];
      const packed = packedByRing[ringKey];
      const lanes = Math.max(1, packed.laneCount);
      const laneH = (ring.outer - ring.inner - 4) / lanes;
      for (const p of packed.placed) {
        const rd = reminderDeadlineInYear(p.item, year);
        if (!rd) continue;
        const r = ring.outer - 2 - p.lane * laneH - laneH * 0.18;
        out.push({ item: p.item, radius: r, rd });
      }
      // Also include items whose span is outside the year (rare) if their reminder/deadline lands in `year`.
      const seen = new Set(packed.placed.map((p) => p.item.id));
      for (const item of props.items) {
        if (seen.has(item.id) || ringForStream(item.stream) !== ringKey) continue;
        const rd = reminderDeadlineInYear(item, year);
        if (!rd) continue;
        out.push({ item, radius: (ring.inner + ring.outer) / 2, rd });
      }
    }
    return out;
  }, [packedByRing, props.items, year]);

  const todayAngle = today >= yStart && today <= yEnd ? dateToAngle(today, year, false) : null;
  const activeItemId = hovered?.kind === 'item' ? hovered.item.id : props.selectedItemId;

  return (
    <div className="flex flex-col gap-4 p-4 lg:flex-row lg:items-start">
      <div className="flex flex-1 justify-center rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
        <svg
          viewBox="0 0 760 760"
          className="h-auto w-full max-w-[740px] select-none"
          role="group"
          aria-label={t('annual.wheelAria', { year: String(year) })}
        >
          {/* Neutral alternating ring backgrounds */}
          {(['hr', 'releases', 'freezes', 'ceremonies'] as const).map((key) => {
            const r = RINGS[key];
            const mid = (r.inner + r.outer) / 2;
            return (
              <circle
                key={key}
                cx={CX}
                cy={CY}
                r={mid}
                fill="none"
                stroke={r.bg}
                strokeWidth={r.outer - r.inner}
              />
            );
          })}
          {/* Holiday band background */}
          <circle
            cx={CX}
            cy={CY}
            r={(HOLIDAY_BAND.inner + HOLIDAY_BAND.outer) / 2}
            fill="none"
            stroke="#f8fafc"
            strokeWidth={HOLIDAY_BAND.outer - HOLIDAY_BAND.inner}
          />

          {/* Outer Quarter Ring (Q1..Q4) */}
          {([1, 2, 3, 4] as const).map((q) => {
            const qStart = monthStart(year, (q - 1) * 3 + 1);
            const qEnd = monthEnd(year, q * 3);
            const a0 = dateToAngle(qStart, year, false);
            const a1 = dateToAngle(qEnd, year, true);
            const midA = (a0 + a1) / 2;
            const labelPos = polarToCartesian(CX, CY, (QUARTER_RING.inner + QUARTER_RING.outer) / 2, midA);
            const label = t('annual.quarterRange', { quarter: q, year: String(year) });
            return (
              <g
                key={q}
                role="button"
                tabIndex={0}
                aria-label={label}
                className="cursor-pointer focus:outline-none"
                onMouseEnter={() => setHovered({ kind: 'quarter', quarter: q })}
                onFocus={() => setHovered({ kind: 'quarter', quarter: q })}
                onMouseLeave={() => setHovered((h) => (h?.kind === 'quarter' && h.quarter === q ? null : h))}
                onClick={() => props.onDrillDownQuarter(q)}
                onKeyDown={(e) => activateOnKey(e, () => props.onDrillDownQuarter(q))}
              >
                <path
                  d={describeAnnularSector(CX, CY, QUARTER_RING.inner, QUARTER_RING.outer, a0, a1)}
                  fill={q % 2 === 1 ? '#f1f5f9' : '#f8fafc'}
                  stroke="#cbd5e1"
                  strokeWidth={1}
                  className="transition-colors hover:fill-slate-200/70"
                />
                <text
                  x={labelPos.x}
                  y={labelPos.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="pointer-events-none fill-slate-700 text-[12px] font-semibold"
                >
                  {t('annual.quarter', { quarter: q })}
                </text>
              </g>
            );
          })}

          {/* 12-Month Ring */}
          {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => {
            const mStart = monthStart(year, m);
            const mEnd = monthEnd(year, m);
            const a0 = dateToAngle(mStart, year, false);
            const a1 = dateToAngle(mEnd, year, true);
            const midA = (a0 + a1) / 2;
            const labelPos = polarToCartesian(CX, CY, (MONTH_RING.inner + MONTH_RING.outer) / 2, midA);
            const fullMonth = t('annual.monthLabel', { month: formatMonthName(year, m), year: String(year) });
            return (
              <g
                key={m}
                role="button"
                tabIndex={0}
                aria-label={fullMonth}
                className="cursor-pointer focus:outline-none"
                onMouseEnter={() => setHovered({ kind: 'month', month: m })}
                onFocus={() => setHovered({ kind: 'month', month: m })}
                onMouseLeave={() => setHovered((h) => (h?.kind === 'month' && h.month === m ? null : h))}
                onClick={() => props.onDrillDownMonth(m)}
                onKeyDown={(e) => activateOnKey(e, () => props.onDrillDownMonth(m))}
              >
                <path
                  d={describeAnnularSector(CX, CY, MONTH_RING.inner, MONTH_RING.outer, a0, a1)}
                  fill={m % 2 === 1 ? '#ffffff' : '#f8fafc'}
                  stroke="#e2e8f0"
                  strokeWidth={1}
                  className="transition-colors hover:fill-slate-100"
                />
                <text
                  x={labelPos.x}
                  y={labelPos.y}
                  textAnchor="middle"
                  dominantBaseline="central"
                  className="pointer-events-none fill-slate-700 text-[12px] font-medium"
                >
                  {formatShortMonth(year, m)}
                </text>
              </g>
            );
          })}

          {/* Radial month divider hairlines across the data rings */}
          {Array.from({ length: 12 }, (_, idx) => idx + 1).map((m) => {
            const a = dateToAngle(monthStart(year, m), year, false);
            const p0 = polarToCartesian(CX, CY, HUB_RADIUS, a);
            const p1 = polarToCartesian(CX, CY, MONTH_RING.inner, a);
            const isQuarterEdge = (m - 1) % 3 === 0;
            return (
              <line
                key={m}
                x1={p0.x}
                y1={p0.y}
                x2={p1.x}
                y2={p1.y}
                stroke={isQuarterEdge ? '#cbd5e1' : '#e2e8f0'}
                strokeWidth={isQuarterEdge ? 1.1 : 0.7}
                className="pointer-events-none"
              />
            );
          })}

          {/* Concentric ring separator circles */}
          {[HUB_RADIUS, 131, 145, 173, 221, 272, 297].map((r) => (
            <circle
              key={r}
              cx={CX}
              cy={CY}
              r={r}
              fill="none"
              stroke="#e2e8f0"
              strokeWidth={0.8}
              className="pointer-events-none"
            />
          ))}

          {/* Capacity Heat & Warnings Ring (~52 weeks, quiet-when-healthy) */}
          {props.weekHeat.map((w) => {
            const a0 = dateToAngle(w.clippedStart, year, false);
            const a1 = dateToAngle(w.clippedEnd, year, true);
            const midA = (a0 + a1) / 2;
            const dotPos = polarToCartesian(CX, CY, (CAPACITY_RING.inner + CAPACITY_RING.outer) / 2, midA);
            const aria =
              w.confirmedShare !== null
                ? t('annual.inspector.week', {
                    week: w.week.week,
                    from: formatDate(w.week.weekStart),
                    share: formatPercent(w.confirmedShare),
                    worstCase: formatPercent(w.worstCaseShare ?? w.confirmedShare),
                  })
                : t('annual.inspector.weekClosed', {
                    week: w.week.week,
                    from: formatDate(w.week.weekStart),
                  });
            return (
              <g
                key={w.week.weekStart}
                role="button"
                tabIndex={0}
                aria-label={aria}
                className="cursor-pointer focus:outline-none"
                onMouseEnter={() => setHovered({ kind: 'week', summary: w })}
                onFocus={() => setHovered({ kind: 'week', summary: w })}
                onMouseLeave={() =>
                  setHovered((h) => (h?.kind === 'week' && h.summary.week.weekStart === w.week.weekStart ? null : h))
                }
                onClick={() => props.onDrillDownWeek(w.week.weekStart)}
                onKeyDown={(e) => activateOnKey(e, () => props.onDrillDownWeek(w.week.weekStart))}
              >
                <path
                  d={describeAnnularSector(CX, CY, CAPACITY_RING.inner, CAPACITY_RING.outer, a0, a1)}
                  fill={heatFill(w.confirmedShare)}
                  stroke="#e2e8f0"
                  strokeWidth={0.65}
                />
                {w.worstSeverity && w.worstSeverity !== 'info' && (
                  <circle
                    cx={dotPos.x}
                    cy={dotPos.y}
                    r={w.worstSeverity === 'error' ? 4 : 3.4}
                    fill={w.worstSeverity === 'error' ? '#dc2626' : '#f59e0b'}
                    stroke="#ffffff"
                    strokeWidth={1}
                    className="pointer-events-none"
                  />
                )}
              </g>
            );
          })}

          {/* Operations Holiday & School Break Band */}
          {yearHolidays.map((entry) => {
            const { startAngle, endAngle } = spanAngles(entry.startDate, entry.endDate, year, 0.025);
            return (
              <g
                key={entry.id}
                role="button"
                tabIndex={0}
                aria-label={entry.name}
                className="cursor-pointer focus:outline-none"
                onMouseEnter={() => setHovered({ kind: 'holiday', entry })}
                onFocus={() => setHovered({ kind: 'holiday', entry })}
                onMouseLeave={() => setHovered((h) => (h?.kind === 'holiday' && h.entry.id === entry.id ? null : h))}
                onClick={props.onOpenHolidays}
                onKeyDown={(e) => activateOnKey(e, props.onOpenHolidays)}
              >
                <path
                  d={describeAnnularSector(
                    CX,
                    CY,
                    HOLIDAY_BAND.inner + 1,
                    HOLIDAY_BAND.outer - 1,
                    startAngle,
                    endAngle,
                  )}
                  fill={HOLIDAY_FILL[entry.kind]}
                  fillOpacity={entry.kind === 'school_break' ? 0.5 : 0.78}
                  stroke="#ffffff"
                  strokeWidth={0.5}
                />
              </g>
            );
          })}

          {/* 4 Concentric Stream Rings */}
          {(['hr', 'releases', 'freezes', 'ceremonies'] as const).map((ringKey) => {
            const ring = RINGS[ringKey];
            const packed = packedByRing[ringKey];
            const lanes = Math.max(1, packed.laneCount);
            const bandHeight = ring.outer - ring.inner - 4;
            const laneH = bandHeight / lanes;

            return packed.placed.map((p) => {
              const rOuter = ring.outer - 2 - p.lane * laneH;
              const rInner = Math.max(ring.inner + 2, rOuter - laneH + 1.5);
              const { startAngle, endAngle } = spanAngles(p.item.startDate, p.item.endDate, year);
              const sweep = endAngle - startAngle;
              const style = STREAM_SVG_STYLE[p.item.stream];
              const isActive = activeItemId === p.item.id;
              const midA = (startAngle + endAngle) / 2;
              const labelPos = polarToCartesian(CX, CY, (rInner + rOuter) / 2, midA);

              return (
                <g
                  key={p.item.id}
                  role="button"
                  tabIndex={0}
                  aria-label={t('cell.itemRange', {
                    title: p.item.title,
                    from: formatDate(p.item.startDate),
                    to: formatDate(p.item.endDate),
                  })}
                  className="cursor-pointer focus:outline-none"
                  onMouseEnter={() => setHovered({ kind: 'item', item: p.item })}
                  onFocus={() => setHovered({ kind: 'item', item: p.item })}
                  onMouseLeave={() => setHovered((h) => (h?.kind === 'item' && h.item.id === p.item.id ? null : h))}
                  onClick={() => props.onSelectItem(p.item)}
                  onKeyDown={(e) => activateOnKey(e, () => props.onSelectItem(p.item))}
                >
                  <path
                    d={describeAnnularSector(CX, CY, rInner, rOuter, startAngle, endAngle)}
                    fill={style.fill}
                    stroke={isActive ? '#0f172a' : style.stroke}
                    strokeWidth={isActive ? 2 : 1.1}
                    strokeDasharray={p.item.isTentative ? '4 2.5' : undefined}
                  />
                  {sweep >= 0.34 && laneH >= 14 && (
                    <text
                      x={labelPos.x}
                      y={labelPos.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      fill={style.text}
                      className="pointer-events-none text-[10px] font-medium"
                    >
                      {shortLabel(p.item.title, Math.min(18, Math.floor(sweep * 14)))}
                    </text>
                  )}
                </g>
              );
            });
          })}

          {/* Reminder (R) -> Deadline (D) connector arcs (subtler at rest, emphasized when active) */}
          {reminderArcs.map(({ item, radius, rd }) => {
            const isActive = activeItemId === item.id;
            const rPos = rd.reminderDate
              ? polarToCartesian(CX, CY, radius, dateToAngle(rd.reminderDate, year, false))
              : null;
            const dPos = rd.deadlineDate
              ? polarToCartesian(CX, CY, radius, dateToAngle(rd.deadlineDate, year, false))
              : null;
            return (
              <g
                key={`rd-${item.id}`}
                className="pointer-events-none"
                opacity={activeItemId && !isActive ? 0.45 : 1}
              >
                {rd.arcStart && rd.arcEnd && (
                  <path
                    d={describeArcStroke(
                      CX,
                      CY,
                      radius,
                      dateToAngle(rd.arcStart, year, false),
                      dateToAngle(rd.arcEnd, year, false),
                    )}
                    fill="none"
                    stroke={isActive ? '#b45309' : '#94a3b8'}
                    strokeOpacity={isActive ? 0.95 : 0.55}
                    strokeWidth={isActive ? 2.2 : 1.25}
                    strokeDasharray="3 2"
                  />
                )}
                {rPos && (
                  <g>
                    <circle
                      cx={rPos.x}
                      cy={rPos.y}
                      r={isActive ? 6.5 : 4.8}
                      fill="#fef3c7"
                      stroke="#d97706"
                      strokeWidth={1.1}
                    />
                    <text
                      x={rPos.x}
                      y={rPos.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-amber-900 text-[7px] font-bold"
                    >
                      {t('cell.reminderMark')}
                    </text>
                  </g>
                )}
                {dPos && (
                  <g>
                    <circle
                      cx={dPos.x}
                      cy={dPos.y}
                      r={isActive ? 6.5 : 4.8}
                      fill="#dc2626"
                      stroke="#ffffff"
                      strokeWidth={1.1}
                    />
                    <text
                      x={dPos.x}
                      y={dPos.y}
                      textAnchor="middle"
                      dominantBaseline="central"
                      className="fill-white text-[7px] font-bold"
                    >
                      {t('cell.deadlineMark')}
                    </text>
                  </g>
                )}
              </g>
            );
          })}

          {/* Today radial needle */}
          {todayAngle !== null && (
            <g className="pointer-events-none">
              {(() => {
                const p0 = polarToCartesian(CX, CY, HUB_RADIUS, todayAngle);
                const p1 = polarToCartesian(CX, CY, QUARTER_RING.outer + 4, todayAngle);
                return (
                  <>
                    <line x1={p0.x} y1={p0.y} x2={p1.x} y2={p1.y} stroke="#0284c7" strokeWidth={2} />
                    <circle cx={p1.x} cy={p1.y} r={4} fill="#0284c7" stroke="#ffffff" strokeWidth={1.5} />
                  </>
                );
              })()}
            </g>
          )}

          {/* Center Hub */}
          <circle cx={CX} cy={CY} r={HUB_RADIUS} fill="#ffffff" stroke="#e2e8f0" strokeWidth={1.5} />
          <text
            x={CX}
            y={CY - 22}
            textAnchor="middle"
            className="fill-slate-900 text-[28px] font-bold tracking-tight tabular-nums"
          >
            {String(year)}
          </text>
          <text x={CX} y={CY + 4} textAnchor="middle" className="fill-slate-600 text-[11px] tabular-nums">
            {visibleItemCount === 1 ? t('annual.hub.itemsOne') : t('annual.hub.items', { count: visibleItemCount })}
          </text>
          <text
            x={CX}
            y={CY + 20}
            textAnchor="middle"
            className={
              props.warningCount > 0
                ? 'fill-amber-700 text-[11px] font-medium tabular-nums'
                : 'fill-slate-400 text-[11px] tabular-nums'
            }
          >
            {t('annual.hub.warnings', { count: props.warningCount })}
          </text>
          {props.reminderCount > 0 && (
            <text
              x={CX}
              y={CY + 36}
              textAnchor="middle"
              className="fill-sky-700 text-[10px] font-medium tabular-nums"
            >
              {t('annual.hub.reminders', { count: props.reminderCount })}
            </text>
          )}
        </svg>
      </div>

      {/* Right-side Inspector & Legend column */}
      <div className="w-full shrink-0 space-y-3 lg:w-80">
        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            {t('annual.inspector.title')}
          </h2>
          <div className="mt-2.5 text-xs leading-relaxed text-slate-700">
            {hovered === null && <p className="text-slate-500">{t('annual.inspector.empty')}</p>}

            {hovered?.kind === 'quarter' && (
              <p className="font-medium text-slate-900">
                {t('annual.inspector.quarter', {
                  quarter: t('annual.quarterRange', { quarter: hovered.quarter, year: String(year) }),
                })}
              </p>
            )}

            {hovered?.kind === 'month' && (
              <p className="font-medium text-slate-900">
                {t('annual.inspector.month', {
                  month: t('annual.monthLabel', { month: formatMonthName(year, hovered.month), year: String(year) }),
                })}
              </p>
            )}

            {hovered?.kind === 'week' && (
              <div className="space-y-1">
                <p className="font-medium text-slate-900 tabular-nums">
                  {hovered.summary.confirmedShare !== null
                    ? t('annual.inspector.week', {
                        week: hovered.summary.week.week,
                        from: formatDate(hovered.summary.week.weekStart),
                        share: formatPercent(hovered.summary.confirmedShare),
                        worstCase: formatPercent(
                          hovered.summary.worstCaseShare ?? hovered.summary.confirmedShare,
                        ),
                      })
                    : t('annual.inspector.weekClosed', {
                        week: hovered.summary.week.week,
                        from: formatDate(hovered.summary.week.weekStart),
                      })}
                </p>
                <p className={hovered.summary.findingCount > 0 ? 'font-medium text-amber-800' : 'text-slate-500'}>
                  {hovered.summary.findingCount > 0
                    ? t('annual.inspector.weekWarnings', { count: hovered.summary.findingCount })
                    : t('annual.inspector.weekNoWarnings')}
                </p>
                <p className="text-slate-500">{t('annual.inspector.clickTimeline')}</p>
              </div>
            )}

            {hovered?.kind === 'holiday' && (
              <div className="space-y-1">
                <p className="font-semibold text-slate-900">{hovered.entry.name}</p>
                <p className="text-slate-600">
                  {t('annual.inspector.metaPair', {
                    left: t(`holidayKind.${hovered.entry.kind}`),
                    right:
                      hovered.entry.endDate !== hovered.entry.startDate
                        ? t('nav.range', {
                            from: formatDate(hovered.entry.startDate),
                            to: formatDate(hovered.entry.endDate),
                          })
                        : formatDate(hovered.entry.startDate),
                  })}
                </p>
                <p className="text-slate-500">{t('annual.inspector.clickHolidays')}</p>
              </div>
            )}

            {hovered?.kind === 'item' && (
              <div className="space-y-1.5">
                <div className="flex items-center gap-1.5">
                  <span
                    className="inline-block h-2.5 w-2.5 shrink-0 rounded-sm border"
                    style={{
                      backgroundColor: STREAM_SVG_STYLE[hovered.item.stream].fill,
                      borderColor: STREAM_SVG_STYLE[hovered.item.stream].stroke,
                    }}
                  />
                  <span className="font-semibold text-slate-900">
                    {hovered.item.isTentative
                      ? t('cell.tentative', { title: hovered.item.title })
                      : hovered.item.title}
                  </span>
                </div>
                <p className="text-slate-600">
                  {t('annual.inspector.metaPair', {
                    left: t(`stream.${hovered.item.stream}`),
                    right:
                      hovered.item.endDate !== hovered.item.startDate
                        ? t('nav.range', {
                            from: formatDate(hovered.item.startDate),
                            to: formatDate(hovered.item.endDate),
                          })
                        : formatDate(hovered.item.startDate),
                  })}
                </p>
                {(hovered.item.reminderDate || hovered.item.deadlineDate) && (
                  <p className="text-amber-800">
                    {hovered.item.reminderDate && hovered.item.deadlineDate
                      ? t('annual.inspector.reminderDeadlinePair', {
                          reminder: t('annual.inspector.reminder', { date: formatDate(hovered.item.reminderDate) }),
                          deadline: t('annual.inspector.deadline', { date: formatDate(hovered.item.deadlineDate) }),
                        })
                      : hovered.item.reminderDate
                        ? t('annual.inspector.reminder', { date: formatDate(hovered.item.reminderDate) })
                        : t('annual.inspector.deadline', { date: formatDate(hovered.item.deadlineDate!) })}
                  </p>
                )}
                {hovered.item.ownerRole && (
                  <p className="text-slate-600">
                    {t('annual.inspector.owner', { role: hovered.item.ownerRole })}
                  </p>
                )}
                {hovered.item.recurrenceRule && (
                  <p className="font-mono text-[11px] text-slate-500">
                    {t('annual.inspector.recurrence', { rule: hovered.item.recurrenceRule })}
                  </p>
                )}
                {hovered.item.notes && <p className="text-slate-600">{hovered.item.notes}</p>}
                <p className="text-slate-500">{t('annual.inspector.clickEdit')}</p>
              </div>
            )}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200/90 bg-white p-4 shadow-xs">
          <h2 className="text-[11px] font-semibold tracking-wider text-slate-500 uppercase">
            {t('annual.legend.title')}
          </h2>
          <ul className="mt-2.5 space-y-1.5 text-xs text-slate-700">
            <li className="flex items-center gap-2">
              <span className="inline-block h-3 w-3 shrink-0 rounded-sm border border-slate-300 bg-linear-to-r from-white via-slate-200 to-slate-400" />
              <span>{t('annual.legend.capacity')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-sm border"
                style={{ backgroundColor: STREAM_SVG_STYLE.hr.fill, borderColor: STREAM_SVG_STYLE.hr.stroke }}
              />
              <span>{t('annual.ring.hr')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-sm border"
                style={{
                  backgroundColor: STREAM_SVG_STYLE.release.fill,
                  borderColor: STREAM_SVG_STYLE.release.stroke,
                }}
              />
              <span>{t('annual.ring.releases')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-sm border"
                style={{
                  backgroundColor: STREAM_SVG_STYLE.freeze_window.fill,
                  borderColor: STREAM_SVG_STYLE.freeze_window.stroke,
                }}
              />
              <span>{t('annual.ring.freezes')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span
                className="inline-block h-3 w-3 shrink-0 rounded-sm border"
                style={{ backgroundColor: STREAM_SVG_STYLE.demo.fill, borderColor: STREAM_SVG_STYLE.demo.stroke }}
              />
              <span>{t('annual.ring.ceremonies')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="inline-block h-0.5 w-3 shrink-0 border-t-2 border-dashed border-slate-400" />
              <span>{t('annual.legend.reminderArc')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="inline-block h-3 w-0.5 shrink-0 bg-sky-600" />
              <span>{t('annual.legend.today')}</span>
            </li>
            <li className="flex items-center gap-2">
              <span className="inline-block h-3 w-3 shrink-0 rounded-sm border border-dashed border-slate-500 bg-white" />
              <span>{t('annual.legend.tentative')}</span>
            </li>
          </ul>
        </div>
      </div>
    </div>
  );
}
