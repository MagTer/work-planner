// A synthetic `Team Planning.xlsx`: the eight sheets and every quirk measured in the real
// workbook on 2026-11-30 (week-number row, a non-date in the date row, trailing spaces,
// unsorted per-day event rows, slash-joined teams, people without team, foreign holiday labels,
// status-less deploy rows, scratch columns, a person's name inside Target Content), with
// invented names only (work-planner:WORK-PLANNER-D2).
//
// It is written with a shared-strings table and rich-text runs — deliberately not through the
// app's exporter, which uses inline strings — so the reader's other path is exercised.

import { strToU8, zipSync } from 'fflate';
import { columnLetters, isoDateToSerial } from '../workbook.js';

type Cell = string | number | { date: string } | { formula: string; cached: string } | null;

export const FIXTURE_PEOPLE = [
  // name, team, role, manager
  ['Ada Testsson', '', 'Manager', ''],
  ['Bo Exempel', 'Alpha', 'Developer', 'Ada Testsson'],
  ['Cia Prov', 'Alpha', 'Developer', 'Ada Testsson'],
  ['Doro Fiktiv', 'Beta / Alpha', 'Developer', 'Ada Testsson'],
  ['Eva Låtsas', 'Beta', 'Infra', 'Ada Testsson'],
  ['Fia Påhitt', 'Gamma', 'PO', 'Ada Testsson'],
  ['Gus Dummy', '', 'BA', 'Ada Testsson'],
] as const;

export const FIXTURE_NAMES: string[] = [
  ...new Set(FIXTURE_PEOPLE.flatMap(([n, , , m]) => [n, m]).filter(Boolean)),
];

/** First day of the Vacations grid: Thursday 2025-10-23, as in the real workbook. */
export const GRID_START = '2025-10-23';
export const GRID_DAYS = 100;
/** Grid column holding `48` instead of its date, like the real AO2. */
export const BROKEN_DATE_COLUMN = 5 + 36; // AO

function addDays(iso: string, n: number): string {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
}

function vacations(): Cell[][] {
  const dates = Array.from({ length: GRID_DAYS }, (_, i) => addDays(GRID_START, i));
  const rows: Cell[][] = [
    [{ formula: 'HYPERLINK("#A1","JUMP TO TODAY")', cached: 'JUMP TO TODAY' }, null, null, null, 43],
    [null, null, null, null, ...dates.map((d, i) => (5 + i === BROKEN_DATE_COLUMN ? 48 : { date: d }))],
    [null, null, null, null, ...dates.map(() => 'Day')],
    ['Break/holiday'],
    ['What/Who', 'Team', 'Role', 'Manager'],
  ];
  const marks: Record<string, Record<string, string>> = {
    // Mon 2025-10-27 .. Fri 10-31 marked on weekdays only: one absence once weekends bridge.
    'Bo Exempel': {
      '2025-10-27': 'x', '2025-10-28': 'X', '2025-10-29': 'x ', '2025-10-30': 'x', '2025-10-31': 'x',
      '2025-11-03': 'x', // weekend bridge joins this to the week before
      '2025-11-28': 'x', // the broken-date column (AO)
    },
    'Cia Prov': {
      '2025-11-10': '(x)', '2025-11-11': 'x?', '2025-11-12': '?', '2025-11-13': '(X)',
      '2025-11-28': '1/2 X',
    },
    'Doro Fiktiv': { '2025-12-01': 'FL', '2025-12-02': 'FL', '2025-12-03': 'FL' },
    'Eva Låtsas': { '2025-11-17': 'Carnival Monday', '2025-11-18': 'x' },
  };
  for (const [name, team, role, manager] of FIXTURE_PEOPLE) {
    const row: Cell[] = [name, team || null, role, manager || null];
    dates.forEach((d, i) => {
      row[4 + i] = marks[name]?.[d] ?? null;
    });
    rows.push(row);
  }
  return rows;
}

function deploySchedule(): Cell[][] {
  const rows: Cell[][] = [['Date', 'Status', 'Responsible Team', 'Responsible Person', 'Comment', null, 'Team som deltar']];
  const teams = ['Alpha', 'Alpha', 'Beta', 'Beta', 'Gamma', 'Gamma', 'Alpha'];
  let d = '2025-10-28';
  teams.forEach((t, i) => {
    rows.push([
      { date: d },
      i === 2 ? 'No Deploy' : 'Deploy',
      t,
      i === 0 ? 'Bo Exempel' : null,
      i === 2 ? 'Vacation pause' : i === 3 ? 'Bugfix only' : null,
      null,
      i < 3 ? ['Alpha', 'Bteta', 'Gamma'][i]! : null, // scratch column with a typo, never read
    ]);
    d = addDays(d, 7);
  });
  rows.push([{ date: d }, null, null, null, null]); // dated but no status, like the real rows 114-119
  return rows;
}

