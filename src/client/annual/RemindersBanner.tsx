import type { Evaluation, PlanningItem } from '../../shared/index.js';
import { describeFinding, type NameLookup } from '../i18n/findings.js';
import { t } from '../i18n/index.js';
import { SEVERITY_PILL_CLASS } from '../timeline/styles.js';

export function RemindersBanner(props: {
  evaluation: Evaluation | undefined;
  itemsById: ReadonlyMap<string, PlanningItem>;
  names: NameLookup;
  onEditItem: (item: PlanningItem) => void;
  onDrillDownItem: (item: Pick<PlanningItem, 'startDate' | 'endDate'>) => void;
}) {
  const reminderFindings = (props.evaluation?.findings ?? []).filter(
    (f) => f.rule === 'upcoming_reminder_or_deadline',
  );
  if (reminderFindings.length === 0) return null;

  return (
    <section
      aria-label={t('annual.reminders.title')}
      className="mx-4 mt-3 rounded-xl border border-amber-200/90 bg-amber-50/80 px-3.5 py-2.5 shadow-2xs"
    >
      <div className="mb-1.5 text-[11px] font-semibold tracking-wider text-amber-900 uppercase">
        {t('annual.reminders.title')}
      </div>
      <div className="flex flex-wrap gap-2">
        {reminderFindings.map((f) => {
          if (f.rule !== 'upcoming_reminder_or_deadline') return null;
          const liveItem = props.itemsById.get(f.details.item.id);
          return (
            <div
              key={f.id}
              className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-200/90 bg-white px-2.5 py-1.5 text-xs shadow-2xs"
            >
              <span className={`rounded-full px-2 py-0.5 text-[10px] ${SEVERITY_PILL_CLASS[f.severity]}`}>
                {t(`severity.${f.severity}`)}
              </span>
              <span className="text-slate-800">{describeFinding(f, props.names)}</span>
              {liveItem && (
                <button
                  type="button"
                  className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100"
                  onClick={() => props.onEditItem(liveItem)}
                >
                  {t('annual.reminders.editPeriod')}
                </button>
              )}
              <button
                type="button"
                className="rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] font-medium text-slate-700 transition-colors hover:bg-slate-100"
                onClick={() => props.onDrillDownItem(liveItem ?? f.details.item)}
              >
                {t('annual.reminders.openTimeline')}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
