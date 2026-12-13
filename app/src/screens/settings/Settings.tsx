import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { shortAddress } from '../../lib/address';
import { BackLink, Bed, ChevronRight, Dive, InfoButton, MoreLink, NetworkProblem, Screen, Switch, Title } from '../../design/components';
import { useFormatXlm, useI18n } from '../../i18n';
import { useSession, useWalletService, useWalletState } from '../../wallet/context';
import type { AccountRule, CustomRule, NetworkSettings, PasskeyInfo, PendingOperation, ProtectionChange, RemoveStep } from '../../wallet/types';
import { isNetworkUnavailable } from '../../wallet/errors';
import { useOnce } from '../../app/useOnce';
import { GITHUB_URL, PATHS } from '../../app/paths';
import { buildCommit } from '../../app/build';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { useBalances } from '../wallet/useBalances';
import { algorithmLabel, LevelTag, levelLabel, overallProtection, passkeysOf } from './levels';
import { RenameSheet } from './sheets/RenameSheet';
import { RemoveSheet } from './sheets/RemoveSheet';
import { SelfSheet } from './sheets/SelfSheet';
import { LanguageSheet } from './sheets/LanguageSheet';

type OpenSheet =
  | { kind: 'rename'; passkey: PasskeyInfo }
  | { kind: 'remove'; passkey: PasskeyInfo }
  | { kind: 'self'; passkey: PasskeyInfo }
  | { kind: 'language' }
  | null;

/** The commit this build was made from, for the footnote; null in local and development builds. */
const build = buildCommit();

