import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { createNameAnonymizer, syntheticName } from '../../shared/anonymize.js';
import { buildFixtureWorkbook, FIXTURE_NAMES } from './__fixtures__/teamPlanning.js';
import { buildWorkbookXlsx, EXPORT_MAX_DAYS, ExportTooLargeError, type ExportRecords } from './export.js';
import {
  classifyVacationToken,
  coalesceDates,
  IMPORT_LIMITS,
  ImportError,
  importTeamPlanning,
  parseMonthDay,
  type ImportPlan,
} from './import.js';
import {
  columnIndex,
  columnLetters,
  readWorkbook,
  serialToIsoDate,
  XLSX_LIMITS,
  XlsxError,
} from './workbook.js';

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return e instanceof XlsxError ? e.code : `other: ${String(e)}`;
  }
  return 'none';
}

/** Every name part of the fixture as a whole word, Unicode-aware. */
function leakedNames(text: string): string[] {
  const parts = new Set(FIXTURE_NAMES.flatMap((n) => [n, ...n.split(/[\s-]+/)]));
  // Left word boundary, and a right one that tolerates a glued Swedish possessive ("Bos"):
  // a whole-word check was blind to exactly the leak the tenth PR #7 review found.
  return [...parts].filter((p) =>
    new RegExp(`(?<![\\p{L}\\p{N}])${p}(?:s|:s|')?(?![\\p{L}\\p{N}])`, 'iu').test(text),
  );
}

describe('workbook reader (R8: bounded, data only)', () => {
  it('converts column letters and Excel serial dates', () => {
    expect(columnIndex('A')).toBe(1);
    expect(columnIndex('AO')).toBe(41);
    expect(columnIndex('AIK')).toBe(921);
    expect(columnLetters(921)).toBe('AIK');
    expect(serialToIsoDate(45953)).toBe('2025-10-23');
    expect(serialToIsoDate(46022.75)).toBe('2025-12-31');
    expect(serialToIsoDate(48)).toBeNull(); // the real workbook's AO2
    expect(serialToIsoDate(0, true)).toBe('1904-01-01');
  });

  it('reads shared strings, rich-text runs, cached formula values and absolute part paths', () => {
    const wb = readWorkbook(buildFixtureWorkbook());
    expect(wb.sheetOrder).toEqual([
      'Overview', 'Deploy Schedule', 'Vacations', 'Demo Schedule',
      'Impacting Events', 'Public Holidays', 'HR Schedule', 'Target Content',
    ]);
    const vac = wb.sheets.get('Vacations')!;
    expect(vac.cells.get('1:1')).toEqual({ kind: 'string', value: 'JUMP TO TODAY' });
    expect(wb.sheets.get('Overview')!.cells.get('2:1')).toEqual({ kind: 'string', value: '#N/A' });
  });

  it('refuses a DOCTYPE before parsing (entity expansion)', () => {
    expect(code(() => readWorkbook(buildFixtureWorkbook({ doctype: true })))).toBe('xml_doctype');
  });

  it('refuses non-ZIP input, oversized uploads, too many entries and bomb-like ratios', () => {
    expect(code(() => readWorkbook(strToU8('not a zip')))).toBe('invalid_zip');
    expect(code(() => readWorkbook(new Uint8Array(XLSX_LIMITS.maxUploadBytes + 1)))).toBe('too_large');

    const many: Record<string, Uint8Array> = {};
    for (let i = 0; i <= XLSX_LIMITS.maxEntries; i++) many[`junk/${i}.txt`] = strToU8('x');
    expect(code(() => readWorkbook(zipSync(many, { level: 0 })))).toBe('too_many_entries');

    // 8 MiB of one repeated byte deflates ~1000x: a sheet part that small must be refused.
    const bomb = zipSync({ 'xl/worksheets/sheet1.xml': new Uint8Array(8 * 1024 * 1024).fill(65) }, { level: 9 });
    expect(bomb.byteLength).toBeLessThan(XLSX_LIMITS.maxUploadBytes);
    expect(code(() => readWorkbook(bomb))).toBe('compression_ratio');

    expect(code(() => readWorkbook(zipSync({ 'hello.txt': strToU8('hi') })))).toBe('not_a_workbook');

    // Over the per-part budget but compressing only ~4x, so the ratio cap does not catch it.
    const big = new Uint8Array(XLSX_LIMITS.maxPartBytes + 1024);
    let seed = 1;
    for (let i = 0; i < big.length; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      big[i] = 65 + (seed >>> 30); // four letters: ~2 bits of entropy per byte
    }
    const heavy = zipSync({ 'xl/worksheets/sheet1.xml': big }, { level: 9 });
    expect(heavy.byteLength).toBeLessThan(XLSX_LIMITS.maxUploadBytes);
    expect(code(() => readWorkbook(heavy))).toBe('part_too_large');
    // The budgets are a measured choice (real workbook: 2.4 MB largest part, 3.1 MB in all);
    // raising them is a decision, so it has to change this line too.
    expect(XLSX_LIMITS.maxPartBytes).toBeLessThanOrEqual(16 * 1024 * 1024);
    expect(XLSX_LIMITS.maxTotalBytes).toBeLessThanOrEqual(32 * 1024 * 1024);
  });
});

