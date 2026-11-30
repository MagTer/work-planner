// Workspace → `.xlsx` in the `Team Planning.xlsx` sheet layout (work-planner:WORK-PLANNER-R6.3),
// so an exported workbook re-imports through `importTeamPlanning`. The JSON export is the
// lossless one. This list is meant to be complete: it was rewritten field by field against this
// file and import.ts after the eleventh PR #7 review found the first version short. Through an
// export and re-import, the layout drops or changes:
//
// Calendars and people
// - every calendar but the operations calendar (`Public Holidays` is one list), and so every
//   person's own calendar: everyone re-imports on the operations calendar;
// - holiday kinds: an entry re-imports as `school_break` if its name contains "break"/"lov",
//   else `public_holiday`, so `company_bridge` is lost;
// - team membership weights other than an even split (`Team` is "A / B" text), and a team name
//   containing "/" re-imports as two teams;
// - `active: false` (Vacations has no such column);
// - team colours, short codes, `rotationOrder` and `participatesInDeployRotation`, re-derived
//   from the order teams appear in Deploy Schedule; `minDevsOnDeploy` and role capacity rules,
//   which the workbook has no place for (re-import: 1, and none);
//
// Absences
// - notes on token statuses; an other_leave note that reads as a token ("x", "FL", "?")
//   re-imports as that token's status;
// - all but one status where absences overlap on a day (priority: confirmed, parental leave,
//   other leave, half day, preliminary);
//
// Planning items
// - `reminderDate`, on every item (no sheet has a column for it);
// - `deadlineDate`, except on single-day HR items and "Deployschema" events, which re-import
//   with deadline = their date. A single-day HR item is written on `deadlineDate ?? startDate`,
//   so its start moves to its deadline when the two differ. Multi-day HR items lose theirs, so
//   `upcoming_reminder_or_deadline` stops firing for them after a round trip;
// - `notes`, `ownerRole` and `recurrenceRule`, except on multi-day HR items and ceremonies
//   (Target Content rows);
// - `isTentative`, except on impacting events, releases and freeze windows;
// - `processArea` and `stream`, re-derived from the sheet and the title: in Impacting Events a
//   title containing "release" becomes `release`, one containing "Deployschema"/"deploy schedule"
//   becomes `hr`, every other one `impacting_event`;
// - the year of multi-day HR and ceremony items (Target Content holds month and day only; they
//   re-import into one target year, so items spanning several years collapse);
//
// Size
// - every day outside the export window (EXPORT_MAX_DAYS from the window start, which is no
//   earlier than a year before the first deploy slot); a workspace over EXPORT_MAX_CELLS is
//   refused with ExportTooLargeError rather than built.
// The output is byte-stable for the same records: fixed ZIP timestamps, no clock.

import { zipSync, strToU8 } from 'fflate';
import { addDays, eachDay, isoWeekLabel, dayOfWeek } from '../../shared/engine/dates.js';
import type { AbsenceStatus, DeployStatus, WorkspaceSnapshot } from '../../shared/types.js';
import { OPERATIONS_CALENDAR, SHEETS } from './import.js';
import { columnLetters, isoDateToSerial, XLSX_LIMITS } from './workbook.js';

export type ExportRecords = Omit<WorkspaceSnapshot, 'session'>;

/** Widest date window exported, in days (three years). */
export const EXPORT_MAX_DAYS = 1096;

/** Cell budget of one export: what the reader accepts back (XLSX_LIMITS.maxCells). */
export const EXPORT_MAX_CELLS = XLSX_LIMITS.maxCells;

export class ExportTooLargeError extends Error {
  readonly code = 'export_too_large';
  constructor(message: string) {
    super(message);
    this.name = 'ExportTooLargeError';
  }
}

type Cell = string | { date: string } | number | null;

const STATUS_LABEL: Record<DeployStatus, string> = {
  deploy: 'Deploy',
  no_deploy: 'No Deploy',
  bugfix_only: 'Bugfix only',
  freeze: 'Freeze',
};