export function Settings() {
  const { messages: m } = useI18n();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const session = useSession();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const dev = useDevState();
  const [rules, setRules] = useState<AccountRule[] | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const [resumeRemove, setResumeRemove] = useState<{ name: string; operation: PendingOperation<RemoveStep> } | null>(null);
  /** A post-quantum switch stopped after step 1: its passkey's switch goes on to step 2. */
  const [halfway, setHalfway] = useState<{ passkeyId: string; change: ProtectionChange } | null>(null);
  const { read, value: balances, retry: retryBalances } = useBalances();
  const [network, setNetwork] = useState<NetworkSettings | null>(null);
  const [sheet, setSheet] = useState<OpenSheet>(null);
  const [status, setStatus] = useState('');
  /** The one explanation shown: 'overall', or a passkey's id for its post-quantum protection. */
  const [info, setInfo] = useState<string | null>(null);
  const toggleInfo = (key: string) => setInfo((open) => (open === key ? null : key));
  usePage(m.settings.title);

  const load = useCallback(async (): Promise<PasskeyInfo[] | null> => {
    try {
      const [list, n] = await Promise.all([service.listRules(), service.getNetwork()]);
      setUnavailable(false);
      setRules(list);
      setNetwork(n);
      return passkeysOf(list);
    } catch (error) {
      if (!isNetworkUnavailable(error)) throw error;
      setUnavailable(true);
      return null;
    }
  }, [service]);

  function reload() {
    retryBalances();
    void load();
  }

  // A removal that did not finish (also after a reload) opens on its steps.
  useOnce(() => {
    void service.getPendingOperation().then((pending) => {
      if (pending?.kind === 'remove-passkey') setResumeRemove({ name: pending.name, operation: pending.operation });
      if (pending?.kind === 'protection') setHalfway({ passkeyId: pending.passkeyId, change: pending.change });
    });
  });

  useEffect(() => {
    void load().then((list) => {
      if (!list) return;
      // Development: ?state=rename|remove|self|language opens that sheet.
      const inUse = list.find((p) => p.inUse);
      const other = list.find((p) => !p.inUse);
      if ((dev === 'rename' || dev === 'rename-wait') && inUse) setSheet({ kind: 'rename', passkey: inUse });
      if ((dev === 'remove' || dev === 'remove-wait') && other) setSheet({ kind: 'remove', passkey: other });
      if (dev === 'self' && inUse) setSheet({ kind: 'self', passkey: inUse });
      if (dev === 'language') setSheet({ kind: 'language' });
      if (dev === 'info') setInfo('overall');
    });
  }, [load, dev]);

  const passkeys = rules ? passkeysOf(rules) : null;
  const custom = rules ? rules.filter((r): r is CustomRule => r.kind === 'custom') : [];
  const overall = rules ? overallProtection(rules) : 'standard';
  const rpcUrl = network ? (network.current.mode === 'custom' ? network.current.url : network.defaultUrl) : '';

  return (
    <Screen group="settings" wide>
      <Dive>
        <BackLink to={PATHS.home} label={m.common.home} />
      </Dive>
      <Bed>
        <Title>{m.settings.title}</Title>

        {unavailable || read.state === 'unavailable' ? (
          <NetworkProblem onRetry={reload} />
        ) : (
        <div className="split">
          <div className="col-keys">
            <div className="overall">
              <p>{m.settings.overall}</p>
              <span className="level">
                <LevelTag level={overall} label={levelLabel(m, overall)} />
                <InfoButton label={m.settings.aboutOverall} controls="overall-info" open={info === 'overall'} onToggle={() => toggleInfo('overall')} />
              </span>
            </div>
            <p className="note info-text" id="overall-info" hidden={info !== 'overall'}>
              {m.settings.overallInfo}
            </p>

            <section className="section" aria-labelledby="keys">
              <h2 id="keys">{m.settings.passkeys}</h2>
              {passkeys?.map((passkey) => (
                <div className="card" key={passkey.id}>
                  <div className="head">
                    <p>
                      <span className="name">{passkey.name}</span>
                      <span className="alg">{algorithmLabel(passkey)}</span>
                      {passkey.inUse && <span className="here">{m.settings.inUse}</span>}
                    </p>
                    <LevelTag level={passkey.protection} label={levelLabel(m, passkey.protection)} />
                  </div>
                  <div className="opt">
                    <p>
                      {m.settings.pq}
                      <InfoButton label={m.settings.aboutPq} controls={`pq-info-${passkey.id}`} open={info === passkey.id} onToggle={() => toggleInfo(passkey.id)} />
                    </p>
                    {/* An ML-DSA passkey is post-quantum by itself: nothing to switch. */}
                    {passkey.key === 'p256' && (
                      <Switch
                        checked={passkey.protection === 'post-quantum'}
                        label={m.settings.pqFor(passkey.name)}
                        onPress={() =>
                          halfway?.passkeyId === passkey.id
                            ? navigate(PATHS.protection(passkey.id, halfway.change), { state: { step1Done: true } })
                            : navigate(PATHS.protection(passkey.id, passkey.protection === 'post-quantum' ? 'off' : 'on'))
                        }
                      />
                    )}
                  </div>
                  <p className="note info-text" id={`pq-info-${passkey.id}`} hidden={info !== passkey.id}>
                    {passkey.key === 'p256' ? m.settings.pqInfo : m.settings.nativeInfo}
                  </p>
                  <div className="acts">
                    <button className="link" type="button" aria-haspopup="dialog" onClick={() => setSheet({ kind: 'rename', passkey })}>
                      {m.settings.rename}
                    </button>
                    <button
                      className="link"
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => setSheet({ kind: passkey.inUse ? 'self' : 'remove', passkey })}
                    >
                      {m.settings.remove}
                    </button>
                  </div>
                </div>
              ))}

              {custom.map((rule) => (
                <div className="card" key={rule.id}>
                  <div className="head">
                    <p>
                      <span className="name">{rule.name}</span>
                    </p>
                    <LevelTag level="custom" label={m.common.custom} />
                  </div>
                </div>
              ))}

              <p className="status" role="status">
                {status}
              </p>

              <div className="stack">
                <button className="btn ghost" type="button" onClick={() => navigate(PATHS.addPasskey)}>
                  {m.settings.addPasskey}
                </button>
              </div>
            </section>
          </div>

          <div className="col-more">
            <section className="section" aria-labelledby="recovery">
              <h2 id="recovery">{m.settings.recovery}</h2>
              <div className="pair">
                <b>{m.settings.words}</b>
              </div>
              <p className="note">{m.settings.recoveryNote}</p>
              <div className="stack">
                <button className="btn ghost" type="button" onClick={() => navigate(PATHS.replaceRecovery)}>
                  {m.settings.replace}
                </button>
              </div>
            </section>

            <section className="section" aria-labelledby="other">
              <h2 id="other">{m.settings.other}</h2>
              <MoreLink className="first" to={PATHS.feeAccount}>
                <span className="what">
                  {m.settings.feeAccount}
                  <span className="value">{balances ? m.settings.feeValue(shortAddress(session.feeAccount), fmt(balances.fee)) : ' '}</span>
                </span>
              </MoreLink>
              <MoreLink to={PATHS.network}>
                <span className="what">
                  {m.settings.network}
                  <span className="value">{rpcUrl.replace(/^https:\/\//, '')}</span>
                </span>
              </MoreLink>
              <button className="more" type="button" aria-haspopup="dialog" onClick={() => setSheet({ kind: 'language' })}>
                <span className="what">
                  {m.settings.language}
                  <span className="value">{m.languageName}</span>
                </span>
                <ChevronRight />
              </button>
            </section>

            <p className="foot">
              {m.settings.foot((label) => <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer">{label}</a>)}
              {build && (
                <>
                  <br />
                  {m.settings.build((label) => <a href={build.url} target="_blank" rel="noopener noreferrer">{label}</a>, build.short)}
                </>
              )}
            </p>
          </div>
        </div>
        )}
      </Bed>

      {passkeys && (
        <>
          <RenameSheet
            passkey={sheet?.kind === 'rename' ? sheet.passkey : null}
            autoStart={dev === 'rename-wait'}
            onClose={() => setSheet(null)}
            onDone={(name) => {
              setSheet(null);
              setStatus(m.settings.nameSaved(name));
              reload();
              // Home shows the passkey in use by name: read it again.
              void refresh();
            }}
          />
          <RemoveSheet
            resume={resumeRemove}
            passkey={sheet?.kind === 'remove' ? sheet.passkey : null}
            autoStart={dev === 'remove-wait'}
            onClose={() => {
              setSheet(null);
              setResumeRemove(null);
              reload();
            }}
            onDone={(name) => {
              setSheet(null);
              setResumeRemove(null);
              setStatus(m.settings.removed(name));
              reload();
            }}
          />
          <SelfSheet
            passkey={sheet?.kind === 'self' ? sheet.passkey : null}
            other={passkeys.find((p) => !p.inUse) ?? null}
            onClose={() => setSheet(null)}
          />
          <LanguageSheet open={sheet?.kind === 'language'} onClose={() => setSheet(null)} />
        </>
      )}
    </Screen>
  );
}
