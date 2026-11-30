// What an `.xlsx` import found and decided (work-planner:WORK-PLANNER-R6.1): the dry-run preview
// the client shows before commit, and the record of a committed import. It carries counts,
// codes and positions — never raw cell text beyond what the anonymizer has already scrubbed.

export const IMPORT_WARNING_CODES = [
  /** An expected sheet is absent; its records are simply not imported. */
  'sheet_missing',
  /** The workbook has no country column: everyone is put on the operations calendar. */
  'no_country_column',
  /** Text other than an absence token in a vacation cell (e.g. a foreign holiday name). */
  'vacation_label',
  'person_without_team',
  /** A name listed on more than one Vacations row: only the first row is read. */
  'duplicate_person',
  'person_without_role',
  /** The workbook carries no per-team deploy floor; `minDevsOnDeploy` was set to 1. */
  'min_devs_defaulted',
  /** The workbook carries no role floors; `role_floor_breach` cannot fire until some are set. */
  'no_role_floors',
  'unknown_deploy_status',
  'duplicate_deploy_date',
  'lead_person_not_found',
  /** Unreadable dates; with `count`, the person cells dropped because their day was unknown. */
  'unparseable_date',
  /** A non-date in the Vacations date row, restored from its neighbours (cell refs in `values`). */
  'date_cell_inferred',
  'target_content_without_period',
  /** A Target Content row whose category another sheet holds with real dates (deploys, events, demos). */
  'target_content_represented_elsewhere',
  /** Non-empty cells outside the columns the importer reads (scratch notes). Counted, not read. */
  'ignored_cells',
] as const;
export type ImportWarningCode = (typeof IMPORT_WARNING_CODES)[number];

export interface ImportWarning {
  code: ImportWarningCode;
  sheet?: string;
  /** 1-based workbook row, where one applies. */
  row?: number;
  count?: number;
  /** Distinct values behind the warning (labels, statuses). Already anonymized when on. */
  values?: string[];
}

export interface ImportReport {
  anonymized: boolean;
  /** Name occurrences replaced by the anonymizer, in names and in free text. */
  namesReplaced: number;
  /** Calendar year for month-only Target Content periods; null when the workbook has no dates. */
  targetYear: number | null;
  sheets: Array<{ name: string; status: 'read' | 'missing' }>;
  counts: {
    people: number;
    teams: number;
    rotationTeams: number;
    holidayEntries: number;
    absences: number;
    deploySlots: number;
    planningItems: Record<string, number>;
  };
  /** Vacation cell tokens by absence status, e.g. `{ confirmed: 1718, preliminary: 21 }`. */
  vacationCells: Record<string, number>;
  warnings: ImportWarning[];
}