describe('vacation tokens and date runs (F3, F4.1)', () => {
  it('classifies every token measured in the real workbook', () => {
    const s = (t: string) => classifyVacationToken(t).status;
    expect(['x', 'X', 'x '].map(s)).toEqual(['confirmed', 'confirmed', 'confirmed']);
    expect(['(x)', '(X)', 'x?', '?'].map(s)).toEqual(Array(4).fill('preliminary'));
    expect(s('1/2 X')).toBe('half_day');
    expect(s('FL')).toBe('parental_leave');
    expect(classifyVacationToken('Whit Monday')).toEqual({
      status: 'other_leave',
      note: 'Whit Monday',
      label: true,
    });
  });

  it('joins consecutive days, and weekend gaps only when asked', () => {
    const days = ['2025-10-31', '2025-10-27', '2025-11-03', '2025-10-28'];
    expect(coalesceDates(days, false)).toEqual([
      ['2025-10-27', '2025-10-28'],
      ['2025-10-31', '2025-10-31'],
      ['2025-11-03', '2025-11-03'],
    ]);
    expect(coalesceDates(days, true)).toEqual([
      ['2025-10-27', '2025-10-28'],
      ['2025-10-31', '2025-11-03'],
    ]);
  });

  it('reads Target Content month cells in English and Swedish', () => {
    expect(parseMonthDay('January')).toEqual({ month: 1, day: null });
    expect(parseMonthDay('Mars 2nd')).toEqual({ month: 3, day: 2 });
    expect(parseMonthDay('October 1st')).toEqual({ month: 10, day: 1 });
    expect(parseMonthDay('Q1')).toBeNull();
  });
});

describe('importTeamPlanning on the synthetic workbook', () => {
  const wb = readWorkbook(buildFixtureWorkbook());
  const plan = importTeamPlanning(wb, { anonymize: false });
  const codes = plan.report.warnings.map((w) => w.code);

  it('takes people, split teams and the rotation order from Vacations and Deploy Schedule', () => {
    expect(plan.people.map((p) => p.displayName)).toEqual([
      'Ada Testsson', 'Bo Exempel', 'Cia Prov', 'Doro Fiktiv', 'Eva Låtsas', 'Fia Påhitt', 'Gus Dummy',
    ]);
    expect(plan.people.find((p) => p.displayName === 'Doro Fiktiv')!.teams).toEqual([
      { name: 'Beta', weight: 0.5 },
      { name: 'Alpha', weight: 0.5 },
    ]);
    expect(plan.teams.map((t) => [t.name, t.rotationOrder, t.participatesInDeployRotation])).toEqual([
      ['Alpha', 1, true],
      ['Beta', 2, true],
      ['Gamma', 3, true],
    ]);
    expect(plan.report.warnings).toContainEqual({ code: 'person_without_team', sheet: 'Vacations', count: 2 });
    expect(codes).toEqual(expect.arrayContaining(['no_country_column', 'min_devs_defaulted', 'no_role_floors']));
  });

  it('restores the non-date in the date row instead of dropping that day (measured AO2)', () => {
    expect(plan.report.warnings).toContainEqual({
      code: 'date_cell_inferred',
      sheet: 'Vacations',
      count: 1,
      values: ['AO2'],
    });
    expect(plan.absences.filter((a) => a.startDate === '2025-11-28').map((a) => a.status).sort()).toEqual([
      'confirmed',
      'half_day',
    ]);
  });

  it('turns day cells into typed, coalesced absences', () => {
    expect(plan.absences.map((a) => [a.personName, a.startDate, a.endDate, a.status, a.note])).toEqual([
      ['Bo Exempel', '2025-10-27', '2025-11-03', 'confirmed', null],
      ['Bo Exempel', '2025-11-28', '2025-11-28', 'confirmed', null],
      ['Cia Prov', '2025-11-10', '2025-11-13', 'preliminary', null],
      ['Cia Prov', '2025-11-28', '2025-11-28', 'half_day', null],
      ['Doro Fiktiv', '2025-12-01', '2025-12-03', 'parental_leave', null],
      ['Eva Låtsas', '2025-11-17', '2025-11-17', 'other_leave', 'Carnival Monday'],
      ['Eva Låtsas', '2025-11-18', '2025-11-18', 'confirmed', null],
    ]);
    expect(plan.report.vacationCells).toEqual({
      confirmed: 8,
      preliminary: 4,
      half_day: 1,
      parental_leave: 3,
      other_leave: 1,
    });
    expect(plan.report.warnings).toContainEqual({
      code: 'vacation_label',
      sheet: 'Vacations',
      count: 1,
      values: ['Carnival Monday'],
    });
  });

  it('maps deploy statuses, keeps comments and reports status-less rows', () => {
    expect(plan.deploySlots.map((s) => [s.deployDate, s.status, s.leadTeamName, s.leadPersonName, s.comment])).toEqual([
      ['2025-10-28', 'deploy', 'Alpha', 'Bo Exempel', null],
      ['2025-11-04', 'deploy', 'Alpha', null, null],
      ['2025-11-11', 'no_deploy', 'Beta', null, 'Vacation pause'],
      ['2025-11-18', 'bugfix_only', 'Beta', null, 'Bugfix only'],
      ['2025-11-25', 'deploy', 'Gamma', null, null],
      ['2025-12-02', 'deploy', 'Gamma', null, null],
      ['2025-12-09', 'deploy', 'Alpha', null, null],
    ]);
    expect(plan.report.warnings).toContainEqual({
      code: 'unknown_deploy_status',
      sheet: 'Deploy Schedule',
      count: 1,
      values: ['(empty)'],
    });
    expect(plan.report.warnings).toContainEqual({ code: 'ignored_cells', sheet: 'Deploy Schedule', count: 4 });
  });

  it('collapses per-day event rows into spans and keeps same-day events apart (F3)', () => {
    const items = plan.planningItems.map((i) => [i.stream, i.title, i.startDate, i.endDate, i.isTentative, i.deadlineDate]);
    expect(items).toEqual(
      expect.arrayContaining([
        ['impacting_event', 'Roadmap Sync #1', '2025-11-17', '2025-11-19', false, null],
        ['release', 'Vendor 1.2 Release', '2025-11-25', '2025-11-25', false, null],
        ['impacting_event', 'Partner Briefing', '2025-11-25', '2025-11-25', true, null],
        ['impacting_event', 'Dev Meet #2 (preliminary)', '2025-12-04', '2025-12-04', true, null],
        ['hr', 'Deployschema for Christmas Holidays', '2025-11-06', '2025-11-06', false, '2025-11-06'],
        ['hr', 'Self evaluation', '2025-11-14', '2025-11-14', false, '2025-11-14'],
        ['demo', 'Demo', '2025-11-26', '2025-11-26', false, null],
      ]),
    );
    expect(plan.calendars).toEqual([
      {
        code: 'SE',
        name: 'Sweden (SE)',
        entries: [
          { startDate: '2025-11-01', endDate: '2025-11-01', name: 'All Saints’ Day', kind: 'public_holiday' },
          { startDate: '2025-11-24', endDate: '2025-11-28', name: 'Sport Break', kind: 'school_break' },
        ],
      },
    ]);
  });

  it('places Target Content months in the target year and skips rows held elsewhere', () => {
    expect(plan.report.targetYear).toBe(2026);
    const tc = plan.planningItems
      .filter((i) => ['Target setting', 'Evaluate performance', 'Knowledge fika', 'Ops review with Bo'].includes(i.title))
      .map((i) => [i.title, i.stream, i.startDate, i.endDate, i.recurrenceRule]);
    expect(tc).toEqual(
      expect.arrayContaining([
        ['Target setting', 'hr', '2026-01-01', '2026-03-31', 'Q1'],
        ['Evaluate performance', 'hr', '2026-10-01', '2027-01-31', 'Q4'],
        ['Knowledge fika', 'ceremony', '2026-01-01', '2026-12-31', 'Weekly'],
        ['Ops review with Bo', 'ceremony', '2026-03-02', '2026-03-02', 'Yearly'],
      ]),
    );
    expect(plan.planningItems.some((i) => i.title === 'Vendor spring release')).toBe(false);
    expect(plan.report.warnings.filter((w) => w.code === 'target_content_represented_elsewhere').map((w) => w.row)).toEqual([5, 6]);
    expect(plan.report.warnings).toContainEqual({ code: 'target_content_without_period', sheet: 'Target Content', row: 7 });
    expect(importTeamPlanning(wb, { anonymize: false, targetYear: 2030 }).planningItems.find((i) => i.title === 'Target setting')!.startDate).toBe('2030-01-01');
  });
});

