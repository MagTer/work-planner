import type { Evaluation } from '../../shared/index.js';
import { describeFinding, findingSlotId, type NameLookup } from '../i18n/findings.js';
import { formatDate, t } from '../i18n/index.js';
import { SEVERITY_CLASS } from '../timeline/styles.js';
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
        <button type="button" className="text-xs text-sky-700 underline" onClick={props.onShowAll}>
          {t('findings.showAll')}
        </button>
      )}
      {findings.length === 0 && <p className="text-sm text-slate-600">{t('findings.none')}</p>}
      <ul className="space-y-2">
        {findings.map((f) => {
          const slotId = findingSlotId(f);
          const deployDate = 'deployDate' in f.details ? f.details.deployDate : null;
          return (
            <li key={f.id} className="rounded border border-slate-200 p-2 text-sm">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className={`rounded px-1 text-[10px] ${SEVERITY_CLASS[f.severity]}`}>{t(`severity.${f.severity}`)}</span>
                <span>{formatDate(f.date)}</span>
              </div>
              <p className="mt-1 text-slate-800">{describeFinding(f, props.names)}</p>
              {slotId && deployDate && (
                <button
                  type="button"
                  className="mt-1 text-xs text-sky-700 underline"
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
