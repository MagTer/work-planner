import { useMemo } from 'react';
import type { HolidayEntry, PlanningItem, PlanningStream } from '../../shared/index.js';
import {
  formatDate,
  formatMonthName,
  formatPercent,
  formatShortMonth,
  t,
  type MessageKey,
} from '../i18n/index.js';
import { STREAM_CLASS } from '../timeline/styles.js';
import {
  dayIndexInYear,
  daysInYear,
  heatFill,
  monthEnd,
  monthStart,
  packYearSpans,
  reminderDeadlineInYear,
  yearEnd,
  yearStart,
  type WeekHeatSummary,
} from './wheelGeometry.js';

interface LaneDef {
  key: string;
  labelKey: MessageKey;
  streams: readonly PlanningStream[];
}

const STREAM_LANES: readonly LaneDef[] = [
  { key: 'hr', labelKey: 'annual.swimlane.hr', streams: ['hr'] },
  { key: 'releases', labelKey: 'annual.swimlane.releases', streams: ['release'] },
  { key: 'events', labelKey: 'annual.swimlane.events', streams: ['impacting_event'] },
  { key: 'freezes', labelKey: 'annual.swimlane.freezes', streams: ['freeze_window'] },
  { key: 'ceremonies', labelKey: 'annual.swimlane.ceremonies', streams: ['demo', 'ceremony'] },
];

const HOLIDAY_CLASS: Record<HolidayEntry['kind'], string> = {
  public_holiday: 'bg-rose-50/95 border-rose-300 text-rose-900',
  company_bridge: 'bg-amber-50/95 border-amber-300 text-amber-900',
  school_break: 'bg-sky-50/95 border-sky-300 text-sky-900',
};

const ROW_HEIGHT = 28;

