import { useState, type FormEvent } from 'react';
import type { SessionInfo } from '../../shared/index.js';
import { describeError, loginAdmin, type Writer } from '../api.js';
import { t } from '../i18n/index.js';
import { PanelFrame } from './DeployPanel.js';

export function AdminPanel(props: {
  session: SessionInfo;
  writer: Writer;
  onWorkspaceReplaced: () => void;
  onClose: () => void;
}) {
  const { session, writer } = props;
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);
  const [confirmCanonicalReset, setConfirmCanonicalReset] = useState(false);
  const [canonicalResetDone, setCanonicalResetDone] = useState(false);

  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) {
      setLoginError(t('adminPanel.passwordRequired'));
      return;
    }
    setSubmitting(true);
    setLoginError(null);
    try {
      await loginAdmin(password);
      setPassword('');
      await writer.refreshAll();
    } catch (err) {
      setLoginError(describeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleLogout = async () => {
    setCanonicalResetDone(false);
    setConfirmCanonicalReset(false);
    try {
      await writer.write({ method: 'POST', url: '/api/admin/logout' });
    } catch {
      // writer.error surfaces the alert banner.
    }
  };

  const handleResetSandbox = async () => {
    setCanonicalResetDone(false);
    try {
      await writer.write({ method: 'POST', url: '/api/sandbox/reset', replacesIds: true });
      props.onWorkspaceReplaced();
    } catch {
      // writer.error surfaces the alert banner.
    }
  };

  const handleResetCanonical = async () => {
    try {
      await writer.write({
        method: 'POST',
        url: '/api/admin/reset-canonical',
        replacesIds: true,
      });
      setConfirmCanonicalReset(false);
      setCanonicalResetDone(true);
      props.onWorkspaceReplaced();
    } catch {
      // writer.error surfaces the alert banner.
    }
  };

  return (
    <PanelFrame title={t('adminPanel.title')} onClose={props.onClose}>
      {!session.isAdmin ? (
        <form className="space-y-3" onSubmit={(e) => void handleLogin(e)}>
          <p className="text-xs text-slate-600">{t('adminPanel.intro')}</p>

          <label className="block text-xs text-slate-700">
            {t('adminPanel.password')}
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                if (loginError) setLoginError(null);
              }}
              className="mt-1 block w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-sm text-slate-900"
            />
          </label>

          {loginError && (
            <p role="alert" className="rounded border border-red-200 bg-red-50 px-2.5 py-1.5 text-xs text-red-800">
              {loginError}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting || writer.busy}
            className="w-full rounded bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {submitting ? t('adminPanel.unlocking') : t('adminPanel.unlock')}
          </button>
        </form>
      ) : (
        <div className="space-y-4">
          <div className="space-y-2 rounded border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-950">
            <p className="font-semibold">{t('adminPanel.unlockedBadge')}</p>
            <p>
              {session.mode === 'canonical'
                ? t('adminPanel.targetCanonical')
                : t('adminPanel.targetSandbox')}
            </p>
            {session.mode === 'sandbox' && (
              <button
                type="button"
                disabled={writer.busy}
                className="rounded border border-emerald-400 bg-white px-2.5 py-1 text-xs font-medium text-emerald-950 hover:bg-emerald-100 disabled:opacity-50"
                onClick={() => void handleResetSandbox()}
              >
                {t('adminPanel.resetSandbox')}
              </button>
            )}
          </div>

          <div className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3 text-xs">
            <h3 className="font-semibold text-slate-900">{t('adminPanel.resetCanonicalHeading')}</h3>
            <p className="text-slate-600">{t('adminPanel.resetCanonicalHint')}</p>
            {confirmCanonicalReset ? (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={writer.busy}
                  className="rounded bg-red-700 px-2.5 py-1 font-medium text-white hover:bg-red-800 disabled:opacity-50"
                  onClick={() => void handleResetCanonical()}
                >
                  {t('adminPanel.resetCanonicalConfirm')}
                </button>
                <button
                  type="button"
                  disabled={writer.busy}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1 text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                  onClick={() => setConfirmCanonicalReset(false)}
                >
                  {t('adminPanel.cancel')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={writer.busy}
                className="rounded border border-red-300 bg-white px-2.5 py-1 font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                onClick={() => {
                  setCanonicalResetDone(false);
                  setConfirmCanonicalReset(true);
                }}
              >
                {t('adminPanel.resetCanonical')}
              </button>
            )}
            {canonicalResetDone && (
              <p role="status" className="text-emerald-800">
                {t('adminPanel.resetCanonicalDone')}
              </p>
            )}
          </div>

          <button
            type="button"
            disabled={writer.busy}
            className="w-full rounded border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-50"
            onClick={() => void handleLogout()}
          >
            {t('adminPanel.lock')}
          </button>
        </div>
      )}
    </PanelFrame>
  );
}
