import { useState } from 'react';
import type { SessionInfo } from '../../shared/index.js';
import type { Writer } from '../api.js';
import { formatDate, t } from '../i18n/index.js';

export function SandboxBanner(props: {
  session: SessionInfo;
  writer: Writer;
  onOpenAdmin: () => void;
  onResetDone: () => void;
}) {
  const { session, writer } = props;
  const [confirmingReset, setConfirmingReset] = useState(false);

  if (session.mode !== 'sandbox') return null;

  const expires = session.sandboxExpiresAt
    ? formatDate(session.sandboxExpiresAt.slice(0, 10))
    : t('cell.unknown');

  const handleReset = async () => {
    try {
      await writer.write({
        method: 'POST',
        url: '/api/sandbox/reset',
        replacesIds: true,
      });
      setConfirmingReset(false);
      props.onResetDone();
    } catch {
      // writer.error surfaces the alert banner.
    }
  };

  return (
    <div
      role="status"
      data-testid="sandbox-banner"
      className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/90 bg-amber-50/90 px-4 py-1 text-xs text-amber-950"
    >
      <div className="flex items-center gap-2 font-medium">
        <span className="inline-block h-2 w-2 rounded-full bg-amber-500" aria-hidden="true" />
        <span>{t('sandbox.banner', { expires })}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {confirmingReset ? (
          <>
            <button
              type="button"
              disabled={writer.busy}
              className="rounded-md bg-amber-800 px-2.5 py-0.5 font-medium text-white shadow-2xs hover:bg-amber-900 disabled:opacity-50"
              onClick={() => void handleReset()}
            >
              {t('sandbox.resetConfirm')}
            </button>
            <button
              type="button"
              disabled={writer.busy}
              className="rounded-md border border-amber-300 bg-white px-2.5 py-0.5 text-amber-900 hover:bg-amber-100 disabled:opacity-50"
              onClick={() => setConfirmingReset(false)}
            >
              {t('sandbox.resetCancel')}
            </button>
          </>
        ) : (
          <button
            type="button"
            disabled={writer.busy}
            className="rounded-md border border-amber-300 bg-white px-2.5 py-0.5 font-medium text-amber-950 shadow-2xs hover:bg-amber-100 disabled:opacity-50"
            onClick={() => setConfirmingReset(true)}
          >
            {t('sandbox.reset')}
          </button>
        )}
        <button
          type="button"
          className="rounded-md border border-amber-300 bg-white px-2.5 py-0.5 font-medium text-amber-950 shadow-2xs hover:bg-amber-100"
          onClick={props.onOpenAdmin}
        >
          {session.isAdmin ? t('sandbox.adminActive') : t('sandbox.adminUnlock')}
        </button>
      </div>
    </div>
  );
}
