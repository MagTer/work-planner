import { useEffect, useMemo, useState } from 'react';
import {
  expandParsedRule,
  parseRecurrenceRule,
  planningItemSchema,
  planningStreamSchema,
  processAreaSchema,
  type PlanningItem,
  type PlanningStream,
  type ProcessArea,
} from '../../shared/index.js';
import type { Writer } from '../api.js';
import { formatDate, t, type MessageKey } from '../i18n/index.js';
import { PanelFrame } from '../panels/DeployPanel.js';

const STREAM_KEY: Record<PlanningStream, MessageKey> = {
  hr: 'stream.hr',
  release: 'stream.release',
  impacting_event: 'stream.impacting_event',
  freeze_window: 'stream.freeze_window',
  demo: 'stream.demo',
  ceremony: 'stream.ceremony',
};

const AREA_KEY: Record<ProcessArea, MessageKey> = {
  HR: 'area.HR',
  WEB: 'area.WEB',
  EXTERNAL: 'area.EXTERNAL',
  HOLIDAY: 'area.HOLIDAY',
};

const RECURRENCE_PRESETS: ReadonlyArray<{ rule: string; labelKey: MessageKey }> = [
  { rule: 'ANNUAL:Q1', labelKey: 'periodPanel.preset.annualQ1' },
  { rule: 'ANNUAL:Q2', labelKey: 'periodPanel.preset.annualQ2' },
  { rule: 'ANNUAL:Q3', labelKey: 'periodPanel.preset.annualQ3' },
  { rule: 'ANNUAL:Q4', labelKey: 'periodPanel.preset.annualQ4' },
  { rule: 'FIRST_WEEKDAY:03', labelKey: 'periodPanel.preset.firstWeekdayMar' },
  { rule: 'FIRST_WEEKDAY:10', labelKey: 'periodPanel.preset.firstWeekdayOct' },
  { rule: 'MONTHLY:LAST_WED', labelKey: 'periodPanel.preset.monthlyLastWed' },
  { rule: 'MONTHLY:FIRST_THU', labelKey: 'periodPanel.preset.monthlyFirstThu' },
  { rule: 'BIWEEKLY:FRI', labelKey: 'periodPanel.preset.biweeklyFri' },
];

const inputClass =
  'mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-2xs focus:border-slate-400 focus:outline-none';