describe('anonymizer (R6.2, D2)', () => {
  it('assigns unique synthetic names by order, never from the name itself', () => {
    const names = Array.from({ length: 2000 }, (_, i) => syntheticName(i));
    expect(new Set(names).size).toBe(2000);
    const a = createNameAnonymizer(['Zed One', 'Amy Two']);
    const b = createNameAnonymizer(['Amy Two', 'Zed One']);
    expect(a.name('Zed One')).toBe(syntheticName(0));
    expect(b.name('Zed One')).toBe(syntheticName(1));
    expect(a.name('Amy Two')).toBe(b.name('Zed One'));
  });

  it('never hands out a synthetic name sharing a name part with anyone in the upload', () => {
    // MEASURED 2026-11-30: one synthetic name equalled a real full name in the real workbook.
    const realLookalike = syntheticName(0);
    const [first, last] = realLookalike.split(' ');
    const an = createNameAnonymizer([realLookalike, `Someone ${last}`, `${first} Else`]);
    const out = [an.name(realLookalike), an.name(`Someone ${last}`), an.name(`${first} Else`)];
    for (const n of out) {
      expect(n.split(' ')).not.toContain(first);
      expect(n.split(' ')).not.toContain(last);
    }
    expect(new Set(out).size).toBe(3);
  });

  it('scrubs full names and name parts in free text, in one pass', () => {
    const an = createNameAnonymizer(['Bo Exempel', 'Åsa Öberg']);
    const [bo, asa] = [syntheticName(0), syntheticName(1)];
    expect(an.text('Ops review with Bo; owner {Bo Exempel}; BO stays')).toBe(
      `Ops review with ${bo.split(' ')[0]}; owner {${bo}}; BO stays`,
    );
    // Unicode word boundaries: "Åsa" inside "Åsaberg" is not a name.
    expect(an.text('Åsa and Åsaberg')).toBe(`${asa.split(' ')[0]} and Åsaberg`);
  });

  it('leaves no real name anywhere in an anonymized import', () => {
    const plan = importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: true });
    expect(leakedNames(JSON.stringify(plan))).toEqual([]);
    expect(plan.report.anonymized).toBe(true);
    expect(plan.report.namesReplaced).toBeGreaterThan(FIXTURE_NAMES.length);
    // Shapes survive: same people count, same absences, same rotation.
    const plain = importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false });
    expect(plan.absences.map((a) => [a.startDate, a.endDate, a.status])).toEqual(
      plain.absences.map((a) => [a.startDate, a.endDate, a.status]),
    );
    expect(plan.deploySlots.map((s) => s.leadTeamName)).toEqual(plain.deploySlots.map((s) => s.leadTeamName));
  });
});

/** ImportPlan → the records the API would load after commit, with readable fake ids. */
function planToRecords(plan: ImportPlan): ExportRecords {
  const ws = 'ws';
  const teamId = (n: string | null) => (n ? `team:${n}` : null);
  const personId = (n: string | null) => (n ? `person:${n}` : null);
  return {
    teams: plan.teams.map((t) => ({ id: teamId(t.name)!, workspaceId: ws, ...t })),
    people: plan.people.map((p) => ({
      id: personId(p.displayName)!,
      workspaceId: ws,
      displayName: p.displayName,
      role: p.role,
      managerName: p.managerName,
      calendarId: `cal:${p.calendarCode}`,
      active: true,
      teams: p.teams.map((t) => ({ teamId: teamId(t.name)!, weight: t.weight })),
    })),
    calendars: plan.calendars.map((c) => ({
      id: `cal:${c.code}`,
      workspaceId: ws,
      code: c.code,
      name: c.name,
      entries: c.entries.map((e, i) => ({ id: `hol:${i}`, calendarId: `cal:${c.code}`, ...e })),
    })),
    absences: plan.absences.map((a, i) => ({
      id: `abs:${i}`,
      personId: personId(a.personName)!,
      startDate: a.startDate,
      endDate: a.endDate,
      status: a.status,
      note: a.note,
    })),
    roleCapacityRules: [],
    deploySlots: plan.deploySlots.map((s, i) => ({
      id: `slot:${i}`,
      workspaceId: ws,
      deployDate: s.deployDate,
      status: s.status,
      leadTeamId: teamId(s.leadTeamName),
      leadPersonId: personId(s.leadPersonName),
      comment: s.comment,
    })),
    planningItems: plan.planningItems.map((it, i) => ({ id: `item:${i}`, workspaceId: ws, ...it })),
  };
}

