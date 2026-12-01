import { useEffect, useState, type ChangeEvent } from 'react';
import {
  XLSX_CONTENT_TYPE,
  type AbsenceStatus,
  type ImportReport,
  type SessionInfo,
} from '../../shared/index.js';
import {
  buildImportUrl,
  describeError,
  previewXlsxImport,
  type ImportCommitResponse,
  type ImportPreviewResponse,
  type Writer,
} from '../api.js';
import { describeImportWarning } from '../i18n/importWarnings.js';
import { formatNumber, t, type MessageKey } from '../i18n/index.js';
import { PanelFrame } from './DeployPanel.js';

// Matches server XLSX_LIMITS.maxUploadBytes and Fastify bodyLimit (R8).
const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const ABSENCE_KEY: Record<AbsenceStatus, MessageKey> = {
  confirmed: 'absence.confirmed',
  preliminary: 'absence.preliminary',
  half_day: 'absence.half_day',
  parental_leave: 'absence.parental_leave',
  other_leave: 'absence.other_leave',
};

function formatFileSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return t('importPanel.fileSizeMb', { mb: formatNumber(bytes / (1024 * 1024)) });
  }
  return t('importPanel.fileSizeKb', { kb: formatNumber(Math.max(1, Math.round(bytes / 1024))) });
}

function sumPlanningItems(byStream: Record<string, number>): number {
  return Object.values(byStream).reduce((acc, n) => acc + n, 0);
}

