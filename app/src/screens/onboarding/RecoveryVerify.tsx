import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { BackLink, Screen, Sea, Shore, Title, Trail } from '../../design/components';
import { useMessages } from '../../i18n';
import { useWalletService, useWalletState } from '../../wallet/context';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { useDevState } from '../../app/devState';
import { usePrintNothing } from '../../app/printCard';
import { canSkipRecoveryWords } from '../../app/devSkip';
import { useNetworkId } from '../../app/network';

/** Step 2 of 4, continued: type three asked words back. No pasting the whole code: that would pass without anything written down. */
export function RecoveryVerify() {
  const m = useMessages();
  const service = useWalletService();
  const { refresh } = useWalletState();
  const navigate = useNavigate();
  const dev = useDevState();
  const location = useLocation();
  const fillWords = canSkipRecoveryWords(useNetworkId()) && (location.state as { fillWords?: boolean } | null)?.fillWords === true;
  const [positions, setPositions] = useState<readonly number[]>([]);
  const [values, setValues] = useState<Record<number, string>>({});
  const [invalid, setInvalid] = useState<number[]>([]);
  const [error, setError] = useState('');
  const inputs = useRef(new Map<number, HTMLInputElement>());
  usePage(m.verify.title);
  // Three words typed back: printing gives a blank page.
  usePrintNothing();

  useEffect(() => {
    void service.getRecoveryCheckPositions().then(setPositions);
  }, [service]);

  // Development: open with a wrong word typed.
  useEffect(() => {
    if (dev === 'wrong' && positions.length) {
      const typed = Object.fromEntries(positions.map((p, i) => [p, i === 1 ? 'pillow' : '']));
      void service.getRecoveryCode().then((words) => {
        for (const p of positions) if (typed[p] === '') typed[p] = words[p - 1] ?? '';
        setValues(typed);
        void submitWords(typed, false);
      });
    }
  }, [dev, positions, service]); // submitWords is stable enough for a dev-only effect

  // Development, skipping the words: type the asked ones in and check them, through the same path as typing.
  useEffect(() => {
    if (!fillWords || !positions.length) return;
    void service.getRecoveryCode().then((words) => {
      const typed = Object.fromEntries(positions.map((p) => [p, words[p - 1] ?? '']));
      setValues(typed);
      void submitWords(typed, false);
    });
  }, [fillWords, positions, service]); // submitWords is stable enough for a dev-only effect

  async function done() {
    await refresh(() => navigate(PATHS.activate));
  }

  const [checking, setChecking] = useState(false);
  async function submitWords(typed: Record<number, string>, focus = true) {
    // Not before the asked positions are known, and once at a time.
    if (checking || positions.length === 0) return;
    setChecking(true);
    const result = await service
      .checkRecoveryCode({ kind: 'words', entries: positions.map((position) => ({ position, value: typed[position] ?? '' })) })
      .finally(() => setChecking(false));
    if (result.ok) return done();
    if (result.reason === 'count') return;
    setInvalid(result.invalid);
    setError(result.reason === 'empty' ? m.verify.typeWord(result.position) : m.verify.wordWrong(result.position));
    if (focus) inputs.current.get(result.position)?.focus();
  }

  function checkWords(event: FormEvent) {
    event.preventDefault();
    void submitWords(values);
  }

  return (
    <Screen group="onboarding">
      <Shore>
        <BackLink to={PATHS.recoveryCode} />
        <Trail step={2} />
      </Shore>
      <Sea className="verify">
        <Title>{m.verify.title}</Title>

        <form noValidate onSubmit={checkWords}>
          <p className="lead">{m.verify.typeThree}</p>
          <div className="picks">
            {positions.map((position) => (
              <div className="field" key={position}>
                <label htmlFor={`w${position}`}>{m.verify.word(position)}</label>
                <input
                  ref={(el) => {
                    if (el) inputs.current.set(position, el);
                    else inputs.current.delete(position);
                  }}
                  className="input"
                  id={`w${position}`}
                  autoComplete="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  aria-invalid={invalid.includes(position) || undefined}
                  aria-describedby={error ? 'verify-error' : undefined}
                  value={values[position] ?? ''}
                  onChange={(e) => setValues({ ...values, [position]: e.target.value })}
                />
              </div>
            ))}
          </div>
          {error && (
            <p className="error" id="verify-error" role="alert">
              {error}
            </p>
          )}
          <div className="stack">
            <button className="btn" type="submit" aria-disabled={checking || positions.length === 0 || undefined}>
              {m.verify.checkWords}
            </button>
          </div>
        </form>

        <p className="hint show-again">
          <Link to={PATHS.recoveryCode} state={{ shown: true }}>
            {m.verify.showAgain}
          </Link>
        </p>
      </Sea>
    </Screen>
  );
}
