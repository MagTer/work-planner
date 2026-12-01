import { useEffect, useState } from 'react';
import { DEFAULT_DEPLOYS_PER_TEAM, type BootstrapYearPlan } from '../../shared/index.js';
import { describeError, previewYearBootstrap, type Writer } from '../api.js';
import { formatDate, t } from '../i18n/index.js';
import { PanelFrame } from '../panels/DeployPanel.js';
import { clampYear, MAX_YEAR, MIN_YEAR } from './annualView.js';

export function BootstrapPanel(props: {
  currentYear: number;
  writer: Writer;
  onBootstrapped: (year: number) => void;
  onClose: () => void;
}) {
  const [targetYear, setTargetYear] = useState(clampYear(props.currentYear + 1));
  const [includePlanningItems, setIncludePlanningItems] = useState(true);
  const [includeDeploySlots, setIncludeDeploySlots] = useState(true);
  const [deploysPerTeam, setDeploysPerTeam] = useState(DEFAULT_DEPLOYS_PER_TEAM);
  const [preview, setPreview] = useState<BootstrapYearPlan | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [appliedSummary, setAppliedSummary] = useState<{
    year: number;
    items: number;
    slots: number;
  } | null>(null);

  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    setAppliedSummary(null);
  }, [targetYear, includePlanningItems, includeDeploySlots, deploysPerTeam]);

  const handlePreview = async () => {
    setLoadingPreview(true);
    setPreviewError(null);
    try {
      const plan = await previewYearBootstrap({
        year: clampYear(targetYear),
        includePlanningItems,
        includeDeploySlots,
        deploysPerTeam,
      });
      setPreview(plan);
    } catch (err) {
      setPreviewError(describeError(err));
    } finally {
      setLoadingPreview(false);
    }
  };

  const handleApply = async () => {
    if (!preview) return;
    try {
      const res = (await props.writer.write({
        method: 'POST',
        url: '/api/planning-items/bootstrap/apply',
        body: {
          year: preview.year,
          includePlanningItems,
          includeDeploySlots,
          deploysPerTeam,
        },
      })) as { year: number; createdPlanningItems: number; createdDeploySlots: number } | undefined;
      setPreview(null);
      if (res) {
        setAppliedSummary({
          year: res.year,
          items: res.createdPlanningItems,
          slots: res.createdDeploySlots,
        });
        props.onBootstrapped(res.year);
      }
    } catch {
      // writer.error surfaces the banner.
    }
  };

  const totalToCreate = preview
    ? preview.planningItemsToCreate.length + preview.deploySlotsToCreate.length
    : 0;

  return (
    <PanelFrame title={t('bootstrapPanel.title')} onClose={props.onClose}>
      <p className="text-xs leading-relaxed text-slate-600">{t('bootstrapPanel.intro')}</p>

      <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5">
        <label className="block text-xs font-medium text-slate-600">
          {t('bootstrapPanel.targetYear')}
          <input
            type="number"
            min={MIN_YEAR}
            max={MAX_YEAR}
            className="mt-1 block w-28 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-2xs tabular-nums focus:border-slate-400 focus:outline-none"
            value={targetYear}
            onChange={(e) => setTargetYear(Number(e.target.value) || props.currentYear + 1)}
          />
        </label>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            className="accent-slate-900"
            checked={includePlanningItems}
            onChange={(e) => setIncludePlanningItems(e.target.checked)}
          />
          {t('bootstrapPanel.includeItems')}
        </label>

        <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            className="accent-slate-900"
            checked={includeDeploySlots}
            onChange={(e) => setIncludeDeploySlots(e.target.checked)}
          />
          {t('bootstrapPanel.includeDeploys')}
        </label>

        {includeDeploySlots && (
          <label className="block text-xs font-medium text-slate-600">
            {t('bootstrapPanel.deploysPerTeam')}
            <input
              type="number"
              min={1}
              max={52}
              className="mt-1 block w-24 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 shadow-2xs tabular-nums focus:border-slate-400 focus:outline-none"
              value={deploysPerTeam}
              onChange={(e) => setDeploysPerTeam(Math.max(1, Math.min(52, Number(e.target.value) || 4)))}
            />
          </label>
        )}

        <button
          type="button"
          disabled={loadingPreview || props.writer.busy || (!includePlanningItems && !includeDeploySlots)}
          className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-medium text-slate-800 shadow-2xs transition-colors hover:bg-slate-50 disabled:opacity-50"
          onClick={() => void handlePreview()}
        >
          {t('bootstrapPanel.preview', { year: String(clampYear(targetYear)) })}
        </button>
      </div>

      {previewError && (
        <p role="alert" className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
          {previewError}
        </p>
      )}

      {appliedSummary && (
        <p className="rounded-xl border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 text-xs text-emerald-900">
          {t('bootstrapPanel.applied', {
            year: String(appliedSummary.year),
            items: appliedSummary.items,
            slots: appliedSummary.slots,
          })}
        </p>
      )}

      {preview && (
        <div className="space-y-3 rounded-xl border border-slate-200/90 bg-slate-50/70 p-3.5 text-xs">
          {totalToCreate === 0 ? (
            <p className="text-slate-700">{t('bootstrapPanel.nothingToCreate', { year: String(preview.year) })}</p>
          ) : (
            <>
              <div className="space-y-1 font-medium text-slate-900 tabular-nums">
                <p>{t('bootstrapPanel.summaryItems', { count: preview.planningItemsToCreate.length })}</p>
                <p>{t('bootstrapPanel.summaryDeploys', { count: preview.deploySlotsToCreate.length })}</p>
              </div>

              {preview.planningItemsToCreate.length > 0 && (
                <ul className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-slate-200 bg-white p-2.5 text-[11px] text-slate-700">
                  {preview.planningItemsToCreate.slice(0, 18).map((it, i) => (
                    <li key={`${it.startDate}-${it.title}-${i}`} className="flex justify-between gap-2">
                      <span className="truncate font-medium text-slate-800">{it.title}</span>
                      <span className="shrink-0 text-slate-500 tabular-nums">{formatDate(it.startDate)}</span>
                    </li>
                  ))}
                  {preview.planningItemsToCreate.length > 18 && (
                    <li className="text-slate-500">
                      {t('bootstrapPanel.moreItems', { count: preview.planningItemsToCreate.length - 18 })}
                    </li>
                  )}
                </ul>
              )}

              <button
                type="button"
                disabled={props.writer.busy}
                className="w-full rounded-lg bg-slate-900 px-3 py-2 text-xs font-medium text-white shadow-2xs transition-colors hover:bg-slate-800 disabled:opacity-50"
                onClick={() => void handleApply()}
              >
                {t('bootstrapPanel.apply', {
                  items: preview.planningItemsToCreate.length,
                  slots: preview.deploySlotsToCreate.length,
                })}
              </button>
            </>
          )}

          <p className="text-[11px] text-slate-500 tabular-nums">
            {t('bootstrapPanel.summarySkipped', {
              items: preview.skippedExisting.planningItems,
              slots: preview.skippedExisting.deploySlots,
            })}
          </p>

          {preview.unrecognizedRules.length > 0 && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-amber-900">
              <p className="font-semibold">{t('bootstrapPanel.unrecognizedTitle')}</p>
              <ul className="mt-1 space-y-0.5 text-[11px]">
                {preview.unrecognizedRules.map((u) => (
                  <li key={u.itemId}>
                    {t('bootstrapPanel.unrecognizedRow', { title: u.title, rule: u.rule })}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </PanelFrame>
  );
}