describe('export (R6.3)', () => {
  const original = importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false });
  const bytes = buildWorkbookXlsx(planToRecords(original));
  const again = importTeamPlanning(readWorkbook(bytes), { anonymize: false });

  it('is byte-stable for the same records', () => {
    expect(buildWorkbookXlsx(planToRecords(original))).toEqual(bytes);
  });

  it('round-trips people, absences, deploys, events, holidays and demos through the workbook layout', () => {
    expect(again.people).toEqual(original.people);
    expect(again.teams.map((t) => [t.name, t.rotationOrder])).toEqual(original.teams.map((t) => [t.name, t.rotationOrder]));
    expect(again.absences).toEqual(original.absences);
    // The status-less row is not a slot, so nothing about it can come back.
    expect(again.deploySlots).toEqual(original.deploySlots);
    expect(again.calendars).toEqual(original.calendars);
    const key = (p: ImportPlan) =>
      p.planningItems
        .map((i) => [i.stream, i.title, i.startDate, i.endDate, i.isTentative].join('|'))
        .sort();
    expect(key(again)).toEqual(key(original));
    expect(again.report.targetYear).toBe(original.report.targetYear);
  });

  it('round-trips freeze windows and deploy statuses the real workbook never used', () => {
    const records = planToRecords(original);
    records.deploySlots[1]!.status = 'freeze';
    records.planningItems.push({
      id: 'item:freeze',
      workspaceId: 'ws',
      stream: 'freeze_window',
      processArea: 'HOLIDAY',
      title: 'Christmas freeze',
      startDate: '2025-12-20',
      endDate: '2026-01-06',
      reminderDate: null,
      deadlineDate: null,
      isTentative: false,
      ownerRole: null,
      recurrenceRule: null,
      notes: null,
    });
    const back = importTeamPlanning(readWorkbook(buildWorkbookXlsx(records)), { anonymize: false });
    expect(back.deploySlots[1]!.status).toBe('freeze');
    expect(back.planningItems.find((i) => i.title === 'Christmas freeze')).toMatchObject({
      stream: 'freeze_window',
      startDate: '2025-12-20',
      endDate: '2026-01-06',
    });
  });
});

