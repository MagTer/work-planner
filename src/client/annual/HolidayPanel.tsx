import { useEffect, useMemo, useState } from 'react';
import {
  holidayKindSchema,
  type HolidayCalendar,
  type HolidayEntry,
  type HolidayKind,
} from '../../shared/index.js';
import type { Writer } from '../api.js';
import { formatDate, t, type MessageKey } from '../i18n/index.js';
import { PanelFrame } from '../panels/DeployPanel.js';
import { yearEnd, yearStart } from './wheelGeometry.js';

const KIND_KEY: Record<HolidayKind, MessageKey> = {
  public_holiday: 'holidayKind.public_holiday',
  company_bridge: 'holidayKind.company_bridge',
  school_break: 'holidayKind.school_break',
};

const KIND_BADGE: Record<HolidayKind, string> = {
  public_holiday: 'bg-red-100 text-red-800',
  company_bridge: 'bg-orange-100 text-orange-800',
  school_break: 'bg-sky-100 text-sky-800',
};

const inputClass =
  'mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900';

export function HolidayPanel(props: {
  calendars: readonly HolidayCalendar[];
  year: number;
  defaultCalendarCode: string;
  writer: Writer;
  onClose: () => void;
}) {
  // Keyed by calendar code (not id), so the selection survives a visitor sandbox fork.
  const [activeCode, setActiveCode] = useState(
    props.calendars.some((c) => c.code === props.defaultCalendarCode)
      ? props.defaultCalendarCode
      : (props.calendars[0]?.code ?? ''),
  );
  const [yearOnly, setYearOnly] = useState(true);
  const [showNewCal, setShowNewCal] = useState(false);
  const [newCalCode, setNewCalCode] = useState('');
  const [newCalName, setNewCalName] = useState('');
  const [calError, setCalError] = useState<string | null>(null);

  // Tracked by id plus original values so an in-progress edit survives a visitor sandbox fork
  // triggered by another write (e.g. deleting a different entry or adding a calendar).
  const [editingTarget, setEditingTarget] = useState<{
    id: string;
    name: string;
    kind: HolidayKind;
    startDate: string;
    endDate: string;
  } | null>(null);
  const [entryName, setEntryName] = useState('');
  const [entryKind, setEntryKind] = useState<HolidayKind>('public_holiday');
  const [entryStart, setEntryStart] = useState(`${props.year}-01-01`);
  const [entryEnd, setEntryEnd] = useState(`${props.year}-01-01`);
  const [entryError, setEntryError] = useState<string | null>(null);

  const activeCalendar =
    props.calendars.find((c) => c.code === activeCode) ?? props.calendars[0] ?? null;

  const yStart = yearStart(props.year);
  const yEnd = yearEnd(props.year);

  const visibleEntries = useMemo(() => {
    if (!activeCalendar) return [];
    const list = yearOnly
      ? activeCalendar.entries.filter((e) => e.startDate <= yEnd && e.endDate >= yStart)
      : activeCalendar.entries;
    return [...list].sort((a, b) => a.startDate.localeCompare(b.startDate) || a.name.localeCompare(b.name));
  }, [activeCalendar, yearOnly, yStart, yEnd]);

  const editingEntry = useMemo(() => {
    if (!editingTarget || !activeCalendar) return null;
    return (
      activeCalendar.entries.find((e) => e.id === editingTarget.id) ??
      activeCalendar.entries.find(
        (e) =>
          e.name === editingTarget.name &&
          e.kind === editingTarget.kind &&
          e.startDate === editingTarget.startDate &&
          e.endDate === editingTarget.endDate,
      ) ??
      null
    );
  }, [editingTarget, activeCalendar]);

  const resetEntryForm = () => {
    setEditingTarget(null);
    setEntryName('');
    setEntryKind('public_holiday');
    setEntryStart(`${props.year}-01-01`);
    setEntryEnd(`${props.year}-01-01`);
    setEntryError(null);
  };

  useEffect(() => {
    if (editingTarget && !editingEntry) {
      resetEntryForm();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingTarget, editingEntry]);

  const startEdit = (entry: HolidayEntry) => {
    setEditingTarget({
      id: entry.id,
      name: entry.name,
      kind: entry.kind,
      startDate: entry.startDate,
      endDate: entry.endDate,
    });
    setEntryName(entry.name);
    setEntryKind(entry.kind);
    setEntryStart(entry.startDate);
    setEntryEnd(entry.endDate);
    setEntryError(null);
  };

  const handleCreateCalendar = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = newCalCode.trim().toUpperCase();
    const name = newCalName.trim();
    if (code.length < 2) {
      setCalError(t('holidayPanel.codeRequired'));
      return;
    }
    if (!name) {
      setCalError(t('holidayPanel.nameRequired'));
      return;
    }
    setCalError(null);
    try {
      await props.writer.write({
        method: 'POST',
        url: '/api/calendars',
        body: { code, name },
      });
      setActiveCode(code);
      setNewCalCode('');
      setNewCalName('');
      setShowNewCal(false);
    } catch {
      // writer.error surfaces the banner.
    }
  };

  const handleSaveEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeCalendar) return;
    if (!entryName.trim()) {
      setEntryError(t('holidayPanel.nameRequired'));
      return;
    }
    if (entryEnd < entryStart) {
      setEntryError(t('holidayPanel.dateRangeError'));
      return;
    }
    setEntryError(null);
    const body = {
      name: entryName.trim(),
      kind: entryKind,
      startDate: entryStart,
      endDate: entryEnd,
    };
    try {
      if (editingEntry) {
        await props.writer.write({
          method: 'PATCH',
          url: `/api/holiday-entries/${editingEntry.id}`,
          body,
        });
      } else {
        await props.writer.write({
          method: 'POST',
          url: `/api/calendars/${activeCalendar.id}/entries`,
          body,
        });
      }
      resetEntryForm();
    } catch {
      // writer.error surfaces the banner.
    }
  };

  const handleDeleteEntry = async (entryId: string) => {
    try {
      await props.writer.write({ method: 'DELETE', url: `/api/holiday-entries/${entryId}` });
      if (editingEntry?.id === entryId) resetEntryForm();
    } catch {
      // writer.error surfaces the banner.
    }
  };

  return (
    <PanelFrame title={t('holidayPanel.title')} onClose={props.onClose}>
      <section>
        <div className="flex items-center justify-between">
          <h3 className="text-xs font-semibold text-slate-700 uppercase">{t('holidayPanel.calendars')}</h3>
          <button
            type="button"
            className="text-xs text-sky-700 underline hover:text-sky-900"
            onClick={() => setShowNewCal((v) => !v)}
          >
            {t('holidayPanel.addCalendar')}
          </button>
        </div>

        <div className="mt-2 flex flex-wrap gap-1.5">
          {props.calendars.map((c) => (
            <button
              key={c.code}
              type="button"
              aria-pressed={activeCalendar?.code === c.code}
              className={`rounded border px-2 py-0.5 text-xs font-medium ${
                activeCalendar?.code === c.code
                  ? 'border-slate-800 bg-slate-800 text-white'
                  : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              }`}
              onClick={() => {
                setActiveCode(c.code);
                resetEntryForm();
              }}
            >
              {c.code}
            </button>
          ))}
        </div>

        {showNewCal && (
          <form
            className="mt-2 space-y-2 rounded border border-slate-200 bg-slate-50 p-2"
            onSubmit={(e) => void handleCreateCalendar(e)}
          >
            {calError && (
              <p role="alert" className="text-xs text-red-700">
                {calError}
              </p>
            )}
            <div className="grid grid-cols-3 gap-2">
              <label className="text-xs text-slate-600">
                {t('holidayPanel.code')}
                <input
                  type="text"
                  maxLength={16}
                  className={inputClass}
                  value={newCalCode}
                  onChange={(e) => setNewCalCode(e.target.value)}
                />
              </label>
              <label className="col-span-2 text-xs text-slate-600">
                {t('holidayPanel.calendarName')}
                <input
                  type="text"
                  maxLength={100}
                  className={inputClass}
                  value={newCalName}
                  onChange={(e) => setNewCalName(e.target.value)}
                />
              </label>
            </div>
            <button
              type="submit"
              disabled={props.writer.busy}
              className="rounded bg-slate-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
            >
              {t('holidayPanel.createCalendar')}
            </button>
          </form>
        )}
      </section>

      {activeCalendar && (
        <>
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-xs font-semibold text-slate-700 uppercase">
                {t('holidayPanel.entries', { name: activeCalendar.name })}
              </h3>
              <div className="flex">
                <button
                  type="button"
                  aria-pressed={yearOnly}
                  className={`rounded-l border border-slate-300 px-2 py-0.5 text-[11px] ${
                    yearOnly ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'
                  }`}
                  onClick={() => setYearOnly(true)}
                >
                  {t('holidayPanel.yearOnly', { year: String(props.year) })}
                </button>
                <button
                  type="button"
                  aria-pressed={!yearOnly}
                  className={`rounded-r border border-l-0 border-slate-300 px-2 py-0.5 text-[11px] ${
                    !yearOnly ? 'bg-slate-800 text-white' : 'bg-white text-slate-700'
                  }`}
                  onClick={() => setYearOnly(false)}
                >
                  {t('holidayPanel.allYears')}
                </button>
              </div>
            </div>

            {visibleEntries.length === 0 ? (
              <p className="text-xs text-slate-500">{t('holidayPanel.noEntries')}</p>
            ) : (
              <ul className="max-h-64 divide-y divide-slate-100 overflow-y-auto rounded border border-slate-200">
                {visibleEntries.map((entry) => (
                  <li key={entry.id} className="flex items-center justify-between gap-2 px-2 py-1.5 text-xs">
                    <div className="min-w-0 flex-1">
                      <div className="truncate font-medium text-slate-900">{entry.name}</div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span className={`rounded px-1 py-0.5 text-[10px] ${KIND_BADGE[entry.kind]}`}>
                          {t(KIND_KEY[entry.kind])}
                        </span>
                        <span>
                          {entry.startDate === entry.endDate
                            ? formatDate(entry.startDate)
                            : t('nav.range', {
                                from: formatDate(entry.startDate),
                                to: formatDate(entry.endDate),
                              })}
                        </span>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={props.writer.busy}
                        className="rounded border border-slate-300 px-1.5 py-0.5 text-[11px] text-slate-700 hover:bg-slate-50"
                        onClick={() => startEdit(entry)}
                      >
                        {t('holidayPanel.edit')}
                      </button>
                      <button
                        type="button"
                        disabled={props.writer.busy}
                        className="rounded border border-red-200 px-1.5 py-0.5 text-[11px] text-red-700 hover:bg-red-50"
                        onClick={() => void handleDeleteEntry(entry.id)}
                      >
                        {t('holidayPanel.delete')}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <form
            className="space-y-2 rounded border border-slate-200 bg-slate-50 p-2.5"
            onSubmit={(e) => void handleSaveEntry(e)}
          >
            <h4 className="text-xs font-semibold text-slate-700">
              {editingEntry ? t('holidayPanel.editEntry') : t('holidayPanel.addEntry')}
            </h4>
            {entryError && (
              <p role="alert" className="text-xs text-red-700">
                {entryError}
              </p>
            )}
            <label className="block text-xs text-slate-600">
              {t('holidayPanel.entryName')}
              <input
                type="text"
                required
                maxLength={140}
                className={inputClass}
                value={entryName}
                onChange={(e) => setEntryName(e.target.value)}
              />
            </label>
            <label className="block text-xs text-slate-600">
              {t('holidayPanel.kind')}
              <select
                className={inputClass}
                value={entryKind}
                onChange={(e) => setEntryKind(e.target.value as HolidayKind)}
              >
                {holidayKindSchema.options.map((k) => (
                  <option key={k} value={k}>
                    {t(KIND_KEY[k])}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid grid-cols-2 gap-2">
              <label className="block text-xs text-slate-600">
                {t('holidayPanel.startDate')}
                <input
                  type="date"
                  required
                  className={inputClass}
                  value={entryStart}
                  onChange={(e) => {
                    setEntryStart(e.target.value);
                    if (e.target.value > entryEnd) setEntryEnd(e.target.value);
                  }}
                />
              </label>
              <label className="block text-xs text-slate-600">
                {t('holidayPanel.endDate')}
                <input
                  type="date"
                  required
                  min={entryStart}
                  className={inputClass}
                  value={entryEnd}
                  onChange={(e) => setEntryEnd(e.target.value)}
                />
              </label>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={props.writer.busy}
                className="rounded bg-slate-800 px-2.5 py-1 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
              >
                {editingEntry ? t('holidayPanel.saveEntry') : t('holidayPanel.createEntry')}
              </button>
              {editingEntry && (
                <button
                  type="button"
                  className="rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-700 hover:bg-slate-50"
                  onClick={resetEntryForm}
                >
                  {t('holidayPanel.cancelEdit')}
                </button>
              )}
            </div>
          </form>
        </>
      )}
    </PanelFrame>
  );
}