const ABSENCE_PRIORITY: AbsenceStatus[] = [
  'confirmed',
  'parental_leave',
  'other_leave',
  'half_day',
  'preliminary',
];

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];

function xmlEscape(s: string): string {
  return s
    // Characters XML 1.0 cannot carry at all, lone surrogate halves included: written as UTF-8
    // they are invalid, and the reader's strict decoder would refuse the whole part.
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function sheetXml(rows: Cell[][]): string {
  const out: string[] = [];
  rows.forEach((row, ri) => {
    const cells: string[] = [];
    row.forEach((cell, ci) => {
      if (cell === null || cell === '') return;
      const ref = `${columnLetters(ci + 1)}${ri + 1}`;
      if (typeof cell === 'number') cells.push(`<c r="${ref}"><v>${cell}</v></c>`);
      else if (typeof cell === 'object') cells.push(`<c r="${ref}" s="1"><v>${isoDateToSerial(cell.date)}</v></c>`);
      else cells.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${xmlEscape(cell)}</t></is></c>`);
    });
    if (cells.length) out.push(`<row r="${ri + 1}">${cells.join('')}</row>`);
  });
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
    `<sheetData>${out.join('')}</sheetData></worksheet>`
  );
}

const STYLES =
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
  '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
  '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
  '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
  '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
  '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
  '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
  '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
  '</styleSheet>';

function packWorkbook(sheets: Array<{ name: string; rows: Cell[][] }>): Uint8Array {
  const files: Record<string, Uint8Array> = {};
  const overrides = sheets
    .map(
      (_, i) =>
        `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
    )
    .join('');
  files['[Content_Types].xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      `${overrides}</Types>`,
  );
  files['_rels/.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
      '</Relationships>',
  );
  files['xl/workbook.xml'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
      '<sheets>' +
      sheets.map((s, i) => `<sheet name="${xmlEscape(s.name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join('') +
      '</sheets></workbook>',
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      sheets
        .map(
          (_, i) =>
            `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`,
        )
        .join('') +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
      '</Relationships>',
  );
  files['xl/styles.xml'] = strToU8(STYLES);
  sheets.forEach((s, i) => {
    files[`xl/worksheets/sheet${i + 1}.xml`] = strToU8(sheetXml(s.rows));
  });
  return zipSync(files, { level: 6, mtime: new Date('2000-01-01T00:00:00Z') });
}

export function buildWorkbookXlsx(ws: ExportRecords): Uint8Array {
  const teamName = new Map(ws.teams.map((t) => [t.id, t.name]));
  const personName = new Map(ws.people.map((p) => [p.id, p.displayName]));

  // Deploy Schedule
  const deploy: Cell[][] = [['Date', 'Status', 'Responsible Team', 'Responsible Person', 'Comment']];
  for (const s of [...ws.deploySlots].sort((a, b) => a.deployDate.localeCompare(b.deployDate))) {
    deploy.push([
      { date: s.deployDate },
      STATUS_LABEL[s.status],
      s.leadTeamId ? (teamName.get(s.leadTeamId) ?? null) : null,
      s.leadPersonId ? (personName.get(s.leadPersonId) ?? null) : null,
      s.comment,
    ]);
  }

  // The export window: every per-day sheet and the Vacations grid are clipped to it, so the
  // work is set by the records, not by how wide their dates are. Without it one item from
  // 0001-01-01 to 9999-12-31 meant ~3.65 million rows on the request thread (fourth PR #7
  // review). It starts at the earliest date in the workspace, but no earlier than a year before
  // the first deploy slot, so one absurdly wide record cannot drag it away from the real data;
  // it spans planning items too, so a 1 January inside it fixes the Target Content year.
  const firstSlot = ws.deploySlots.map((s) => s.deployDate).sort()[0];
  const earliest = [
    ...ws.absences.map((a) => a.startDate),
    ...ws.deploySlots.map((s) => s.deployDate),
    ...ws.planningItems.map((i) => i.startDate),
  ].sort()[0];
  const floor = firstSlot ? addDays(firstSlot, -365) : undefined;
  const winStart = earliest && floor && earliest < floor ? floor : earliest;
  // Capped at the last representable day: past it addDays yields "+010000-…", which sorts below
  // every real date and silently emptied the export (thirteenth PR #7 review).
  const LAST_DAY = '9999-12-31';
  const winEnd = winStart
    ? winStart > addDays(LAST_DAY, -(EXPORT_MAX_DAYS - 1))
      ? LAST_DAY
      : addDays(winStart, EXPORT_MAX_DAYS - 1)
    : undefined;
  const latest = [
    ...ws.absences.map((a) => a.endDate),
    ...ws.deploySlots.map((s) => s.deployDate),
    ...ws.planningItems.map((i) => i.endDate),
  ].sort().at(-1);
  /** Days of [start, end] inside the window; string comparison, so no arithmetic on hostile dates. */
  const clippedDays = (start: string, end: string, until = winEnd): string[] => {
    if (!winStart || !until) return [];
    const a = start < winStart ? winStart : start;
    const b = end > until ? until : end;
    return a <= b ? eachDay(a, b) : [];
  };

  let cells = 0;
  const budget = (n: number) => {
    cells += n;
    if (cells > EXPORT_MAX_CELLS) {
      throw new ExportTooLargeError(`Export exceeds ${EXPORT_MAX_CELLS} cells`);
    }
  };

  // Public Holidays: the operations calendar, one row per day. Built before Vacations so its
  // "Break/holiday" row reads a day map instead of scanning every entry for every day, which
  // was entries × days (ninth PR #7 review). The rows are budgeted, so the map is too.
  const opsCal = ws.calendars.find((c) => c.code === OPERATIONS_CALENDAR.code);
  const holidays: Cell[][] = [['Date', 'Holiday']];
  const holidayByDay = new Map<string, string>();
  for (const e of [...(opsCal?.entries ?? [])].sort((a, b) => a.startDate.localeCompare(b.startDate))) {
    for (const d of clippedDays(e.startDate, e.endDate)) {
      budget(2);
      holidays.push([{ date: d }, e.name]);
      if (!holidayByDay.has(d)) holidayByDay.set(d, e.name);
    }
  }
  const holidayOn = (d: string) => holidayByDay.get(d) ?? null;

  // Vacations
  const days = winStart && latest ? clippedDays(winStart, latest) : [];

  const vac: Cell[][] = [
    ['Week', null, null, null, ...days.map((d) => (dayOfWeek(d) === 1 ? Number(isoWeekLabel(d).slice(6)) : null))],
    [null, null, null, null, ...days.map((d) => ({ date: d }))],
    [null, null, null, null, ...days.map((d) => WEEKDAYS[dayOfWeek(d)]!)],
    ['Break/holiday', null, null, null, ...days.map(holidayOn)],
    ['What/Who', 'Team', 'Role', 'Manager'],
  ];
  const dayIndex = new Map(days.map((d, i) => [d, i]));
  const absencesByPerson = new Map<string, typeof ws.absences>();
  for (const a of ws.absences) {
    // push, not [...list, a]: copying the list per absence was quadratic (ninth PR #7 review).
    let list = absencesByPerson.get(a.personId);
    if (!list) absencesByPerson.set(a.personId, (list = []));
    list.push(a);
  }
  for (const p of ws.people) {
    const teams = [...p.teams]
      // Stable: equal weights keep the person's own order ("Beta / Alpha" stays as written).
      .sort((a, b) => b.weight - a.weight)
      .map((t) => teamName.get(t.teamId))
      .filter((n): n is string => !!n);
    const row: Cell[] = [p.displayName, teams.join(' / ') || null, p.role, p.managerName];
    const best = new Map<number, { rank: number; token: string }>();
    for (const a of absencesByPerson.get(p.id) ?? []) {
      const rank = ABSENCE_PRIORITY.indexOf(a.status);
      const token =
        a.status === 'confirmed' ? 'x'
        : a.status === 'preliminary' ? '(x)'
        : a.status === 'half_day' ? '1/2 X'
        : a.status === 'parental_leave' ? 'FL'
        : (a.note?.trim() || 'Other leave');
      for (const d of clippedDays(a.startDate, a.endDate)) {
        const i = dayIndex.get(d);
        if (i === undefined) continue;
        const cur = best.get(i);
        if (!cur || rank < cur.rank) best.set(i, { rank, token });
      }
    }
    for (const [i, { token }] of best) row[4 + i] = token;
    budget(4 + best.size);
    vac.push(row);
  }

  const byStart = [...ws.planningItems].sort(
    (a, b) => a.startDate.localeCompare(b.startDate) || a.title.localeCompare(b.title),
  );

  // Demo Schedule
  const demo: Cell[][] = [['Date', 'Status']];
  for (const it of byStart.filter((i) => i.stream === 'demo')) {
    for (const d of clippedDays(it.startDate, it.endDate)) {
      budget(2);
      demo.push([{ date: d }, it.title]);
    }
  }

  // Impacting Events: one row per day, as the workbook keeps them (F3).
  const events: Cell[][] = [['Date', 'Event', 'Status']];
  for (const it of byStart.filter((i) => ['impacting_event', 'release', 'freeze_window'].includes(i.stream))) {
    const marks = [
      ...(it.stream === 'freeze_window' ? ['freeze window'] : []),
      ...(it.isTentative ? ['to be confirmed'] : []),
    ];
    for (const d of clippedDays(it.startDate, it.endDate)) {
      budget(3);
      events.push([{ date: d }, it.title, marks.join('; ') || null]);
    }
  }

  // HR Schedule holds single-day deadlines; multi-day HR items and ceremonies go to Target Content.
  const hr: Cell[][] = [['Date', 'Deadline']];
  const target: Cell[][] = [[
    'Process', 'Area', 'Overview Category', 'Activity', 'Start', 'End',
    'Friendly period', 'Deviation/note', 'Owner role/chair', 'Comment',
  ]];
  for (const it of byStart) {
    if (it.stream === 'hr' && it.startDate === it.endDate) {
      hr.push([{ date: it.deadlineDate ?? it.startDate }, it.title]);
    } else if (it.stream === 'hr' || it.stream === 'ceremony') {
      // A month alone means its first day (start) or last day (end); any other day is written
      // as "March 2", which the importer reads back.
      const month = (iso: string) => MONTH_NAMES[Number(iso.slice(5, 7)) - 1]!;
      const day = (iso: string) => Number(iso.slice(8, 10));
      const lastDay = (iso: string) =>
        new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0)).getUTCDate();
      const startCell = day(it.startDate) === 1 ? month(it.startDate) : `${month(it.startDate)} ${day(it.startDate)}`;
      const endCell =
        day(it.endDate) === lastDay(it.endDate) ? month(it.endDate) : `${month(it.endDate)} ${day(it.endDate)}`;
      target.push([
        it.processArea ?? null,
        it.stream === 'hr' ? 'People Management' : 'Ceremonies',
        it.stream === 'hr' ? 'HR Schedule' : 'N/A',
        it.title,
        startCell,
        endCell,
        it.recurrenceRule,
        it.notes,
        it.ownerRole,
        null,
      ]);
    }
  }

  return packWorkbook([
    { name: SHEETS.deploy, rows: deploy },
    { name: SHEETS.vacations, rows: vac },
    { name: SHEETS.demo, rows: demo },
    { name: SHEETS.events, rows: events },
    { name: SHEETS.holidays, rows: holidays },
    { name: SHEETS.hr, rows: hr },
    { name: SHEETS.target, rows: target },
  ]);
}

/** Lossless snapshot: every record of the workspace, as the API serves it. */
export function buildJsonExport(ws: ExportRecords, workspaceName: string) {
  return { format: 'work-planner/v1' as const, workspace: { name: workspaceName }, ...ws };
}