/** A minimal workbook from raw sheet XML, for hostile-shape tests. */
function rawWorkbook(sheets: Record<string, string>): Uint8Array {
  const names = Object.keys(sheets);
  const files: Record<string, Uint8Array> = {
    'xl/workbook.xml': strToU8(
      `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${names
        .map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`)
        .join('')}</sheets></workbook>`,
    ),
    'xl/_rels/workbook.xml.rels': strToU8(
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${names
        .map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/s${i + 1}.xml"/>`)
        .join('')}</Relationships>`,
    ),
  };
  names.forEach((n, i) => {
    files[`xl/worksheets/s${i + 1}.xml`] = strToU8(
      `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheets[n]}</sheetData></worksheet>`,
    );
  });
  return zipSync(files);
}

const inl = (ref: string, text: string) => `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`;
const VAC_HEADER = `<row r="2"><c r="E2"><v>45953</v></c><c r="F2"><v>45954</v></c></row><row r="5">${inl('A5', 'What/Who')}${inl('B5', 'Team')}${inl('C5', 'Role')}${inl('D5', 'Manager')}</row>`;

describe('hostile workbook shapes (review of PR #7)', () => {
  it('refuses cell coordinates beyond Excel limits instead of looping up to them', () => {
    const farCol = rawWorkbook({ Vacations: `${VAC_HEADER}<row r="6">${inl('ZZZZZZZZZZ6', 'x')}</row>` });
    expect(code(() => readWorkbook(farCol))).toBe('cell_out_of_range');
    const farRow = rawWorkbook({ Vacations: `${VAC_HEADER}<row r="1000000000000">${inl('A1000000000000', 'x')}</row>` });
    expect(code(() => readWorkbook(farRow))).toBe('cell_out_of_range');
  });

  it('costs time in proportion to the cells present, not their coordinates', () => {
    // A far corner within Excel's limits, plus 2,000 names (the people cap) against 16,000
    // date columns: a row × column loop is 32 million lookups; a cell loop is ~18,000.
    const dates = Array.from({ length: 16000 }, (_, i) => `<c r="${columnLetters(5 + i)}2"><v>${45953 + i}</v></c>`).join('');
    const people = Array.from({ length: IMPORT_LIMITS.maxPeople }, (_, i) => `<row r="${6 + i}">${inl(`A${6 + i}`, `P${i}`)}${inl(`C${6 + i}`, 'Developer')}</row>`).join('');
    const wb = rawWorkbook({
      Vacations: `<row r="2">${dates}</row><row r="5">${inl('A5', 'What/Who')}${inl('B5', 'Team')}${inl('C5', 'Role')}</row>${people}<row r="1048576">${inl('XFD1048576', 'x')}</row>`,
      'Deploy Schedule': `<row r="1">${inl('A1', 'Date')}</row><row r="1048576">${inl('XFD1048576', 'x')}</row>`,
    });
    const t0 = performance.now();
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(plan.people).toHaveLength(IMPORT_LIMITS.maxPeople);
  }, 60_000);

  it('reports impossible dates instead of passing them on to the database', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('C6', 'Developer')}</row>`,
      'Demo Schedule': `<row r="1">${inl('A1', 'Date')}</row><row r="2">${inl('A2', '2025-13-45')}${inl('B2', 'Demo')}</row>`,
      'Target Content': `<row r="1">${inl('A1', 'Process')}${inl('D1', 'Activity')}${inl('E1', 'Start')}${inl('F1', 'End')}</row><row r="2">${inl('A2', 'HR')}${inl('D2', 'Bad day')}${inl('E2', 'February 30')}${inl('F2', 'March')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(plan.planningItems).toEqual([]);
    expect(plan.report.warnings).toContainEqual({ code: 'unparseable_date', sheet: 'Demo Schedule', row: 2 });
    expect(plan.report.warnings).toContainEqual({ code: 'unparseable_date', sheet: 'Target Content', row: 2 });
  });

  it('scrubs full names in any letter case, and keeps team names as written', () => {
    const an = createNameAnonymizer(['Bo Exempel']);
    expect(an.text('ping BO EXEMPEL and bo exempel')).not.toMatch(/exempel/i);
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'Bo Exempel')}${inl('B6', 'Team Exempel')}${inl('C6', 'Developer')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: true });
    // Team names are not secret (operator, 2026-11-30): they pass through untouched.
    expect(plan.teams.map((t) => t.name)).toEqual(['Team Exempel']);
    expect(plan.people[0]!.teams).toEqual([{ name: 'Team Exempel', weight: 1 }]);
    expect(plan.people[0]!.displayName).not.toMatch(/Exempel/);
  });
});

describe('second review of PR #7', () => {
  it('runs every free-text path through the anonymizer: status values and holiday names', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'Bo Exempel')}${inl('C6', 'Developer')}</row>`,
      'Deploy Schedule': `<row r="1">${inl('A1', 'Date')}${inl('B1', 'Status')}</row><row r="2"><c r="A2"><v>45958</v></c>${inl('B2', 'ask Bo Exempel')}</row>`,
      'Public Holidays': `<row r="1">${inl('A1', 'Date')}${inl('B1', 'Holiday')}</row><row r="2"><c r="A2"><v>45960</v></c>${inl('B2', 'Exempel farewell')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: true });
    expect(JSON.stringify(plan)).not.toMatch(/Exempel/);
    expect(plan.calendars[0]!.entries).toHaveLength(1);
    expect(plan.report.warnings.find((w) => w.code === 'unknown_deploy_status')!.count).toBe(1);
  });

  it('reports a person listed twice instead of dropping the second row silently', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('C6', 'Developer')}</row><row r="7">${inl('A7', 'P One')}${inl('C7', 'Developer')}${inl('E7', 'x')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(plan.people).toHaveLength(1);
    expect(plan.report.warnings).toContainEqual({ code: 'duplicate_person', sheet: 'Vacations', row: 7 });
  });

  it('re-imports the export of a workspace with no dated records', () => {
    const empty: ExportRecords = {
      teams: [], people: [], calendars: [], absences: [], roleCapacityRules: [], deploySlots: [], planningItems: [],
    };
    const plan = importTeamPlanning(readWorkbook(buildWorkbookXlsx(empty)), { anonymize: true });
    expect(plan.people).toEqual([]);
  });
});

describe('third review of PR #7', () => {
  it('treats date serials past 9999-12-31 as unreadable, not as a crash', () => {
    expect(serialToIsoDate(2958465)).toBe('9999-12-31');
    expect(serialToIsoDate(2958466)).toBeNull();
    expect(serialToIsoDate(3_000_000)).toBeNull();
    expect(serialToIsoDate(1e12)).toBeNull();
    const wb = rawWorkbook({
      Vacations: `<row r="2"><c r="E2"><v>45953</v></c><c r="F2"><v>3000000</v></c><c r="G2"><v>45955</v></c><c r="H2"><v>1e12</v></c></row><row r="5">${inl('A5', 'What/Who')}${inl('B5', 'Team')}${inl('C5', 'Role')}</row><row r="6">${inl('A6', 'P One')}${inl('C6', 'Developer')}${inl('H6', 'x')}</row>`,
      'Demo Schedule': `<row r="1">${inl('A1', 'Date')}</row><row r="2"><c r="A2"><v>1e12</v></c>${inl('B2', 'Demo')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(plan.report.warnings).toContainEqual({ code: 'unparseable_date', sheet: 'Demo Schedule', row: 2 });
    expect(plan.report.warnings).toContainEqual({ code: 'date_cell_inferred', sheet: 'Vacations', count: 1, values: ['F2'] });
    expect(plan.report.warnings).toContainEqual({ code: 'unparseable_date', sheet: 'Vacations', row: 2, count: 1 });
  });
});

describe('fourth review of PR #7: export work is bounded by records, not date spans', () => {
  const baseRecords = (): ExportRecords => planToRecords(importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false }));
  const huge = {
    workspaceId: 'ws', processArea: null, reminderDate: null, deadlineDate: null, isTentative: false,
    ownerRole: null, recurrenceRule: null, notes: null, startDate: '0001-01-01', endDate: '9999-12-31',
  };

  it('clips 0001..9999 spans to the export window instead of writing millions of rows', () => {
    const r = baseRecords();
    r.planningItems.push({ ...huge, id: 'item:demo', stream: 'demo', title: 'Forever demo' });
    r.planningItems.push({ ...huge, id: 'item:event', stream: 'impacting_event', title: 'Forever event' });
    r.absences.push({ id: 'abs:x', personId: r.people[1]!.id, startDate: '0001-01-01', endDate: '9999-12-31', status: 'confirmed', note: null });
    r.calendars[0]!.entries.push({ id: 'hol:x', calendarId: r.calendars[0]!.id, startDate: '0001-01-01', endDate: '9999-12-31', name: 'Forever', kind: 'school_break' });
    const t0 = performance.now();
    const bytes = buildWorkbookXlsx(r);
    expect(performance.now() - t0).toBeLessThan(2000);
    const wb = readWorkbook(bytes);
    for (const name of ['Demo Schedule', 'Impacting Events', 'Public Holidays']) {
      expect(wb.sheets.get(name)!.maxRow).toBeLessThanOrEqual(3 * EXPORT_MAX_DAYS);
    }
    expect(wb.sheets.get('Vacations')!.maxCol).toBeLessThanOrEqual(4 + EXPORT_MAX_DAYS);
    // The window is anchored on deploys and absences that are not hostile-wide.
    expect(importTeamPlanning(wb, { anonymize: false }).deploySlots).toHaveLength(7);
  });

  it('refuses an export over the row budget with a code instead of building it', () => {
    const r = baseRecords();
    // 500 items x 1,096 days x 2 cells = 1.1 million cells, over the 1 million budget.
    for (let i = 0; i < 500; i++) r.planningItems.push({ ...huge, id: `item:${i}`, stream: 'demo', title: `D${i}` });
    let code = 'none';
    try {
      buildWorkbookXlsx(r);
    } catch (e) {
      code = e instanceof ExportTooLargeError ? 'export_too_large' : String(e);
    }
    expect(code).toBe('export_too_large');
  });
});

