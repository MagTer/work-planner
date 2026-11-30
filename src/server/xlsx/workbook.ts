// Bounded, data-only `.xlsx` reader (work-planner:WORK-PLANNER-R8). The upload is untrusted:
//
// - ZIP: only the parts a workbook needs are inflated; the entry count, each part's declared
//   size, their sum and the compression ratio are capped before inflating. A declared size can
//   lie low, but that does not get past the cap. MEASURED 2026-11-30 with fflate 0.8.3: a 40 MiB
//   part whose headers declared 1 MiB came out as exactly 1 MiB in 171 ms, silently cut short.
//   Inflating never goes past the declared, capped size. The check on the actual output stays as
//   a second line for any other library, but with fflate it cannot fire.
// - XML: any part carrying a DOCTYPE is refused before parsing. MEASURED 2026-11-30 with
//   fast-xml-parser 5.12.1: `<!DOCTYPE x [<!ENTITY a "AAAA">]><x>&a;&a;</x>` parsed to
//   "AAAAAAAA" — internal entities are expanded, which is the billion-laughs vector.
// - Cells: formulas are never evaluated; the cached value Excel stored is read as data. The
//   total cell count is capped.
//
// Every refusal is an XlsxError with a stable code, so the API can answer 400 with the reason.

import { unzipSync } from 'fflate';
import { XMLParser } from 'fast-xml-parser';

export const XLSX_LIMITS = {
  maxUploadBytes: 5 * 1024 * 1024,
  maxEntries: 500,
  /**
   * Inflated bytes a part / all parts may reach. Each is parsed in full, on the request thread.
   * MEASURED 2026-11-30: the real workbook's largest part is 2.4 MB and all of them sum to
   * 3.1 MB, so 16 / 32 MiB keep 6-10x headroom. Lowered from 48 / 96 MiB after the third
   * PR #7 review noted the CPU and memory each request could claim.
   */
  maxPartBytes: 16 * 1024 * 1024,
  maxTotalBytes: 32 * 1024 * 1024,
  /**
   * Inflated/compressed. MEASURED 2026-11-30 on the real `Team Planning.xlsx` (one sample): the
   * worst part was the 2.4 MB `Overview` sheet at 18.5x. 400x is a hypothesis with ~20x
   * headroom — re-measure if real uploads are refused with `compression_ratio`.
   */
  maxCompressionRatio: 400,
  maxCells: 1_000_000,
  /** Excel's own sheet limits. A coordinate past them is hostile, not data. */
  maxRow: 1_048_576,
  maxCol: 16_384,
} as const;

export type XlsxErrorCode =
  | 'too_large'
  | 'invalid_zip'
  | 'too_many_entries'
  | 'part_too_large'
  | 'compression_ratio'
  | 'xml_doctype'
  | 'invalid_xml'
  | 'not_a_workbook'
  | 'too_many_cells'
  | 'cell_out_of_range';

export class XlsxError extends Error {
  constructor(
    readonly code: XlsxErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'XlsxError';
  }
}

export type CellValue =
  | { kind: 'string'; value: string }
  | { kind: 'number'; value: number }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'error'; value: string };

export interface Sheet {
  name: string;
  /** Keyed by `row:col`, both 1-based. Empty cells are absent. */
  cells: Map<string, CellValue>;
  /**
   * Row → column → value, for walking only the cells that exist. Code that loops over row or
   * column *numbers* up to maxRow/maxCol does work set by the file's coordinates, not its size:
   * one cell at XFD1048576 made the importer take minutes (PR #7 review, measured 18.9 s on a
   * 3,000-row probe). Loop over `rowNumbers` / `rowEntries` instead.
   */
  rows: Map<number, Map<number, CellValue>>;
  maxRow: number;
  maxCol: number;
}

/** Row numbers holding at least one cell, ascending, from `from` on. */
export function rowNumbers(sheet: Sheet, from = 1): number[] {
  return [...sheet.rows.keys()].filter((r) => r >= from).sort((a, b) => a - b);
}

/** Cells of one row as [column, value], ascending by column. */
export function rowEntries(sheet: Sheet, row: number): Array<[number, CellValue]> {
  return [...(sheet.rows.get(row) ?? new Map<number, CellValue>()).entries()].sort((a, b) => a[0] - b[0]);
}

export interface Workbook {
  sheets: Map<string, Sheet>;
  /** Sheet names in workbook order. */
  sheetOrder: string[];
  date1904: boolean;
}

export function cellKey(row: number, col: number): string {
  return `${row}:${col}`;
}

export function getCell(sheet: Sheet, row: number, col: number): CellValue | undefined {
  return sheet.cells.get(cellKey(row, col));
}