export function SwimlaneView(props: {
  year: number;
  today: string;
  opsCalendarCode: string;
  items: readonly PlanningItem[];
  opsHolidays: readonly HolidayEntry[];
  weekHeat: readonly WeekHeatSummary[];
  selectedItemId: string | null;
  onSelectItem: (item: PlanningItem) => void;
  onDrillDownQuarter: (quarter: 1 | 2 | 3 | 4) => void;
  onDrillDownMonth: (month1Based: number) => void;
  onDrillDownWeek: (weekStart: string) => void;
  onOpenHolidays: () => void;
}) {
  const { year, today } = props;
  const totalDays = daysInYear(year);
  const yStart = yearStart(year);
  const yEnd = yearEnd(year);

  const months = useMemo(
    () =>
      Array.from({ length: 12 }, (_, idx) => {
        const m = idx + 1;
        const s = dayIndexInYear(monthStart(year, m), year);
        const e = dayIndexInYear(monthEnd(year, m), year);
        return {
          month: m,
          leftPct: (s / totalDays) * 100,
          widthPct: ((e - s + 1) / totalDays) * 100,
        };
      }),
    [year, totalDays],
  );

  const quarters = useMemo(
    () =>
      ([1, 2, 3, 4] as const).map((q) => {
        const s = dayIndexInYear(monthStart(year, (q - 1) * 3 + 1), year);
        const e = dayIndexInYear(monthEnd(year, q * 3), year);
        return {
          quarter: q,
          leftPct: (s / totalDays) * 100,
          widthPct: ((e - s + 1) / totalDays) * 100,
        };
      }),
    [year, totalDays],
  );

  const todayPct =
    today >= yStart && today <= yEnd ? ((dayIndexInYear(today, year) + 0.5) / totalDays) * 100 : null;

  const packedLanes = useMemo(
    () =>
      STREAM_LANES.map((def) => {
        // Pack using the full visual footprint (including reminder/deadline lead time) so a
        // reminder connector never collides visually with an earlier item on the same lane.
        const laneItems = props.items
          .filter((it) => def.streams.includes(it.stream))
          .map((it) => {
            const dates = [it.startDate, it.endDate, it.reminderDate, it.deadlineDate].filter(
              (d): d is string => Boolean(d),
            );
            dates.sort();
            return {
              item: it,
              startDate: dates[0]!,
              endDate: dates[dates.length - 1]!,
            };
          });
        return { def, packed: packYearSpans(laneItems, year, 2) };
      }),
    [props.items, year],
  );

  const packedHolidays = useMemo(() => packYearSpans(props.opsHolidays, year, 1), [props.opsHolidays, year]);

  return (
    <div className="overflow-x-auto p-4">
      <div className="min-w-[880px] overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xs">
        {/* Quarter header row */}
        <div className="flex border-b border-slate-200/90 bg-slate-50/90 text-xs font-semibold text-slate-700">
          <div className="w-48 shrink-0 border-r border-slate-200/90 px-3 py-1.5 tabular-nums">
            {String(year)}
          </div>
          <div className="relative flex-1">
            {quarters.map((q) => (
              <button
                key={q.quarter}
                type="button"
                style={{ left: `${q.leftPct}%`, width: `${q.widthPct}%` }}
                className="absolute inset-y-0 border-r border-slate-200/90 text-center transition-colors hover:bg-slate-100/80"
                title={t('annual.inspector.quarter', {
                  quarter: t('annual.quarterRange', { quarter: q.quarter, year: String(year) }),
                })}
                onClick={() => props.onDrillDownQuarter(q.quarter)}
              >
                {t('annual.quarter', { quarter: q.quarter })}
              </button>
            ))}
            <div className="h-7" />
          </div>
        </div>

        {/* 12-Month header row */}
        <div className="flex border-b border-slate-200/90 bg-white text-xs font-medium text-slate-700">
          <div className="w-48 shrink-0 border-r border-slate-200/90 px-3 py-1.5" />
          <div className="relative flex-1">
            {months.map((m) => (
              <button
                key={m.month}
                type="button"
                style={{ left: `${m.leftPct}%`, width: `${m.widthPct}%` }}
                className="absolute inset-y-0 border-r border-slate-200/70 text-center transition-colors hover:bg-slate-50"
                title={t('annual.inspector.month', {
                  month: t('annual.monthLabel', { month: formatMonthName(year, m.month), year: String(year) }),
                })}
                onClick={() => props.onDrillDownMonth(m.month)}
              >
                {formatShortMonth(year, m.month)}
              </button>
            ))}
            <div className="h-7" />
          </div>
        </div>

        {/* Capacity Heat & Warnings Swimlane */}
        <div className="flex border-b border-slate-200/90">
          <div className="w-48 shrink-0 border-r border-slate-200/90 bg-slate-50/50 px-3 py-2 text-xs font-medium text-slate-700">
            {t('annual.swimlane.capacity')}
          </div>
          <div className="relative h-9 flex-1 bg-white">
            {months.map((m) => (
              <div
                key={m.month}
                style={{ left: `${m.leftPct}%` }}
                className="pointer-events-none absolute inset-y-0 border-l border-slate-100"
              />
            ))}
            {props.weekHeat.map((w) => {
              const s = dayIndexInYear(w.clippedStart, year);
              const e = dayIndexInYear(w.clippedEnd, year);
              const leftPct = (s / totalDays) * 100;
              const widthPct = ((e - s + 1) / totalDays) * 100;
              const capacityText =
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
              const warningsText =
                w.findingCount > 0
                  ? t('annual.inspector.weekWarnings', { count: w.findingCount })
                  : t('annual.inspector.weekNoWarnings');
              const title = t('annual.inspector.weekTitleJoin', {
                capacity: capacityText,
                warnings: warningsText,
              });
              return (
                <button
                  key={w.week.weekStart}
                  type="button"
                  style={{
                    left: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: heatFill(w.confirmedShare),
                  }}
                  title={title}
                  aria-label={title}
                  className="absolute inset-y-1 flex items-center justify-center border-r border-slate-200/60 hover:z-10 hover:ring-1 hover:ring-slate-400"
                  onClick={() => props.onDrillDownWeek(w.week.weekStart)}
                >
                  {w.worstSeverity && w.worstSeverity !== 'info' && (
                    <span
                      className={`h-2 w-2 rounded-full ${
                        w.worstSeverity === 'error' ? 'bg-red-600' : 'bg-amber-500'
                      }`}
                    />
                  )}
                </button>
              );
            })}
            {todayPct !== null && (
              <div
                style={{ left: `${todayPct}%` }}
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-600"
              />
            )}
          </div>
        </div>

        {/* Stream Swimlanes */}
        {packedLanes.map(({ def, packed }) => {
          const height = Math.max(ROW_HEIGHT + 8, packed.laneCount * ROW_HEIGHT + 10);
          return (
            <div key={def.key} className="flex border-b border-slate-200/90">
              <div className="w-48 shrink-0 border-r border-slate-200/90 bg-slate-50/40 px-3 py-2 text-xs font-medium text-slate-700">
                {t(def.labelKey)}
              </div>
              <div className="relative flex-1 bg-white" style={{ height }}>
                {months.map((m) => (
                  <div
                    key={m.month}
                    style={{ left: `${m.leftPct}%` }}
                    className={`pointer-events-none absolute inset-y-0 border-l ${
                      (m.month - 1) % 3 === 0 ? 'border-slate-200/80' : 'border-slate-100'
                    }`}
                  />
                ))}

                {packed.placed.length === 0 && (
                  <span className="absolute inset-y-0 left-3 flex items-center text-[11px] text-slate-400">
                    {t('annual.swimlane.empty', { year: String(year) })}
                  </span>
                )}

                {packed.placed.map((p) => {
                  const it = p.item.item;
                  const barInYear = it.startDate <= yEnd && it.endDate >= yStart;
                  const barStart = it.startDate < yStart ? yStart : it.startDate;
                  const barEnd = it.endDate > yEnd ? yEnd : it.endDate;
                  const barStartDay = dayIndexInYear(barStart, year);
                  const barEndDay = dayIndexInYear(barEnd, year);
                  const leftPct = (barStartDay / totalDays) * 100;
                  const widthPct = Math.max(1.2, ((barEndDay - barStartDay + 1) / totalDays) * 100);
                  const top = 5 + p.lane * ROW_HEIGHT;
                  const rd = reminderDeadlineInYear(it, year);
                  const isSelected = props.selectedItemId === it.id;
                  const titleLabel = it.isTentative ? t('cell.tentative', { title: it.title }) : it.title;
                  const rangeLabel =
                    it.startDate === it.endDate
                      ? formatDate(it.startDate)
                      : t('nav.range', { from: formatDate(it.startDate), to: formatDate(it.endDate) });
                  let tooltip = t('annual.inspector.metaPair', { left: titleLabel, right: rangeLabel });
                  if (it.reminderDate) {
                    tooltip = t('annual.inspector.metaPair', {
                      left: tooltip,
                      right: t('annual.inspector.reminder', { date: formatDate(it.reminderDate) }),
                    });
                  }
                  if (it.deadlineDate) {
                    tooltip = t('annual.inspector.metaPair', {
                      left: tooltip,
                      right: t('annual.inspector.deadline', { date: formatDate(it.deadlineDate) }),
                    });
                  }

                  return (
                    <div key={it.id}>
                      {/* Reminder -> Deadline connector behind/alongside the period */}
                      {rd?.arcStart && rd?.arcEnd && (
                        <div
                          style={{
                            left: `${(dayIndexInYear(rd.arcStart, year) / totalDays) * 100}%`,
                            width: `${Math.max(
                              0.6,
                              ((dayIndexInYear(rd.arcEnd, year) - dayIndexInYear(rd.arcStart, year) + 1) / totalDays) *
                                100,
                            )}%`,
                            top: top + 11,
                          }}
                          className={`pointer-events-none absolute border-t border-dashed ${
                            isSelected ? 'border-amber-600' : 'border-slate-300'
                          }`}
                        />
                      )}
                      {rd?.reminderDate && (
                        <span
                          style={{
                            left: `${(dayIndexInYear(rd.reminderDate, year) / totalDays) * 100}%`,
                            top: top + 4,
                          }}
                          title={t('cell.reminder', { title: it.title })}
                          className="pointer-events-none absolute z-10 -ml-2 flex h-4 w-4 items-center justify-center rounded-full border border-amber-400 bg-amber-50 text-[9px] font-bold text-amber-900"
                        >
                          {t('cell.reminderMark')}
                        </span>
                      )}
                      {rd?.deadlineDate && (
                        <span
                          style={{
                            left: `${(dayIndexInYear(rd.deadlineDate, year) / totalDays) * 100}%`,
                            top: top + 4,
                          }}
                          title={t('cell.deadline', { title: it.title })}
                          className="pointer-events-none absolute z-10 -ml-2 flex h-4 w-4 items-center justify-center rounded-full bg-red-600 text-[9px] font-bold text-white"
                        >
                          {t('cell.deadlineMark')}
                        </span>
                      )}

                      {barInYear && (
                        <button
                          type="button"
                          style={{ left: `${leftPct}%`, width: `${widthPct}%`, top }}
                          title={tooltip}
                          onClick={() => props.onSelectItem(it)}
                          className={`absolute h-6 truncate rounded-md border px-1.5 text-left text-[11px] font-medium shadow-2xs transition-all hover:brightness-95 ${
                            STREAM_CLASS[it.stream]
                          } ${it.isTentative ? 'border-dashed' : ''} ${
                            isSelected ? 'ring-2 ring-slate-900' : ''
                          }`}
                        >
                          {it.title}
                        </button>
                      )}
                    </div>
                  );
                })}

                {todayPct !== null && (
                  <div
                    style={{ left: `${todayPct}%` }}
                    className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-600"
                  />
                )}
              </div>
            </div>
          );
        })}

        {/* Operations Holidays & School Breaks Swimlane */}
        <div className="flex">
          <div className="flex w-48 shrink-0 flex-col justify-between border-r border-slate-200/90 bg-slate-50/40 px-3 py-2 text-xs">
            <span className="font-medium text-slate-700">
              {t('annual.swimlane.holidays', { code: props.opsCalendarCode })}
            </span>
            <button
              type="button"
              className="mt-1 w-fit text-[11px] font-medium text-slate-600 underline hover:text-slate-900"
              onClick={props.onOpenHolidays}
            >
              {t('annual.swimlane.manageHolidays')}
            </button>
          </div>
          <div
            className="relative flex-1 bg-white"
            style={{ height: Math.max(ROW_HEIGHT + 8, packedHolidays.laneCount * ROW_HEIGHT + 10) }}
          >
            {months.map((m) => (
              <div
                key={m.month}
                style={{ left: `${m.leftPct}%` }}
                className={`pointer-events-none absolute inset-y-0 border-l ${
                  (m.month - 1) % 3 === 0 ? 'border-slate-200/80' : 'border-slate-100'
                }`}
              />
            ))}
            {packedHolidays.placed.map((p) => {
              const leftPct = (p.startDay / totalDays) * 100;
              const widthPct = Math.max(1.0, ((p.endDay - p.startDay + 1) / totalDays) * 100);
              const top = 5 + p.lane * ROW_HEIGHT;
              const dates =
                p.item.endDate !== p.item.startDate
                  ? t('nav.range', { from: formatDate(p.item.startDate), to: formatDate(p.item.endDate) })
                  : formatDate(p.item.startDate);
              const label = t('annual.holidayTooltip', { name: p.item.name, dates });
              return (
                <button
                  key={p.item.id}
                  type="button"
                  style={{ left: `${leftPct}%`, width: `${widthPct}%`, top }}
                  title={label}
                  onClick={props.onOpenHolidays}
                  className={`absolute h-6 truncate rounded-md border px-1.5 text-left text-[10px] font-medium hover:brightness-95 ${
                    HOLIDAY_CLASS[p.item.kind]
                  }`}
                >
                  {p.item.name}
                </button>
              );
            })}
            {todayPct !== null && (
              <div
                style={{ left: `${todayPct}%` }}
                className="pointer-events-none absolute inset-y-0 w-0.5 bg-sky-600"
              />
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