describe('fifth review of PR #7: name-count bounds', () => {
  it('refuses more teams or people than one import may hold, quickly', () => {
    const teams = Array.from({ length: 100_000 }, (_, i) => `Team${i}`).join('/');
    const wb = rawWorkbook({ Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('B6', teams)}${inl('C6', 'Developer')}</row>` });
    const t0 = performance.now();
    let caught = '';
    try {
      importTeamPlanning(readWorkbook(wb), { anonymize: true });
    } catch (e) {
      caught = e instanceof ImportError ? e.code : String(e);
    }
    expect(caught).toBe('too_many_teams');
    expect(performance.now() - t0).toBeLessThan(2000);
  }, 60_000);

  it('handles the largest allowed import in linear time, anonymizer on', () => {
    const teams = Array.from({ length: IMPORT_LIMITS.maxTeams - 1 }, (_, i) => `Team${i}`).join('/');
    const rows = Array.from({ length: IMPORT_LIMITS.maxPeople }, (_, i) =>
      `<row r="${6 + i}">${inl(`A${6 + i}`, `Given${i} Family${i}`)}${inl(`B${6 + i}`, i === 0 ? teams : `Team${i % 50}`)}${inl(`C${6 + i}`, 'Developer')}${inl(`D${6 + i}`, `Given${(i + 1) % 100} Family${(i + 1) % 100}`)}</row>`,
    ).join('');
    const wb = rawWorkbook({ Vacations: `${VAC_HEADER}${rows}` });
    const t0 = performance.now();
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: true });
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(plan.people).toHaveLength(IMPORT_LIMITS.maxPeople);
    expect(new Set(plan.teams.map((t) => t.shortCode)).size).toBe(plan.teams.length);
  }, 60_000);

  it('scrubs a lone name part in any case, but leaves short all-caps acronyms', () => {
    const an = createNameAnonymizer(['Bo Exempel']);
    const out = an.text('exempel, EXEMPEL and Exempel; BO stays; bo goes');
    expect(out).not.toMatch(/exempel/i);
    expect(out).toContain('BO stays');
    expect(out).not.toMatch(/\bbo goes/);
  });

  it('reports names that only differ past the stored width as duplicates', () => {
    const long = 'N'.repeat(130);
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', `${long}a`)}${inl('C6', 'Developer')}</row><row r="7">${inl('A7', `${long}b`)}${inl('C7', 'Developer')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(plan.people).toHaveLength(1);
    expect(plan.report.warnings).toContainEqual({ code: 'duplicate_person', sheet: 'Vacations', row: 7 });
  });
});

describe('sixth review of PR #7', () => {
  it('counts a team named twice in one cell once', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('B6', 'Alpha / Alpha / Beta')}${inl('C6', 'Developer')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: false });
    expect(plan.people[0]!.teams).toEqual([
      { name: 'Alpha', weight: 0.5 },
      { name: 'Beta', weight: 0.5 },
    ]);
  });

  it('scrubs a deploy lead named nowhere else, wherever the name appears', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('C6', 'Developer')}</row>`,
      'Deploy Schedule': `<row r="1">${inl('A1', 'Date')}${inl('B1', 'Status')}${inl('D1', 'Responsible Person')}${inl('E1', 'Comment')}</row><row r="2"><c r="A2"><v>45958</v></c>${inl('B2', 'Deploy')}${inl('D2', 'Vera Okänd')}${inl('E2', 'Ask Vera Okänd first')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: true });
    expect(JSON.stringify(plan)).not.toMatch(/Okänd|Vera/);
    expect(plan.report.warnings.map((w) => w.code)).toContain('lead_person_not_found');
  });
});

describe('eighth review of PR #7', () => {
  it('terminates when the upload uses every first and last name of the synthetic lists', () => {
    // Every synthetic first name, and every synthetic last name, appears among the real names.
    const firsts = Array.from({ length: 40 }, (_, i) => syntheticName(i).split(' ')[0]!);
    const lasts = Array.from({ length: 41 }, (_, i) => syntheticName(i * 40).split(' ')[1]!);
    const real = [...firsts.map((f) => `${f} Zz`), ...lasts.map((l) => `Qq ${l}`)];
    const t0 = performance.now();
    const an = createNameAnonymizer(real);
    const out = real.map((n) => an.name(n));
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(new Set(out).size).toBe(real.length);
    const realTokens = new Set(real.flatMap((n) => n.split(' ')));
    for (const n of out) for (const t of n.split(' ')) expect(realTokens.has(t)).toBe(false);
  });

  it('scrubs a name standing in the role column', () => {
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'Bo Exempel')}${inl('C6', 'Developer')}</row><row r="7">${inl('A7', 'P Two')}${inl('C7', 'Assistant to Exempel')}</row>`,
    });
    const plan = importTeamPlanning(readWorkbook(wb), { anonymize: true });
    expect(plan.people.map((p) => p.role)).toEqual(['Developer', expect.not.stringMatching(/Exempel/)]);
  });
});