/** `A` → 1, `Z` → 26, `AA` → 27. */
export function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n;
}

export function columnLetters(index: number): string {
  let s = '';
  let n = index;
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const DAY_MS = 86_400_000;
const LAST_EXCEL_DAY_MS = Date.UTC(9999, 11, 31);

/**
 * Excel serial date → ISO date. The 1900 system counts from 1899-12-30 for every serial after
 * Excel's fictitious 1900-02-29 (serial 60); earlier serials are not planning dates and are
 * refused. Fractions (times) are dropped.
 */
export function serialToIsoDate(serial: number, date1904 = false): string | null {
  if (!Number.isFinite(serial)) return null;
  const whole = Math.floor(serial);
  if (date1904 ? whole < 0 : whole <= 60) return null;
  const ms = (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30)) + whole * DAY_MS;
  // Excel's last date. Past it, toISOString() either throws (1e12) or writes "+010000-01",
  // which every later date step rejects with a RangeError — a 500 (third PR #7 review).
  if (ms > LAST_EXCEL_DAY_MS) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

export function isoDateToSerial(iso: string): number {
  return Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / DAY_MS);
}

function unzipBounded(data: Uint8Array, wanted: (name: string) => boolean): Map<string, Uint8Array> {
  if (data.byteLength > XLSX_LIMITS.maxUploadBytes) {
    throw new XlsxError('too_large', `Upload exceeds ${XLSX_LIMITS.maxUploadBytes} bytes`);
  }
  let entries = 0;
  let declaredTotal = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(data, {
      filter(file) {
        entries++;
        if (entries > XLSX_LIMITS.maxEntries) {
          throw new XlsxError('too_many_entries', `More than ${XLSX_LIMITS.maxEntries} ZIP entries`);
        }
        if (!wanted(file.name)) return false;
        if (file.originalSize > XLSX_LIMITS.maxPartBytes) {
          throw new XlsxError('part_too_large', 'A workbook part exceeds the size limit');
        }
        if (file.size > 0 && file.originalSize / file.size > XLSX_LIMITS.maxCompressionRatio) {
          throw new XlsxError('compression_ratio', 'A workbook part is compressed suspiciously well');
        }
        declaredTotal += file.originalSize;
        if (declaredTotal > XLSX_LIMITS.maxTotalBytes) {
          throw new XlsxError('part_too_large', 'Workbook parts exceed the total size limit');
        }
        return true;
      },
    });
  } catch (err) {
    if (err instanceof XlsxError) throw err;
    throw new XlsxError('invalid_zip', 'Not a readable ZIP archive');
  }
  const out = new Map<string, Uint8Array>();
  let actualTotal = 0;
  for (const [name, bytes] of Object.entries(files)) {
    actualTotal += bytes.byteLength;
    if (bytes.byteLength > XLSX_LIMITS.maxPartBytes || actualTotal > XLSX_LIMITS.maxTotalBytes) {
      throw new XlsxError('part_too_large', 'Workbook parts exceed the size limit');
    }
    out.set(name, bytes);
  }
  return out;
}

const ARRAY_TAGS = new Set(['row', 'c', 'si', 'r', 'sheet', 'Relationship']);
const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  parseTagValue: false,
  parseAttributeValue: false,
  trimValues: false,
  processEntities: true,
  isArray: (name) => ARRAY_TAGS.has(name),
});
const decoder = new TextDecoder('utf-8', { fatal: true });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Xml = any;

function parseXml(bytes: Uint8Array): Xml {
  let text: string;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new XlsxError('invalid_xml', 'A workbook part is not valid UTF-8');
  }
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) {
    throw new XlsxError('xml_doctype', 'A workbook part declares a DOCTYPE');
  }
  try {
    return parser.parse(text);
  } catch {
    throw new XlsxError('invalid_xml', 'A workbook part is not well-formed XML');
  }
}

function textOf(node: Xml): string {
  if (node === undefined || node === null) return '';
  if (typeof node === 'string') return node;
  if (typeof node === 'object' && '#text' in node) return String(node['#text']);
  return '';
}

/** Text of a shared string or inline string: plain `<t>` or rich-text runs `<r><t>`. */
function richText(si: Xml): string {
  if (!si || typeof si !== 'object') return '';
  if (si.t !== undefined) return textOf(si.t);
  if (Array.isArray(si.r)) return si.r.map((run: Xml) => textOf(run.t)).join('');
  return '';
}

function resolvePartPath(target: string): string {
  const t = target.startsWith('/') ? target.slice(1) : `xl/${target}`;
  // Normalise "xl/worksheets/../worksheets/sheet1.xml" style targets.
  const parts: string[] = [];
  for (const seg of t.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg !== '.' && seg !== '') parts.push(seg);
  }
  return parts.join('/');
}