function impactingEvents(): Cell[][] {
  return [
    ['Date', 'Event'],
    [{ date: '2025-11-19' }, 'Roadmap Sync #1'],
    [{ date: '2025-11-17' }, 'Roadmap Sync #1 '], // unsorted, trailing space
    [{ date: '2025-11-18' }, 'Roadmap Sync #1'],
    [{ date: '2025-11-25' }, 'Vendor 1.2 Release'],
    [{ date: '2025-11-25' }, 'Partner Briefing', 'to be confirmed'], // same day as the release
    [{ date: '2025-12-04' }, 'Dev Meet #2 (preliminary)'],
    [{ date: '2025-11-06' }, 'Deployschema for Christmas Holidays'],
    [null, null, null, null, null, null, null, 'Fill in (releases, events)'], // scratch
  ];
}

export function buildFixtureWorkbook(options: { doctype?: boolean } = {}): Uint8Array {
  const sheets: Array<[string, Cell[][]]> = [
    ['Overview', [['computed in Excel; never imported'], [{ formula: 'NA()', cached: '#N/A' }]]],
    ['Deploy Schedule', deploySchedule()],
    ['Vacations', vacations()],
    ['Demo Schedule', [['Date', 'Status'], [{ date: '2025-11-26' }, 'Demo']]],
    ['Impacting Events', impactingEvents()],
    [
      'Public Holidays',
      [
        ['Date', 'Holiday'],
        [{ date: '2025-11-01' }, 'All Saints’ Day'],
        ...['2025-11-24', '2025-11-25', '2025-11-26', '2025-11-27', '2025-11-28'].map(
          (d): Cell[] => [{ date: d }, 'Sport Break'],
        ),
      ],
    ],
    [
      'HR Schedule',
      [
        ['Date', 'Deadline'],
        [{ date: '2025-11-14' }, 'Self evaluation'],
        [{ date: '2025-12-10' }, 'Mid-year review', null, null, null, null, 'Maybe split reminder and deadline?'],
      ],
    ],
    [
      'Target Content',
      [
        ['Process', 'Area', 'Overview Category', 'Activity', 'Start', 'End', 'Friendly period', 'Deviation/note', 'Owner role/chair', 'Comment'],
        ['HR', 'People Management', 'HR Schedule', 'Target setting', 'January', 'Mars', 'Q1', null, 'Responsible manager'],
        ['HR', 'People Management', 'HR Schedule', 'Evaluate performance', 'October', 'January', 'Q4', null, 'Responsible manager'],
        ['WEB', 'Ceremonies', 'N/A', 'Knowledge fika', 'January', 'December', 'Weekly', null, 'Scrum Master'],
        ['WEB', 'Event', 'Impacting Events', 'Vendor spring release', null, 'Mars 2nd', null, null, 'Marketing manager', 'First weekday in Mars'],
        ['WEB', 'Ceremonies', 'Responsible Team', 'Deploy Lead Team', 'January', 'December', '4 deploys'],
        ['WEB', 'Ceremonies', 'N/A', 'Roadmap vote', null, null, null, null, '{Ada Testsson}'],
        ['WEB', 'Ceremonies', 'N/A', 'Ops review with Bo', 'Mars 2nd', 'Mars 2nd', 'Yearly', null, 'Ada Testsson'],
      ],
    ],
  ];

  // Shared strings, the second one as rich-text runs.
  const strings: string[] = [];
  const index = new Map<string, number>();
  const sst = (s: string) => {
    if (!index.has(s)) {
      index.set(s, strings.length);
      strings.push(s);
    }
    return index.get(s)!;
  };
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

  const files: Record<string, Uint8Array> = {};
  const doctype = options.doctype ? '<!DOCTYPE x [<!ENTITY a "AAAAAAAAAA">]>' : '';
  sheets.forEach(([, rows], si) => {
    const xmlRows = rows.map((row, ri) => {
      const cells = row
        .map((cell, ci) => {
          if (cell === null || cell === undefined) return '';
          const ref = `${columnLetters(ci + 1)}${ri + 1}`;
          if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
          if (typeof cell === 'string') return `<c r="${ref}" t="s"><v>${sst(cell)}</v></c>`;
          if ('date' in cell) return `<c r="${ref}" s="1"><v>${isoDateToSerial(cell.date)}</v></c>`;
          return `<c r="${ref}" t="str"><f>${esc(cell.formula)}</f><v>${esc(cell.cached)}</v></c>`;
        })
        .join('');
      return `<row r="${ri + 1}">${cells}</row>`;
    });
    files[`xl/worksheets/sheet${si + 1}.xml`] = strToU8(
      `<?xml version="1.0" encoding="UTF-8"?>${si === 2 ? doctype : ''}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${xmlRows.join('')}</sheetData></worksheet>`,
    );
  });
  files['xl/sharedStrings.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings
      .map((s, i) =>
        i === 1 && s.length > 2
          ? `<si><r><t>${esc(s.slice(0, 2))}</t></r><r><rPr><b/></rPr><t xml:space="preserve">${esc(s.slice(2))}</t></r></si>`
          : `<si><t xml:space="preserve">${esc(s)}</t></si>`,
      )
      .join('')}</sst>`,
  );
  files['xl/workbook.xml'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map(([name], i) => `<sheet name="${esc(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
      .join('')}</sheets></workbook>`,
  );
  files['xl/_rels/workbook.xml.rels'] = strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_, i) =>
          `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/sheet${i + 1}.xml"/>`,
      )
      .join('')}</Relationships>`,
  );
  files['[Content_Types].xml'] = strToU8('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>');
  return zipSync(files);
}