describe('ninth review of PR #7: no quadratic builders', () => {
  it('reads 150,000 rows of one holiday name in linear time', () => {
    const rows = Array.from({ length: 150_000 }, (_, i) => `<row r="${i + 2}"><c r="A${i + 2}"><v>${45958 + (i % 3000)}</v></c>${inl(`B${i + 2}`, 'Same')}</row>`).join('');
    const wb = rawWorkbook({
      Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P One')}${inl('C6', 'Developer')}</row>`,
      'Public Holidays': `<row r="1">${inl('A1', 'Date')}</row>${rows}`,
    });
    const parsed = readWorkbook(wb);
    const t0 = performance.now();
    const plan = importTeamPlanning(parsed, { anonymize: true });
    expect(performance.now() - t0).toBeLessThan(3000);
    expect(plan.calendars[0]!.entries).toEqual([
      { startDate: '2025-10-28', endDate: '2034-01-13', name: 'Same', kind: 'public_holiday' },
    ]);
  }, 60_000);

  it('exports 60 people x 16,000 absences and 100,000 holiday entries in linear time', () => {
    const base = planToRecords(importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false }));
    for (let p = 0; p < 60; p++) {
      const pid = `extra${p}`;
      base.people.push({ ...base.people[1]!, id: pid, displayName: `Extra ${p}` });
      for (let i = 0; i < 16_000; i++) {
        const d = new Date(Date.UTC(2025, 9, 1) + i * 86_400_000).toISOString().slice(0, 10);
        base.absences.push({ id: `a${p}-${i}`, personId: pid, startDate: d, endDate: d, status: i % 2 ? 'confirmed' : 'preliminary', note: null });
      }
    }
    const cal = base.calendars[0]!;
    for (let i = 0; i < 100_000; i++) {
      cal.entries.push({ id: `h${i}`, calendarId: cal.id, startDate: '2027-01-01', endDate: '2027-01-01', name: `H${i}`, kind: 'public_holiday' });
    }
    const t0 = performance.now();
    let outcome = 'built';
    try {
      buildWorkbookXlsx(base);
    } catch (e) {
      outcome = e instanceof ExportTooLargeError ? 'too_large' : String(e);
    }
    expect(['built', 'too_large']).toContain(outcome);
    expect(performance.now() - t0).toBeLessThan(5000);
  }, 120_000);
});

describe('tenth review of PR #7: names with glued suffixes and hyphens', () => {
  it('scrubs Swedish possessives and hyphenated given names in free text', () => {
    const an = createNameAnonymizer(['Bo Exempel', 'Anna-Karin Prov']);
    const out = an.text("Bos semester; täcker för Exempels deploy; Lars' och Exempel:s; Karin tar över; Anna-Karins kod");
    expect(out).not.toMatch(/\bBos\b|Exempel|Karin|Anna/);
    expect(out).toMatch(/s semester/); // the possessive survives on the synthetic name
  });

  it('refuses or truncates a part whose ZIP header understates its size, never inflating past it', () => {
    const n = 4 * 1024 * 1024;
    const big = new Uint8Array(n);
    let seed = 1;
    for (let i = 0; i < n; i++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      big[i] = 65 + (seed >>> 30);
    }
    const zip = zipSync({ 'xl/worksheets/sheet1.xml': big, 'xl/workbook.xml': strToU8('<workbook/>') }, { level: 6 });
    const dv = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
    dv.setUint32(22, 1024, true); // local header: uncompressed size
    for (let i = zip.length - 22; i >= 0; i--) {
      if (dv.getUint32(i, true) === 0x02014b50 && new TextDecoder().decode(zip.subarray(i + 46, i + 46 + 24)) === 'xl/worksheets/sheet1.xml') {
        dv.setUint32(i + 24, 1024, true);
        break;
      }
    }
    // MEASURED 2026-11-30 (fflate 0.8.3): output stops at the declared size, silently. Whatever
    // happens next, the reader must not throw anything but an XlsxError.
    expect(code(() => readWorkbook(zip))).not.toMatch(/^other/);
  });
});

describe('eleventh review of PR #7', () => {
  it('drops lone surrogate halves so the export still re-imports', () => {
    const r = planToRecords(importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false }));
    r.planningItems.push({
      id: 'item:surrogate', workspaceId: 'ws', stream: 'demo', processArea: null, title: 'Broken \uD800 title',
      startDate: '2025-11-27', endDate: '2025-11-27', reminderDate: null, deadlineDate: null,
      isTentative: false, ownerRole: null, recurrenceRule: null, notes: null,
    });
    const back = importTeamPlanning(readWorkbook(buildWorkbookXlsx(r)), { anonymize: false });
    expect(back.planningItems.some((i) => i.title === 'Broken title')).toBe(true); // whitespace collapses on import
  });
});

describe('twelfth review of PR #7', () => {
  it('never hands out a synthetic name sharing a part with a real one, in any letter case', () => {
    const [first, last] = syntheticName(0).split(' ') as [string, string];
    const an = createNameAnonymizer([`${first.toUpperCase()} ${last.toLowerCase()}`]);
    const fake = an.name(`${first.toUpperCase()} ${last.toLowerCase()}`);
    expect(fake.toLowerCase().split(' ')).not.toContain(first.toLowerCase());
    expect(fake.toLowerCase().split(' ')).not.toContain(last.toLowerCase());
  });
});

