import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import {
  DEFAULT_DEPLOYS_PER_TEAM,
  deployStatusSchema,
  isoWeekLabel,
  rotationTeams,
  type DeployStatus,
  type Evaluation,
  type LeadAvailability,
  type RotationAssignment,
  type WorkspaceSnapshot,
} from '../../shared/index.js';
import { describeError, fetchLeadCandidates, previewRotation, type Writer } from '../api.js';
import { describeFinding, type NameLookup } from '../i18n/findings.js';
import { formatDate, t, type MessageKey } from '../i18n/index.js';
import { DEPLOY_KEY } from '../timeline/Timeline.js';
import { SEVERITY_PILL_CLASS, personAvatarClass, personInitials } from '../timeline/styles.js';
import { resolveRotationTeam } from './rotationTeam.js';

const COVERAGE_KEY: Record<LeadAvailability, MessageKey> = {
  available: 'deployPanel.coverage.available',
  limited: 'deployPanel.coverage.limited',
  unavailable: 'deployPanel.coverage.unavailable',
};
const COVERAGE_CLASS: Record<LeadAvailability, string> = {
  available: 'bg-emerald-50 text-emerald-800 ring-1 ring-inset ring-emerald-200',
  limited: 'bg-amber-50 text-amber-900 ring-1 ring-inset ring-amber-300',
  unavailable: 'bg-red-50 text-red-800 ring-1 ring-inset ring-red-200',
};

const fieldClass =
  'mt-1 block w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-2xs focus:border-slate-400 focus:outline-none';
const sectionTitle = 'text-[11px] font-semibold tracking-wider text-slate-500 uppercase';
const secondaryBtn =
  'rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50';
const primaryBtn =
  'rounded-lg bg-slate-900 px-2.5 py-1 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-slate-800 disabled:opacity-50';