export function ImportPanel(props: {
  session: SessionInfo;
  writer: Writer;
  onImported?: (report: ImportReport) => void;
  onClose: () => void;
}) {
  const { session, writer } = props;
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [anonymize, setAnonymize] = useState(true);
  const [targetYearInput, setTargetYearInput] = useState('');
  interface PreviewSnapshot {
    response: ImportPreviewResponse;
    bytes: ArrayBuffer;
    anonymize: boolean;
    targetYear?: number;
  }
  const [preview, setPreview] = useState<PreviewSnapshot | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [commitReport, setCommitReport] = useState<ImportReport | null>(null);

  // D2: non-admin visitors are always forced to anonymize; if admin expires or is locked, snap back on.
  useEffect(() => {
    if (!session.isAdmin) {
      setAnonymize(true);
    }
  }, [session.isAdmin]);

  const effectiveAnonymize = session.isAdmin ? anonymize : true;

  // Clear preview whenever any input changes so commit always matches what was previewed.
  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
  }, [file, effectiveAnonymize, targetYearInput]);

  const parseTargetYear = (): { value?: number; error?: string } => {
    const trimmed = targetYearInput.trim();
    if (!trimmed) return {};
    if (!/^\d{4}$/.test(trimmed)) return { error: t('importPanel.targetYearInvalid') };
    const n = Number(trimmed);
    if (n < 2000 || n > 2100) return { error: t('importPanel.targetYearInvalid') };
    return { value: n };
  };

  const handleFileChange = (e: ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0] ?? null;
    setCommitReport(null);
    setPreview(null);
    setPreviewError(null);
    if (!picked) {
      setFile(null);
      setFileError(null);
      return;
    }
    if (picked.size > MAX_UPLOAD_BYTES) {
      setFile(null);
      setFileError(t('importPanel.fileTooLarge', { size: formatFileSize(picked.size) }));
      return;
    }
    setFile(picked);
    setFileError(null);
  };

  const handlePreview = async () => {
    if (!file) return;
    const yearCheck = parseTargetYear();
    if (yearCheck.error) {
      setPreviewError(yearCheck.error);
      return;
    }
    setPreviewing(true);
    setPreviewError(null);
    setCommitReport(null);
    try {
      const bytes = await file.arrayBuffer();
      const res = await previewXlsxImport(bytes, {
        anonymize: effectiveAnonymize,
        targetYear: yearCheck.value,
      });
      setPreview({ response: res, bytes, anonymize: effectiveAnonymize, targetYear: yearCheck.value });
    } catch (err) {
      setPreviewError(describeError(err));
    } finally {
      setPreviewing(false);
    }
  };

  const handleCommit = async () => {
    if (!preview) return;
    try {
      const res = (await writer.writeBinary({
        url: buildImportUrl({
          mode: 'commit',
          anonymize: preview.anonymize,
          targetYear: preview.targetYear,
        }),
        contentType: XLSX_CONTENT_TYPE,
        body: preview.bytes,
        replacesIds: true,
      })) as ImportCommitResponse | undefined;
      setPreview(null);
      if (res?.report) {
        setCommitReport(res.report);
        props.onImported?.(res.report);
      }
    } catch {
      // writer.error surfaces the alert banner.
    }
  };

  const targetsCanonical = session.isAdmin && session.mode === 'canonical';
  const incomingPlanningTotal = preview ? sumPlanningItems(preview.response.report.counts.planningItems) : 0;

  return (
    <PanelFrame title={t('importPanel.title')} onClose={props.onClose}>
      <p className="text-xs leading-relaxed text-slate-600">{t('importPanel.intro')}</p>

      <div className="space-y-3">
        <label className="block text-xs font-medium text-slate-700">
          {t('importPanel.fileLabel')}
          <input
            type="file"
            accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
            onChange={handleFileChange}
            className="mt-1 block w-full cursor-pointer rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-800 shadow-2xs file:mr-2.5 file:rounded-md file:border-0 file:bg-slate-100 file:px-2.5 file:py-1 file:text-xs file:font-medium file:text-slate-800 hover:file:bg-slate-200"
          />
        </label>

        {file && (
          <p className="text-xs text-slate-600 tabular-nums">
            {t('importPanel.fileSelected', { name: file.name, size: formatFileSize(file.size) })}
          </p>
        )}

        {fileError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {fileError}
          </p>
        )}

        <div className="rounded-xl border border-slate-200/90 bg-slate-50/70 p-3 text-xs">
          <label className="flex items-start gap-2 font-medium text-slate-800">
            <input
              type="checkbox"
              checked={effectiveAnonymize}
              disabled={!session.isAdmin}
              onChange={(e) => setAnonymize(e.target.checked)}
              className="mt-0.5 accent-slate-900"
            />
            <span>{t('importPanel.anonymizeLabel')}</span>
          </label>
          <p className="mt-1 pl-5 text-[11px] leading-relaxed text-slate-600">
            {session.isAdmin
              ? t('importPanel.anonymizeAdminHint')
              : t('importPanel.anonymizeForced')}
          </p>
        </div>

        <label className="block text-xs font-medium text-slate-700">
          {t('importPanel.targetYear')}
          <input
            type="number"
            min={2000}
            max={2100}
            placeholder={t('importPanel.targetYearPlaceholder')}
            value={targetYearInput}
            onChange={(e) => setTargetYearInput(e.target.value)}
            className="mt-1 block w-32 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-2xs tabular-nums focus:border-slate-400 focus:outline-none"
          />
        </label>

        <button
          type="button"
          disabled={!file || previewing || writer.busy}
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void handlePreview()}
        >
          {previewing ? t('importPanel.previewing') : t('importPanel.previewButton')}
        </button>
      </div>

      {previewError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {previewError}
        </p>
      )}

      {commitReport && (
        <div
          role="status"
          data-testid="import-success"
          className="space-y-1 rounded-xl border border-emerald-200 bg-emerald-50/80 p-3 text-xs text-emerald-950"
        >
          <p className="font-medium">
            {t('importPanel.commitDone', {
              people: commitReport.counts.people,
              teams: commitReport.counts.teams,
              absences: commitReport.counts.absences,
              deploySlots: commitReport.counts.deploySlots,
              planningItems: sumPlanningItems(commitReport.counts.planningItems),
            })}
          </p>
          <p className="text-[11px] text-emerald-800">
            {commitReport.anonymized
              ? t('importPanel.badgeAnonymized', { count: commitReport.namesReplaced })
              : t('importPanel.badgeOriginalNames')}
          </p>
        </div>
      )}

      {preview && (
        <div
          data-testid="import-preview"
          className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5">
            <h3 className="font-semibold text-slate-900">{t('importPanel.previewHeading')}</h3>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
                preview.response.report.anonymized
                  ? 'bg-emerald-100 text-emerald-900'
                  : 'bg-amber-100 text-amber-900'
              }`}
            >
              {preview.response.report.anonymized
                ? t('importPanel.badgeAnonymized', { count: preview.response.report.namesReplaced })
                : t('importPanel.badgeOriginalNames')}
            </span>
          </div>

          {preview.response.report.targetYear !== null && (
            <p className="text-[11px] text-slate-600 tabular-nums">
              {t('importPanel.targetYearDetected', { year: String(preview.response.report.targetYear) })}
            </p>
          )}

          <div>
            <p className="mb-1 text-[11px] font-medium text-slate-600">{t('importPanel.sheetsHeading')}</p>
            <div className="flex flex-wrap gap-1">
              {preview.response.report.sheets.map((s) => (
                <span
                  key={s.name}
                  className={`rounded-md px-2 py-0.5 text-[11px] ${
                    s.status === 'read'
                      ? 'bg-white text-slate-800 ring-1 ring-slate-200'
                      : 'bg-amber-100 text-amber-900'
                  }`}
                >
                  {s.status === 'read'
                    ? t('importPanel.sheetRead', { name: s.name })
                    : t('importPanel.sheetMissing', { name: s.name })}
                </span>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-1 text-[11px] font-medium text-slate-600">{t('importPanel.countsHeading')}</p>
            <table className="w-full border-collapse overflow-hidden rounded-lg bg-white text-[11px] tabular-nums ring-1 ring-slate-200/80">
              <thead>
                <tr className="border-b border-slate-100 text-left text-slate-500">
                  <th className="px-2.5 py-1.5 font-medium">{t('importPanel.colEntity')}</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">{t('importPanel.colIncoming')}</th>
                  <th className="px-2.5 py-1.5 text-right font-medium">{t('importPanel.colReplaced')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-800">
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.people')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">
                    {formatNumber(preview.response.report.counts.people)}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.people)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.teams')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">
                    {t('importPanel.row.teamsIncoming', {
                      total: preview.response.report.counts.teams,
                      rotation: preview.response.report.counts.rotationTeams,
                    })}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.teams)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.holidays')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">
                    {formatNumber(preview.response.report.counts.holidayEntries)}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.holidayEntries)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.absences')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">
                    {formatNumber(preview.response.report.counts.absences)}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.absences)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.deploySlots')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">
                    {formatNumber(preview.response.report.counts.deploySlots)}
                  </td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.deploySlots)}
                  </td>
                </tr>
                <tr>
                  <td className="px-2.5 py-1.5">{t('importPanel.row.planningItems')}</td>
                  <td className="px-2.5 py-1.5 text-right font-medium">{formatNumber(incomingPlanningTotal)}</td>
                  <td className="px-2.5 py-1.5 text-right text-slate-500">
                    {formatNumber(preview.response.replaces.planningItems)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {Object.keys(preview.response.report.vacationCells).length > 0 && (
            <div>
              <p className="mb-1 text-[11px] font-medium text-slate-600">{t('importPanel.vacationCells')}</p>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(preview.response.report.vacationCells).map(([status, count]) => {
                  const key = ABSENCE_KEY[status as AbsenceStatus];
                  const label = key ? t(key) : status;
                  return (
                    <span
                      key={status}
                      className="rounded-md bg-white px-2 py-0.5 text-[11px] text-slate-700 tabular-nums ring-1 ring-slate-200"
                    >
                      {t('importPanel.vacationCellItem', { label, count })}
                    </span>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <p className="mb-1 text-[11px] font-medium text-slate-600">
              {t('importPanel.warningsHeading', { count: preview.response.report.warnings.length })}
            </p>
            {preview.response.report.warnings.length === 0 ? (
              <p className="text-[11px] text-slate-500">{t('importPanel.warningsNone')}</p>
            ) : (
              <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-[11px] text-amber-950">
                {preview.response.report.warnings.map((w, i) => (
                  <li key={`${w.code}-${w.sheet ?? ''}-${w.row ?? i}`}>{describeImportWarning(w)}</li>
                ))}
              </ul>
            )}
          </div>

          <button
            type="button"
            disabled={writer.busy}
            className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-slate-800 disabled:opacity-50"
            onClick={() => void handleCommit()}
          >
            {writer.busy
              ? t('importPanel.committing')
              : targetsCanonical
                ? t('importPanel.commitCanonical')
                : t('importPanel.commitSandbox')}
          </button>
        </div>
      )}

      <div className="space-y-2 border-t border-slate-100 pt-4 text-xs">
        <h3 className="font-semibold text-slate-900">{t('importPanel.exportHeading')}</h3>
        <p className="leading-relaxed text-slate-600">{t('importPanel.exportHint')}</p>
        <div className="flex flex-wrap gap-2">
          <a
            href="/api/export.xlsx"
            download="work-planner.xlsx"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50"
          >
            {t('importPanel.exportXlsx')}
          </a>
          <a
            href="/api/export.json"
            download="work-planner.json"
            className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50"
          >
            {t('importPanel.exportJson')}
          </a>
        </div>
      </div>
    </PanelFrame>
  );
}