describe('thirteenth review of PR #7', () => {
  it('caps the export window at 9999-12-31 instead of comparing against "+010000"', () => {
    const r = planToRecords(importTeamPlanning(readWorkbook(buildFixtureWorkbook()), { anonymize: false }));
    r.deploySlots = [];
    r.absences = [];
    r.planningItems = [{
      id: 'late', workspaceId: 'ws', stream: 'demo', processArea: null, title: 'Late demo',
      startDate: '9998-06-01', endDate: '9998-06-01', reminderDate: null, deadlineDate: null,
      isTentative: false, ownerRole: null, recurrenceRule: null, notes: null,
    }];
    const wb = readWorkbook(buildWorkbookXlsx(r));
    expect(wb.sheets.get('Demo Schedule')!.maxRow).toBe(2);
  });
});

describe('OWASP resource bounds: memberships, roles, absences, holidays, deploy slots and planning items', () => {
  const expectImportError = (wb: Uint8Array, expectedCode: string) => {
    let caught = 'none';
    try {
      importTeamPlanning(readWorkbook(wb), { anonymize: false });
    } catch (e) {
      caught = e instanceof ImportError ? e.code : String(e);
    }
    expect(caught).toBe(expectedCode);
  };

  it('refuses imports exceeding maxRoles', () => {
    const rows = Array.from({ length: 205 }, (_, i) =>
      `<row r="${6 + i}">${inl(`A${6 + i}`, `Person ${i}`)}${inl(`C${6 + i}`, `UniqueRole ${i}`)}</row>`,
    ).join('');
    expectImportError(rawWorkbook({ Vacations: `${VAC_HEADER}${rows}` }), 'too_many_roles');
  });

  it('anonymizes full role text before any 80-char width cut so split name parts cannot leak (work-planner:ADR-002)', () => {
    // "Astrid" straddles index 80 (62 + 14 = 76..82): slicing before textOut() would leave "Astr".
    const longRole = `${"X".repeat(62)} Assistant to Astrid Lindqvist`;
    const rows = [
      `<row r="6">${inl("A6", "Astrid Lindqvist")}${inl("C6", "Developer")}</row>`,
      `<row r="7">${inl("A7", "Henrik Berg")}${inl("C7", longRole)}</row>`,
    ].join('');
    const plan = importTeamPlanning(
      readWorkbook(rawWorkbook({ Vacations: `${VAC_HEADER}${rows}` })),
      { anonymize: true },
    );
    const roleOut = plan.people[1]!.role;
    expect(roleOut.toLowerCase()).not.toContain('astrid');
    expect(roleOut.toLowerCase()).not.toContain('astr');
    expect(roleOut.toLowerCase()).not.toContain('lindqvist');
    expect(roleOut.slice(0, 80).toLowerCase()).not.toContain('astr');
  });

  it('refuses imports exceeding maxMemberships (2,000 people x many teams amplification)', () => {
    const teamList = Array.from({ length: 20 }, (_, i) => `T${i}`).join('/');
    const rows = Array.from({ length: 1300 }, (_, i) =>
      `<row r="${6 + i}">${inl(`A${6 + i}`, `Person ${i}`)}${inl(`B${6 + i}`, teamList)}${inl(`C${6 + i}`, 'Developer')}</row>`,
    ).join('');
    expectImportError(rawWorkbook({ Vacations: `${VAC_HEADER}${rows}` }), 'too_many_memberships');
  });

  it('refuses imports exceeding maxAbsences', () => {
    // 105 non-contiguous dates (every 4 days so weekend bridging never merges) x 200 people = 21,000 absences
    const dates = Array.from({ length: 105 }, (_, i) => `<c r="${columnLetters(5 + i)}2"><v>${45953 + i * 4}</v></c>`).join('');
    const marks = Array.from({ length: 105 }, (_, i) => inl(`${columnLetters(5 + i)}ROW`, 'x')).join('');
    const rows = Array.from({ length: 200 }, (_, p) => {
      const r = 6 + p;
      return `<row r="${r}">${inl(`A${r}`, `P${p}`)}${inl(`C${r}`, 'Developer')}${marks.replaceAll('ROW', String(r))}</row>`;
    }).join('');
    const wb = rawWorkbook({
      Vacations: `<row r="2">${dates}</row><row r="5">${inl('A5', 'What/Who')}${inl('B5', 'Team')}${inl('C5', 'Role')}</row>${rows}`,
    });
    expectImportError(wb, 'too_many_absences');
  });

  it('refuses imports exceeding maxHolidayEntries, maxDeploySlots and maxPlanningItems', () => {
    const holRows = Array.from({ length: 5005 }, (_, i) =>
      `<row r="${2 + i}"><c r="A${2 + i}"><v>${45958 + i}</v></c>${inl(`B${2 + i}`, `Holiday ${i}`)}</row>`,
    ).join('');
    expectImportError(
      rawWorkbook({
        Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P1')}${inl('C6', 'Dev')}</row>`,
        'Public Holidays': `<row r="1">${inl('A1', 'Date')}</row>${holRows}`,
      }),
      'too_many_holiday_entries',
    );

    const depRows = Array.from({ length: 2005 }, (_, i) =>
      `<row r="${2 + i}"><c r="A${2 + i}"><v>${45958 + i}</v></c>${inl(`B${2 + i}`, 'Deploy')}</row>`,
    ).join('');
    expectImportError(
      rawWorkbook({
        Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P1')}${inl('C6', 'Dev')}</row>`,
        'Deploy Schedule': `<row r="1">${inl('A1', 'Date')}${inl('B1', 'Status')}</row>${depRows}`,
      }),
      'too_many_deploy_slots',
    );

    const demoRows = Array.from({ length: 10005 }, (_, i) =>
      `<row r="${2 + i}"><c r="A${2 + i}"><v>${45958 + (i % 365)}</v></c>${inl(`B${2 + i}`, `Demo ${i}`)}</row>`,
    ).join('');
    expectImportError(
      rawWorkbook({
        Vacations: `${VAC_HEADER}<row r="6">${inl('A6', 'P1')}${inl('C6', 'Dev')}</row>`,
        'Demo Schedule': `<row r="1">${inl('A1', 'Date')}</row>${demoRows}`,
      }),
      'too_many_planning_items',
    );
  });
});