export function DeployPanel(props: {
  deployDate: string;
  snapshot: WorkspaceSnapshot;
  evaluation: Evaluation | undefined;
  names: NameLookup;
  writer: Writer;
  onClose: () => void;
}) {
  const { snapshot, writer } = props;
  // Looked up by date, not id: a visitor's first write forks a sandbox and renumbers every slot.
  const slot = snapshot.deploySlots.find((s) => s.deployDate === props.deployDate);

  const candidates = useQuery({
    queryKey: ['lead-candidates', slot?.id, slot?.leadTeamId],
    queryFn: () => fetchLeadCandidates(slot!.id),
    enabled: Boolean(slot?.leadTeamId),
  });

  const [comment, setComment] = useState(slot?.comment ?? '');
  useEffect(() => setComment(slot?.comment ?? ''), [slot?.id, slot?.comment]);

  const rotation = rotationTeams(snapshot.teams);
  const [rotTeamName, setRotTeamName] = useState<string | null>(null);
  const rotTeam = resolveRotationTeam(rotation, rotTeamName, slot?.leadTeamId ?? null)?.id ?? '';
  const [rotPosition, setRotPosition] = useState(1);
  const [rotPerTeam, setRotPerTeam] = useState(DEFAULT_DEPLOYS_PER_TEAM);
  const [preview, setPreview] = useState<RotationAssignment[] | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
  }, [slot?.id, rotTeam, rotPosition, rotPerTeam]);

  if (!slot) {
    return (
      <PanelFrame title={formatDate(props.deployDate)} onClose={props.onClose}>
        <p className="text-sm text-slate-600">{t('deployPanel.notFound')}</p>
      </PanelFrame>
    );
  }

  const patch = (body: Record<string, unknown>) =>
    writer.write({ method: 'PATCH', url: `/api/deploy-slots/${slot.id}`, body }).catch(() => undefined);

  const slotFindings = (props.evaluation?.findings ?? []).filter(
    (f) => 'slotId' in f.details && f.details.slotId === slot.id,
  );
  const leadTeam = slot.leadTeamId ? snapshot.teams.find((x) => x.id === slot.leadTeamId) : undefined;
  const changed = preview?.filter((a) => a.changed) ?? [];
  const teamName = (id: string | null) => (id ? (props.names.team(id) ?? t('cell.unknown')) : t('cell.none'));

  return (
    <PanelFrame
      title={t('deployPanel.title', { date: formatDate(slot.deployDate), week: isoWeekLabel(slot.deployDate) })}
      onClose={props.onClose}
    >
      <div className="grid grid-cols-2 gap-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3">
        <label className="text-xs font-medium text-slate-600">
          {t('deployPanel.status')}
          <select
            className={fieldClass}
            value={slot.status}
            disabled={writer.busy}
            onChange={(e) => void patch({ status: e.target.value as DeployStatus })}
          >
            {deployStatusSchema.options.map((s) => (
              <option key={s} value={s}>
                {t(DEPLOY_KEY[s])}
              </option>
            ))}
          </select>
        </label>
        <label className="text-xs font-medium text-slate-600">
          {t('deployPanel.leadTeam')}
          <select
            className={fieldClass}
            value={slot.leadTeamId ?? ''}
            disabled={writer.busy}
            onChange={(e) => void patch({ leadTeamId: e.target.value || null })}
          >
            <option value="">{t('deployPanel.noTeam')}</option>
            {snapshot.teams.map((tm) => (
              <option key={tm.id} value={tm.id}>
                {tm.name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <section className="space-y-2">
        <div className="flex items-center justify-between">
          <h3 className={sectionTitle}>{t('deployPanel.lead')}</h3>
          {slot.leadPersonId && (
            <button
              type="button"
              className={secondaryBtn}
              disabled={writer.busy}
              onClick={() => void patch({ leadPersonId: null })}
            >
              {t('deployPanel.clearLead')}
            </button>
          )}
        </div>
        <div className="rounded-xl border border-slate-200/90 bg-white px-3 py-2 text-xs font-medium text-slate-800">
          {slot.leadPersonId ? (props.names.person(slot.leadPersonId) ?? t('cell.unknown')) : t('deployPanel.noLead')}
        </div>
        {!slot.leadTeamId && <p className="text-xs text-slate-500">{t('deployPanel.needsTeam')}</p>}
        {candidates.isError && (
          <p className="text-xs text-red-700">
            {t('app.loadFailed', { what: t('app.what.candidates'), error: describeError(candidates.error) })}
          </p>
        )}
        {candidates.data && (
          <>
            <p className="text-xs text-slate-500">
              {t('deployPanel.candidates', { team: leadTeam?.name ?? t('cell.unknown') })}
            </p>
            {candidates.data.candidates.length === 0 && (
              <p className="text-xs text-slate-500">{t('deployPanel.noCandidates')}</p>
            )}
            <ol className="divide-y divide-slate-100 overflow-hidden rounded-xl border border-slate-200/90 bg-white">
              {candidates.data.candidates.map((c) => (
                <li key={c.personId} className="flex items-center gap-2.5 px-3 py-2 text-xs">
                  <span className="w-4 text-right text-[11px] text-slate-400 tabular-nums">{c.rank}</span>
                  <span
                    className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold ring-1 ${personAvatarClass(c.displayName)}`}
                    aria-hidden="true"
                  >
                    {personInitials(c.displayName)}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-slate-900">
                      {c.displayName} <span className="font-normal text-slate-500">{c.role}</span>
                    </span>
                    <span className="block text-[11px] text-slate-500 tabular-nums">
                      {t('deployPanel.candidateWeek', {
                        confirmed: c.week.confirmedDays,
                        worstCase: c.week.worstCaseDays,
                        weekdays: c.week.weekdays,
                      })}
                    </span>
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${COVERAGE_CLASS[c.coverage.status]}`}>
                    {t(COVERAGE_KEY[c.coverage.status])}
                  </span>
                  {slot.leadPersonId === c.personId ? (
                    <span className="text-xs font-semibold text-emerald-700">{t('deployPanel.assigned')}</span>
                  ) : (
                    <button
                      type="button"
                      className={primaryBtn}
                      disabled={writer.busy}
                      onClick={() => void patch({ leadPersonId: c.personId })}
                    >
                      {t('deployPanel.assign')}
                    </button>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </section>

      <section className="space-y-1.5">
        <label className="block text-xs font-medium text-slate-600">
          {t('deployPanel.comment')}
          <textarea
            className={fieldClass}
            rows={2}
            maxLength={400}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        <button
          type="button"
          className={secondaryBtn}
          disabled={writer.busy || comment === (slot.comment ?? '')}
          onClick={() => void patch({ comment: comment.trim() === '' ? null : comment })}
        >
          {t('deployPanel.saveComment')}
        </button>
      </section>

      <section className="space-y-2">
        <h3 className={sectionTitle}>{t('deployPanel.findings')}</h3>
        {slotFindings.length === 0 ? (
          <p className="text-xs text-slate-500">{t('deployPanel.noFindings')}</p>
        ) : (
          <ul className="space-y-1.5">
            {slotFindings.map((f) => (
              <li
                key={f.id}
                className="flex items-start gap-2 rounded-xl border border-slate-200/90 bg-slate-50/60 p-2.5 text-xs text-slate-800"
              >
                <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] ${SEVERITY_PILL_CLASS[f.severity]}`}>
                  {t(`severity.${f.severity}`)}
                </span>
                <span className="leading-relaxed">{describeFinding(f, props.names)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="space-y-2.5 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3">
        <h3 className={sectionTitle}>{t('deployPanel.rotation')}</h3>
        <div className="grid grid-cols-3 gap-2">
          <label className="col-span-3 text-xs font-medium text-slate-600">
            {t('deployPanel.rotationTeam')}
            <select
              className={fieldClass}
              value={rotTeam}
              onChange={(e) => setRotTeamName(rotation.find((tm) => tm.id === e.target.value)?.name ?? null)}
            >
              {rotation.map((tm) => (
                <option key={tm.id} value={tm.id}>
                  {tm.name}
                </option>
              ))}
            </select>
          </label>
          <label className="col-span-2 text-xs font-medium text-slate-600">
            {t('deployPanel.rotationPosition')}
            <input
              type="number"
              min={1}
              max={rotPerTeam}
              className={`${fieldClass} tabular-nums`}
              value={rotPosition}
              onChange={(e) => setRotPosition(Math.max(1, Math.min(rotPerTeam, Number(e.target.value) || 1)))}
            />
          </label>
          <label className="text-xs font-medium text-slate-600">
            {t('deployPanel.rotationPerTeam')}
            <input
              type="number"
              min={1}
              max={52}
              className={`${fieldClass} tabular-nums`}
              value={rotPerTeam}
              onChange={(e) => {
                const perTeam = Math.max(1, Math.min(52, Number(e.target.value) || 1));
                setRotPerTeam(perTeam);
                // The server refuses a position past the turn length; keep the pair valid.
                setRotPosition((p) => Math.min(p, perTeam));
              }}
            />
          </label>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            className={secondaryBtn}
            disabled={!rotTeam || writer.busy}
            onClick={() => {
              setPreviewError(null);
              previewRotation({
                anchorSlotId: slot.id,
                teamId: rotTeam,
                position: rotPosition,
                deploysPerTeam: rotPerTeam,
              })
                .then(setPreview)
                .catch((err: unknown) => setPreviewError(describeError(err)));
            }}
          >
            {t('deployPanel.preview')}
          </button>
          {preview && changed.length > 0 && (
            <button
              type="button"
              className={primaryBtn}
              disabled={writer.busy}
              onClick={() =>
                void writer
                  .write({
                    method: 'POST',
                    url: '/api/deploy-slots/rotation/apply',
                    body: {
                      anchorSlotId: slot.id,
                      teamId: rotTeam,
                      position: rotPosition,
                      deploysPerTeam: rotPerTeam,
                    },
                  })
                  .then(() => setPreview(null))
                  .catch(() => undefined)
              }
            >
              {t('deployPanel.apply', { count: changed.length })}
            </button>
          )}
        </div>
        {previewError && <p className="text-xs text-red-700">{previewError}</p>}
        {preview && changed.length === 0 && <p className="text-xs text-slate-500">{t('deployPanel.noChanges')}</p>}
        {changed.length > 0 && (
          <ul className="max-h-48 space-y-1 overflow-auto rounded-lg border border-slate-200 bg-white p-2 text-xs text-slate-700 tabular-nums">
            {changed.map((a) => (
              <li key={a.slotId}>
                {t('deployPanel.rotationRow', {
                  date: formatDate(a.deployDate),
                  from: teamName(a.previousTeamId),
                  to: teamName(a.teamId),
                  position: a.turnPosition,
                  perTeam: rotPerTeam,
                })}
              </li>
            ))}
          </ul>
        )}
      </section>
    </PanelFrame>
  );
}

export function PanelFrame(props: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <aside className="z-30 flex h-full w-[400px] shrink-0 flex-col border-l border-slate-200/90 bg-white shadow-xl">
      <div className="flex items-center justify-between border-b border-slate-100 px-5 py-3">
        <h2 className="text-sm font-semibold tracking-tight text-slate-900">{props.title}</h2>
        <button
          type="button"
          className="rounded-md px-2 py-1 text-xs font-medium text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900"
          onClick={props.onClose}
        >
          {t('deployPanel.close')}
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">{props.children}</div>
    </aside>
  );
}