export function PeriodPanel(props: {
  /** Null when creating a brand new period/ceremony. */
  item: PlanningItem | null;
  /** True when explicitly creating a new item (vs an edit whose item was removed). */
  isNew: boolean;
  defaultYear: number;
  roles: readonly string[];
  writer: Writer;
  onSaved: (item: PlanningItem) => void;
  onDrillDown: (item: Pick<PlanningItem, 'startDate' | 'endDate'>) => void;
  onClose: () => void;
}) {
  const { item, isNew, defaultYear, writer } = props;
  const defaultDate = `${String(defaultYear).padStart(4, '0')}-01-15`;

  const [title, setTitle] = useState(item?.title ?? '');
  const [stream, setStream] = useState<PlanningStream>(item?.stream ?? 'hr');
  const [processArea, setProcessArea] = useState<ProcessArea | ''>(item ? (item.processArea ?? '') : 'HR');
  const [startDate, setStartDate] = useState(item?.startDate ?? defaultDate);
  const [endDate, setEndDate] = useState(item?.endDate ?? defaultDate);
  const [reminderDate, setReminderDate] = useState(item?.reminderDate ?? '');
  const [deadlineDate, setDeadlineDate] = useState(item?.deadlineDate ?? '');
  const [isTentative, setIsTentative] = useState(item?.isTentative ?? false);
  const [ownerRole, setOwnerRole] = useState(item?.ownerRole ?? '');
  const [recurrenceRule, setRecurrenceRule] = useState(item?.recurrenceRule ?? '');
  const [notes, setNotes] = useState(item?.notes ?? '');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    setTitle(item?.title ?? '');
    setStream(item?.stream ?? 'hr');
    setProcessArea(item?.processArea ?? (isNew ? 'HR' : ''));
    setStartDate(item?.startDate ?? defaultDate);
    setEndDate(item?.endDate ?? defaultDate);
    setReminderDate(item?.reminderDate ?? '');
    setDeadlineDate(item?.deadlineDate ?? '');
    setIsTentative(item?.isTentative ?? false);
    setOwnerRole(item?.ownerRole ?? '');
    setRecurrenceRule(item?.recurrenceRule ?? '');
    setNotes(item?.notes ?? '');
    setConfirmDelete(false);
    setValidationError(null);
    // Intentionally keyed on item identity & create mode so navigating years in the
    // background never wipes unsaved edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.id, isNew]);

  const previewYear = defaultYear + 1;
  const recurrencePreview = useMemo(() => {
    const trimmed = recurrenceRule.trim();
    if (!trimmed) return null;
    const parsed = parseRecurrenceRule(trimmed);
    if (!parsed.ok) return { valid: false as const };
    const occs = expandParsedRule(parsed.rule, previewYear);
    if (occs.length === 0) return { valid: false as const };
    const first = occs[0]!;
    const firstText =
      first.startDate === first.endDate
        ? formatDate(first.startDate)
        : t('nav.range', { from: formatDate(first.startDate), to: formatDate(first.endDate) });
    return { valid: true as const, count: occs.length, firstText };
  }, [recurrenceRule, previewYear]);

  if (!isNew && !item) {
    return (
      <PanelFrame title={t('periodPanel.titleEdit')} onClose={props.onClose}>
        <p className="text-sm text-slate-600">{t('periodPanel.notFound')}</p>
      </PanelFrame>
    );
  }

  const presetValue =
    recurrenceRule.trim() === ''
      ? ''
      : RECURRENCE_PRESETS.some((p) => p.rule === recurrenceRule.trim().toUpperCase())
        ? recurrenceRule.trim().toUpperCase()
        : '__custom__';

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) {
      setValidationError(t('periodPanel.titleRequired'));
      return;
    }
    if (endDate < startDate) {
      setValidationError(t('periodPanel.dateRangeError'));
      return;
    }
    setValidationError(null);

    const payload = {
      title: title.trim(),
      stream,
      processArea: processArea === '' ? null : processArea,
      startDate,
      endDate,
      reminderDate: reminderDate || null,
      deadlineDate: deadlineDate || null,
      isTentative,
      ownerRole: ownerRole.trim() === '' ? null : ownerRole.trim(),
      recurrenceRule: recurrenceRule.trim() === '' ? null : recurrenceRule.trim(),
      notes: notes.trim() === '' ? null : notes.trim(),
    };

    try {
      const data = await writer.write(
        isNew
          ? { method: 'POST', url: '/api/planning-items', body: payload }
          : { method: 'PATCH', url: `/api/planning-items/${item!.id}`, body: payload },
      );
      const parsed = planningItemSchema.safeParse(data);
      if (parsed.success) props.onSaved(parsed.data);
    } catch {
      // writer.error surfaces the error banner at the top of the app.
    }
  };

  const handleDelete = async () => {
    if (!item) return;
    try {
      await writer.write({ method: 'DELETE', url: `/api/planning-items/${item.id}` });
      props.onClose();
    } catch {
      // writer.error surfaces the error banner.
    }
  };

  return (
    <PanelFrame
      title={isNew ? t('periodPanel.titleNew') : t('periodPanel.titleEdit')}
      onClose={props.onClose}
    >
      {!isNew && item && (
        <button
          type="button"
          className="w-full rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs font-semibold text-sky-900 transition-colors hover:bg-sky-100"
          onClick={() => props.onDrillDown(item)}
        >
          {t('periodPanel.openTimeline')}
        </button>
      )}

      <form className="space-y-3" onSubmit={(e) => void handleSubmit(e)}>
        {validationError && (
          <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
            {validationError}
          </p>
        )}

        <label className="block text-xs font-medium text-slate-600">
          {t('periodPanel.title')}
          <input
            type="text"
            required
            maxLength={160}
            className={inputClass}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.stream')}
            <select
              className={inputClass}
              value={stream}
              onChange={(e) => setStream(e.target.value as PlanningStream)}
            >
              {planningStreamSchema.options.map((s) => (
                <option key={s} value={s}>
                  {t(STREAM_KEY[s])}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.processArea')}
            <select
              className={inputClass}
              value={processArea}
              onChange={(e) => setProcessArea(e.target.value as ProcessArea | '')}
            >
              <option value="">{t('area.none')}</option>
              {processAreaSchema.options.map((a) => (
                <option key={a} value={a}>
                  {t(AREA_KEY[a])}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.startDate')}
            <input
              type="date"
              required
              className={`${inputClass} tabular-nums`}
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                if (e.target.value > endDate) setEndDate(e.target.value);
              }}
            />
          </label>
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.endDate')}
            <input
              type="date"
              required
              min={startDate}
              className={`${inputClass} tabular-nums`}
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.reminderDate')}
            <input
              type="date"
              className={`${inputClass} tabular-nums`}
              value={reminderDate}
              onChange={(e) => setReminderDate(e.target.value)}
            />
          </label>
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.deadlineDate')}
            <input
              type="date"
              className={`${inputClass} tabular-nums`}
              value={deadlineDate}
              onChange={(e) => setDeadlineDate(e.target.value)}
            />
          </label>
        </div>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            className="accent-slate-900"
            checked={isTentative}
            onChange={(e) => setIsTentative(e.target.checked)}
          />
          {t('periodPanel.isTentative')}
        </label>

        <label className="block text-xs font-medium text-slate-600">
          {t('periodPanel.ownerRole')}
          <input
            type="text"
            list="wp-owner-roles"
            maxLength={80}
            placeholder={t('periodPanel.ownerRolePlaceholder')}
            className={inputClass}
            value={ownerRole}
            onChange={(e) => setOwnerRole(e.target.value)}
          />
          <datalist id="wp-owner-roles">
            {props.roles.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
        </label>

        <div className="space-y-2 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3">
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.recurrencePreset')}
            <select
              className={inputClass}
              value={presetValue}
              onChange={(e) => {
                const v = e.target.value;
                if (v === '__custom__') return;
                setRecurrenceRule(v);
              }}
            >
              <option value="">{t('periodPanel.recurrenceNone')}</option>
              {RECURRENCE_PRESETS.map((p) => (
                <option key={p.rule} value={p.rule}>
                  {t(p.labelKey)}
                </option>
              ))}
              {presetValue === '__custom__' && (
                <option value="__custom__">{t('periodPanel.recurrenceCustom')}</option>
              )}
            </select>
          </label>
          <label className="block text-xs font-medium text-slate-600">
            {t('periodPanel.recurrenceRule')}
            <input
              type="text"
              maxLength={160}
              className={`${inputClass} font-mono`}
              value={recurrenceRule}
              onChange={(e) => setRecurrenceRule(e.target.value)}
            />
          </label>
          <p className="text-[11px] leading-snug text-slate-500">{t('periodPanel.recurrenceHint')}</p>
          {recurrencePreview && (
            <p
              className={`text-[11px] ${
                recurrencePreview.valid ? 'text-emerald-800' : 'text-amber-800'
              }`}
            >
              {!recurrencePreview.valid
                ? t('periodPanel.recurrenceInvalid')
                : recurrencePreview.count === 1
                  ? t('periodPanel.recurrencePreview', {
                      year: String(previewYear),
                      first: recurrencePreview.firstText,
                    })
                  : t('periodPanel.recurrencePreviewCount', {
                      year: String(previewYear),
                      count: recurrencePreview.count,
                      first: recurrencePreview.firstText,
                    })}
            </p>
          )}
        </div>

        <label className="block text-xs font-medium text-slate-600">
          {t('periodPanel.notes')}
          <textarea
            rows={3}
            maxLength={1000}
            className={inputClass}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </label>

        <div className="flex items-center justify-between gap-2 pt-1">
          <button
            type="submit"
            disabled={writer.busy}
            className="rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-slate-800 disabled:opacity-50"
          >
            {isNew ? t('periodPanel.create') : t('periodPanel.save')}
          </button>

          {!isNew && item && (
            <div className="flex items-center gap-1.5">
              {confirmDelete ? (
                <>
                  <button
                    type="button"
                    disabled={writer.busy}
                    className="rounded-lg bg-red-600 px-2.5 py-1.5 text-xs font-medium text-white shadow-2xs hover:bg-red-700 disabled:opacity-50"
                    onClick={() => void handleDelete()}
                  >
                    {t('periodPanel.deleteConfirm')}
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-700 hover:bg-slate-50"
                    onClick={() => setConfirmDelete(false)}
                  >
                    {t('periodPanel.deleteCancel')}
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  disabled={writer.busy}
                  className="rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                  onClick={() => setConfirmDelete(true)}
                >
                  {t('periodPanel.delete')}
                </button>
              )}
            </div>
          )}
        </div>
      </form>
    </PanelFrame>
  );
}
