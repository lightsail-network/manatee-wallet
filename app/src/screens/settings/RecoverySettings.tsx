import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router';
import { BackLink, Bed, cx, Dive, NetworkProblem, OutIcon, Screen, Title } from '../../design/components';
import { useMessages } from '../../i18n';
import { useSession, useWalletService } from '../../wallet/context';
import { isNetworkUnavailable } from '../../wallet/errors';
import { PATHS, RECOVERY_TOOL_URL } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { PrintCardButton } from '../../app/PrintCardButton';

const RECOVERY_HOST = new URL(RECOVERY_TOOL_URL).hostname;

/**
 * active: the account has its recovery code rule; replacing: a replacement
 * did not finish (the old code may already be gone); missing: no recovery
 * code rule on the account.
 */
type Status = 'active' | 'replacing' | 'missing' | 'unavailable';

/** What the recovery code is and where to use it; replacing it is one step further. */
export function RecoverySettings() {
  const m = useMessages();
  const t = m.recoveryPage;
  const service = useWalletService();
  const session = useSession();
  const [status, setStatus] = useState<Status | null>(null);
  usePage(t.title);

  const load = useCallback(async () => {
    try {
      const pending = await service.getPendingOperation();
      if (pending?.kind === 'replace-recovery-code') return setStatus('replacing');
      setStatus((await service.hasRecoveryRule()) ? 'active' : 'missing');
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      setStatus('unavailable');
    }
  }, [service]);

  useEffect(() => {
    void load();
  }, [load]);

  const line = status === 'active' ? t.works : status === 'replacing' ? t.unfinished : status === 'missing' ? t.missing : ' ';
  const tag = status === 'active' ? t.active : status === 'replacing' ? t.notFinished : status === 'missing' ? t.notSet : null;
  const bold = (label: string) => <b>{label}</b>;

  return (
    <Screen group="settings" wide className="recovery-page">
      <Dive>
        <BackLink to={PATHS.settings} label={m.common.settings} />
      </Dive>
      <Bed>
        <Title>{t.title}</Title>
        <p className="lead">{t.lead}</p>
        <div className="rp-cols">
          <section>
            {status === 'unavailable' ? (
              <NetworkProblem onRetry={() => void load()} />
            ) : (
              <div className="rp-status">
                <p>
                  {t.status}
                  <span>{line}</span>
                </p>
                {tag && <span className={cx('tag', status === 'active' && 'strong')}>{tag}</span>}
              </div>
            )}
            {status !== 'missing' && (
              <>
                <ul className="rp-facts">
                  <li>
                    <span>{t.move(bold)}</span>
                  </li>
                  <li>
                    <span>{t.addPasskey(bold)}</span>
                  </li>
                </ul>
                <p className="rp-tool">
                  {t.useAt(
                    <a href={RECOVERY_TOOL_URL} target="_blank" rel="noopener noreferrer">
                      {RECOVERY_HOST}
                      <OutIcon />
                    </a>,
                  )}
                </p>
                <p className="rp-tool">{t.onlyYou}</p>
                <PrintCardButton address={session.address} />
              </>
            )}
          </section>
          {status !== 'missing' && (
            <section className="rp-replace" aria-labelledby="rp-replace">
              <h2 id="rp-replace">{t.replaceTitle}</h2>
              <p>{t.replaceLead}</p>
              <div className="stack">
                <Link className="btn ghost" to={PATHS.replaceRecovery}>
                  {status === 'replacing' ? t.finishReplacing : t.replaceButton}
                </Link>
              </div>
            </section>
          )}
        </div>
      </Bed>
    </Screen>
  );
}
