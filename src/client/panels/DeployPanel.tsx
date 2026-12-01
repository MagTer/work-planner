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
import { resolveRotationTeam } from './rotationTeam.js';
import { SEVERITY_CLASS } from '../timeline/styles.js';

const COVERAGE_KEY: Record<LeadAvailability, MessageKey> = {
  available: 'deployPanel.coverage.available',
  limited: 'deployPanel.coverage.limited',
  unavailable: 'deployPanel.coverage.unavailable',
};
const COVERAGE_CLASS: Record<LeadAvailability, string> = {
  available: 'bg-emerald-100 text-emerald-800',
  limited: 'bg-amber-100 text-amber-900',
  unavailable: 'bg-red-100 text-red-800',
};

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
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs text-slate-600">
          {t('deployPanel.status')}
          <select
            className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm"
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
        <label className="text-xs text-slate-600">
          {t('deployPanel.leadTeam')}
          <select
            className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm"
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

      <section>
        <h3 className="text-xs font-semibold text-slate-700 uppercase">{t('deployPanel.lead')}</h3>
        <div className="mt-1 flex items-center justify-between text-sm">
          <span>{slot.leadPersonId ? (props.names.person(slot.leadPersonId) ?? t('cell.unknown')) : t('deployPanel.noLead')}</span>
          {slot.leadPersonId && (
            <button
              type="button"
              className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50 disabled:opacity-50"
              disabled={writer.busy}
              onClick={() => void patch({ leadPersonId: null })}
            >
              {t('deployPanel.clearLead')}
            </button>
          )}
        </div>
        {!slot.leadTeamId && <p className="mt-2 text-xs text-slate-500">{t('deployPanel.needsTeam')}</p>}
        {candidates.isError && (
          <p className="mt-2 text-xs text-red-700">
            {t('app.loadFailed', { what: t('app.what.candidates'), error: describeError(candidates.error) })}
          </p>
        )}
        {candidates.data && (
          <>
            <p className="mt-2 text-xs text-slate-500">{t('deployPanel.candidates', { team: leadTeam?.name ?? t('cell.unknown') })}</p>
            {candidates.data.candidates.length === 0 && (
              <p className="mt-1 text-xs text-slate-500">{t('deployPanel.noCandidates')}</p>
            )}
            <ol className="mt-1 divide-y divide-slate-100 rounded border border-slate-200">
              {candidates.data.candidates.map((c) => (
                <li key={c.personId} className="flex items-center gap-2 px-2 py-1 text-sm">
                  <span className="w-5 text-right text-xs text-slate-400">{c.rank}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">
                      {c.displayName} <span className="text-xs text-slate-500">{c.role}</span>
                    </span>
                    <span className="block text-[11px] text-slate-500">
                      {t('deployPanel.candidateWeek', {
                        confirmed: c.week.confirmedDays,
                        worstCase: c.week.worstCaseDays,
                        weekdays: c.week.weekdays,
                      })}
                    </span>
                  </span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] ${COVERAGE_CLASS[c.coverage.status]}`}>
                    {t(COVERAGE_KEY[c.coverage.status])}
                  </span>
                  {slot.leadPersonId === c.personId ? (
                    <span className="text-xs font-semibold text-emerald-700">{t('deployPanel.assigned')}</span>
                  ) : (
                    <button
                      type="button"
                      className="rounded bg-slate-800 px-2 py-0.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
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

      <section>
        <label className="text-xs text-slate-600">
          {t('deployPanel.comment')}
          <textarea
            className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
            rows={2}
            maxLength={400}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
        </label>
        <button
          type="button"
          className="mt-1 rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50 disabled:opacity-50"
          disabled={writer.busy || comment === (slot.comment ?? '')}
          onClick={() => void patch({ comment: comment.trim() === '' ? null : comment })}
        >
          {t('deployPanel.saveComment')}
        </button>
      </section>

      <section>
        <h3 className="text-xs font-semibold text-slate-700 uppercase">{t('deployPanel.findings')}</h3>
        {slotFindings.length === 0 ? (
          <p className="mt-1 text-xs text-slate-500">{t('deployPanel.noFindings')}</p>
        ) : (
          <ul className="mt-1 space-y-1">
            {slotFindings.map((f) => (
              <li key={f.id} className="flex gap-2 text-sm">
                <span className={`h-fit rounded px-1 text-[10px] ${SEVERITY_CLASS[f.severity]}`}>{t(`severity.${f.severity}`)}</span>
                <span>{describeFinding(f, props.names)}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded border border-slate-200 p-2">
        <h3 className="text-xs font-semibold text-slate-700 uppercase">{t('deployPanel.rotation')}</h3>
        <div className="mt-1 grid grid-cols-3 gap-2">
          <label className="col-span-3 text-xs text-slate-600">
            {t('deployPanel.rotationTeam')}
            <select
              className="mt-1 block w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm"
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
          <label className="col-span-2 text-xs text-slate-600">
            {t('deployPanel.rotationPosition')}
            <input
              type="number"
              min={1}
              max={rotPerTeam}
              className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
              value={rotPosition}
              onChange={(e) => setRotPosition(Math.max(1, Math.min(rotPerTeam, Number(e.target.value) || 1)))}
            />
          </label>
          <label className="text-xs text-slate-600">
            {t('deployPanel.rotationPerTeam')}
            <input
              type="number"
              min={1}
              max={52}
              className="mt-1 block w-full rounded border border-slate-300 px-2 py-1 text-sm"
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
        <div className="mt-2 flex gap-2">
          <button
            type="button"
            className="rounded border border-slate-300 px-2 py-0.5 text-xs hover:bg-slate-50 disabled:opacity-50"
            disabled={!rotTeam || writer.busy}
            onClick={() => {
              setPreviewError(null);
              previewRotation({ anchorSlotId: slot.id, teamId: rotTeam, position: rotPosition, deploysPerTeam: rotPerTeam })
                .then(setPreview)
                .catch((err: unknown) => setPreviewError(describeError(err)));
            }}
          >
            {t('deployPanel.preview')}
          </button>
          {preview && changed.length > 0 && (
            <button
              type="button"
              className="rounded bg-slate-800 px-2 py-0.5 text-xs text-white hover:bg-slate-700 disabled:opacity-50"
              disabled={writer.busy}
              onClick={() =>
                void writer
                  .write({
                    method: 'POST',
                    url: '/api/deploy-slots/rotation/apply',
                    body: { anchorSlotId: slot.id, teamId: rotTeam, position: rotPosition, deploysPerTeam: rotPerTeam },
                  })
                  .then(() => setPreview(null))
                  .catch(() => undefined)
              }
            >
              {t('deployPanel.apply', { count: changed.length })}
            </button>
          )}
        </div>
        {previewError && <p className="mt-1 text-xs text-red-700">{previewError}</p>}
        {preview && changed.length === 0 && <p className="mt-1 text-xs text-slate-500">{t('deployPanel.noChanges')}</p>}
        {changed.length > 0 && (
          <ul className="mt-1 max-h-48 overflow-auto text-xs text-slate-700">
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
    <aside className="flex h-full w-[380px] shrink-0 flex-col border-l border-slate-200 bg-white">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-2">
        <h2 className="text-sm font-semibold text-slate-900">{props.title}</h2>
        <button type="button" className="text-xs text-slate-500 hover:text-slate-900" onClick={props.onClose}>
          {t('deployPanel.close')}
        </button>
      </div>
      <div className="flex-1 space-y-4 overflow-auto px-4 py-3">{props.children}</div>
    </aside>
  );
}
