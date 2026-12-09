import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { Address, Brand, CopyButton, Screen, Sea, Shore, Title, Trail, Words } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { PrintCardButton } from '../../app/PrintCardButton';
import { usePrintNothing } from '../../app/printCard';
import { canSkipRecoveryWords, SKIP_LABEL } from '../../app/devSkip';
import { useNetworkId } from '../../app/network';

/** What the cover blurs before "Show": shapes of words, none of the code. */
const COVERED: readonly string[] = Array.from({ length: 24 }, (_, i) => '•'.repeat(4 + ((i * 5) % 4)));

/** Step 2 of 4: the 24 words, covered until asked for. No way to skip. */
export function RecoveryCode() {
  const m = useMessages();
  const service = useWalletService();
  const navigate = useNavigate();
  const location = useLocation();
  const dev = useDevState();
  const skippable = canSkipRecoveryWords(useNetworkId());
  const [words, setWords] = useState<readonly string[]>([]);
  const comingBack = (location.state as { shown?: boolean } | null)?.shown === true;
  const [shown, setShown] = useState(comingBack || dev === 'shown');
  const [address, setAddress] = useState<string | null>(null);
  usePage(m.recovery.title);
  usePrintNothing();

  useEffect(() => {
    void service.getCreationAddress().then(setAddress);
  }, [service]);

  // The words reach the page only once "Show" is tapped: until then the cover hides placeholders, not the code.
  useEffect(() => {
    if (shown) void service.getRecoveryCode().then(setWords);
  }, [service, shown]);

  return (
    <Screen group="onboarding">
      <Shore>
        <Brand />
        <Trail step={2} />
      </Shore>
      <Sea>
        <Title>{m.recovery.title}</Title>
        <p className="lead">{m.recovery.lead}</p>

        <div className={shown ? undefined : 'cover'}>
          <Words words={shown ? words : COVERED} label={m.recovery.listLabel} hidden={!shown} />
          {!shown && (
            <div className="reveal">
              <button className="btn" type="button" onClick={() => setShown(true)}>
                {m.recovery.show}
              </button>
              <p>{m.recovery.noOneLooking}</p>
            </div>
          )}
        </div>
        <div className="wordbar">
          {shown && <CopyButton text={words.join(' ')} label={m.recovery.copyWords} />}
          {address && <PrintCardButton address={address} />}
        </div>

        {address && (
          <section className="section keep-addr">
            <h2>{m.ready.writeItDown}</h2>
            <Address value={address} />
            <CopyButton text={address} label={m.common.copyWalletAddress} />
          </section>
        )}

        <div className="stack">
          <button
            className="btn"
            type="button"
            aria-disabled={!shown}
            onClick={() => {
              if (shown) navigate(PATHS.verify);
            }}
          >
            {m.recovery.saved}
          </button>
          {skippable && (
            <button className="btn quiet" type="button" onClick={() => navigate(PATHS.verify, { state: { fillWords: true } })}>
              {SKIP_LABEL}
            </button>
          )}
        </div>
      </Sea>
    </Screen>
  );
}
