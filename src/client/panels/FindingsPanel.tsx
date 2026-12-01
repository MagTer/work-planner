import type { Evaluation } from '../../shared/index.js';
import { describeFinding, findingSlotId, type NameLookup } from '../i18n/findings.js';
import { formatDate, t } from '../i18n/index.js';
import { SEVERITY_PILL_CLASS } from '../timeline/styles.js';
import { PanelFrame } from './DeployPanel.js';

export function FindingsPanel(props: {
  date: string | null;
  evaluation: Evaluation | undefined;
  names: NameLookup;
  onShowAll: () => void;
  onOpenSlot: (deployDate: string) => void;
  onClose: () => void;
}) {
  const all = props.evaluation?.findings ?? [];
  const findings = props.date ? all.filter((f) => f.date === props.date) : all;
  return (
    <PanelFrame
      title={props.date ? t('findings.titleDay', { date: formatDate(props.date) }) : t('findings.title')}
      onClose={props.onClose}
    >
      {props.date && (
        <button
          type="button"
          className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-100"
          onClick={props.onShowAll}
        >
          {t('findings.showAll')}
        </button>
      )}
      {findings.length === 0 && <p className="text-sm text-slate-500">{t('findings.none')}</p>}
      <ul className="space-y-2.5">
        {findings.map((f) => {
          const slotId = findingSlotId(f);
          const deployDate = 'deployDate' in f.details ? f.details.deployDate : null;
          return (
            <li
              key={f.id}
              className="rounded-xl border border-slate-200/90 bg-slate-50/60 p-3 text-xs transition-colors hover:bg-slate-50"
            >
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                <span className={`rounded-full px-2 py-0.5 text-[10px] ${SEVERITY_PILL_CLASS[f.severity]}`}>
                  {t(`severity.${f.severity}`)}
                </span>
                <span className="tabular-nums">{formatDate(f.date)}</span>
              </div>
              <p className="mt-2 leading-relaxed text-slate-800">{describeFinding(f, props.names)}</p>
              {slotId && deployDate && (
                <button
                  type="button"
                  className="mt-2 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50"
                  onClick={() => props.onOpenSlot(deployDate)}
                >
                  {t('findings.openSlot')}
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </PanelFrame>
  );
}