export function readWorkbook(data: Uint8Array): Workbook {
  const parts = unzipBounded(
    data,
    (name) =>
      name === 'xl/workbook.xml' ||
      name === 'xl/_rels/workbook.xml.rels' ||
      name === 'xl/sharedStrings.xml' ||
      /^xl\/worksheets\/[^/]+\.xml$/.test(name),
  );
  const wbBytes = parts.get('xl/workbook.xml');
  const relBytes = parts.get('xl/_rels/workbook.xml.rels');
  if (!wbBytes || !relBytes) throw new XlsxError('not_a_workbook', 'Not an .xlsx workbook');

  const wb = parseXml(wbBytes)?.workbook;
  const rels = parseXml(relBytes)?.Relationships?.Relationship ?? [];
  if (!wb?.sheets?.sheet) throw new XlsxError('not_a_workbook', 'Workbook lists no sheets');
  const date1904 = ['1', 'true'].includes(String(wb.workbookPr?.['@_date1904'] ?? ''));

  const relTargets = new Map<string, string>();
  for (const r of rels) relTargets.set(String(r['@_Id']), String(r['@_Target']));

  const shared: string[] = [];
  const ssBytes = parts.get('xl/sharedStrings.xml');
  if (ssBytes) {
    for (const si of parseXml(ssBytes)?.sst?.si ?? []) shared.push(richText(si));
  }

  const sheets = new Map<string, Sheet>();
  const sheetOrder: string[] = [];
  let totalCells = 0;
  for (const s of wb.sheets.sheet) {
    const name = String(s['@_name']);
    const target = relTargets.get(String(s['@_r:id']));
    if (!target) continue;
    const bytes = parts.get(resolvePartPath(target));
    if (!bytes) continue;
    const rows = parseXml(bytes)?.worksheet?.sheetData?.row ?? [];
    const sheet: Sheet = { name, cells: new Map(), rows: new Map(), maxRow: 0, maxCol: 0 };
    let implicitRow = 0;
    for (const row of rows) {
      const r = row['@_r'] ? Number(row['@_r']) : implicitRow + 1;
      if (!Number.isInteger(r)) throw new XlsxError('invalid_xml', 'A row number is not an integer');
      implicitRow = r;
      let implicitCol = 0;
      for (const c of row.c ?? []) {
        const ref = c['@_r'] ? String(c['@_r']) : null;
        const m = ref ? /^([A-Z]+)(\d+)$/.exec(ref) : null;
        const col = m ? columnIndex(m[1]!) : implicitCol + 1;
        implicitCol = col;
        if (r < 1 || r > XLSX_LIMITS.maxRow || col < 1 || col > XLSX_LIMITS.maxCol) {
          throw new XlsxError('cell_out_of_range', 'A cell lies outside the sheet limits');
        }
        const type = c['@_t'] ? String(c['@_t']) : 'n';
        const raw = c.v === undefined ? undefined : textOf(c.v);
        let value: CellValue | undefined;
        if (type === 's') {
          const idx = Number(raw);
          if (raw !== undefined && Number.isInteger(idx) && idx >= 0 && idx < shared.length) {
            value = { kind: 'string', value: shared[idx]! };
          }
        } else if (type === 'inlineStr') {
          value = { kind: 'string', value: richText(c.is) };
        } else if (type === 'str') {
          if (raw !== undefined) value = { kind: 'string', value: raw };
        } else if (type === 'b') {
          if (raw !== undefined) value = { kind: 'boolean', value: raw === '1' };
        } else if (type === 'e') {
          if (raw !== undefined) value = { kind: 'error', value: raw };
        } else if (raw !== undefined && raw.trim() !== '') {
          const n = Number(raw);
          if (Number.isFinite(n)) value = { kind: 'number', value: n };
        }
        if (!value) continue;
        if (value.kind === 'string' && value.value === '') continue;
        if (++totalCells > XLSX_LIMITS.maxCells) {
          throw new XlsxError('too_many_cells', `More than ${XLSX_LIMITS.maxCells} cells`);
        }
        sheet.cells.set(cellKey(r, col), value);
        let rowMap = sheet.rows.get(r);
        if (!rowMap) sheet.rows.set(r, (rowMap = new Map()));
        rowMap.set(col, value);
        if (r > sheet.maxRow) sheet.maxRow = r;
        if (col > sheet.maxCol) sheet.maxCol = col;
      }
    }
    sheets.set(name, sheet);
    sheetOrder.push(name);
  }
  return { sheets, sheetOrder, date1904 };
}
