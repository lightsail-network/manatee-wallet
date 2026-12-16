import { useEffect, useRef, useState } from 'react';
import { Link, Navigate } from 'react-router';
import { shortAddress } from '../../lib/address';
import { Brand, Checklist, NetworkProblem, ResultMark, Screen, Sea, Shore, Title } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import { useWalletService } from '../../wallet/context';
import { isNetworkUnavailable } from '../../wallet/errors';
import type { RelayStep, SubmissionOutcome, SubmissionTicket } from '../../wallet/types';
import { explorerTx, PATHS } from '../../app/paths';
import { useNetworkId } from '../../app/network';
import { usePage } from '../../app/usePage';
import { useOnce } from '../../app/useOnce';
import { useSendFlow } from './sendFlow';
import { useBalances } from './useBalances';
import { NATIVE } from '../../lib/assets';
import { matchContact, MAX_CONTACTS } from '../../lib/contacts';
import { ContactSheet } from '../contacts/ContactSheet';
import { useContacts } from '../contacts/useContacts';

type Phase =
  | { kind: 'loading' }
  | { kind: 'sending' }
  | { kind: 'sent'; outcome: Extract<SubmissionOutcome, { status: 'confirmed' }> }
  | { kind: 'no-answer' }
  | { kind: 'expired' }
  | { kind: 'failed' }
  | { kind: 'at-relay' }
  | { kind: 'not-found' }
  | { kind: 'unavailable' };

/**
 * Sending, then sent, or one of the ways it can fail. Works from the ticket
 * alone, so after a reload it picks up the stored submission.
 */
export function SendStatus() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const service = useWalletService();
  const flow = useSendFlow();
  const network = useNetworkId();
  const [ticket, setTicket] = useState<SubmissionTicket | null>(flow.result?.kind === 'ticket' ? flow.result.ticket : null);
  const [phase, setPhase] = useState<Phase>(flow.result?.kind === 'new-account-minimum' ? { kind: 'not-found' } : flow.result ? { kind: 'sending' } : { kind: 'loading' });
  const [step, setStep] = useState<RelayStep>(ticket?.kind === 'send' && ticket.addAsset ? 'add' : 'wallet');
  const [attempt, setAttempt] = useState(0);
  const [missing, setMissing] = useState(false);
  const { list: contacts, save: saveContacts } = useContacts();
  const [saving, setSaving] = useState(false);
  const [savedAs, setSavedAs] = useState('');
  const titles = {
    loading: m.status.sending,
    sending: m.status.sending,
    sent: m.status.sent,
    'no-answer': m.status.notConfirmed,
    expired: m.status.notSent,
    failed: m.status.notSent,
    'at-relay': m.status.notSent,
    'not-found': m.status.notSent,
    unavailable: m.status.sending,
  };
  usePage(titles[phase.kind], phase.kind);

  // After a reload there is no send in memory: the stored submission says what it was.
  useOnce(() => {
    // Sent: the form and its review are done with; Back finds an empty form.
    if (flow.result?.kind === 'ticket') {
      flow.setReview(null);
      flow.setDraft(null);
    }
    if (flow.result) return;
    void service.getPendingSubmission().then((stored) => {
      if (stored?.kind === 'send') {
        setTicket(stored);
        setPhase({ kind: 'sending' });
      } else {
        setMissing(true);
      }
    });
  });

  // One wait per attempt, kept across StrictMode's double effects.
  const pending = useRef<{ key: string; promise: Promise<SubmissionOutcome> } | null>(null);
  useEffect(() => {
    if (!ticket) return;
    const key = `${ticket.hash}:${attempt}`;
    if (pending.current?.key !== key) {
      pending.current = { key, promise: attempt === 0 ? service.waitForSubmission(ticket, setStep) : service.resubmit(ticket, setStep) };
    }
    let active = true;
    pending.current.promise.then(
      (outcome) => {
        if (!active) return;
        if (outcome.status === 'confirmed') setPhase({ kind: 'sent', outcome });
        else if (outcome.status === 'failed' && outcome.atRelay) setPhase({ kind: 'at-relay' });
        else setPhase({ kind: outcome.status });
      },
      (error: unknown) => {
        if (active && isNetworkUnavailable(error)) setPhase({ kind: 'unavailable' });
        else if (active) throw error;
      },
    );
    return () => {
      active = false;
    };
  }, [ticket, attempt, service]);

  if (missing || (!ticket && phase.kind !== 'loading' && !flow.review)) return <Navigate to={PATHS.send} replace />;

  const to = ticket?.kind === 'send' ? ticket.to : (flow.review?.to ?? '');
  const amount = ticket?.kind === 'send' ? BigInt(ticket.amount) : (flow.review?.amount ?? 0n);
  // Tickets of XLM sends carry no asset.
  const asset = ticket?.kind === 'send' ? (ticket.asset ?? null) : flow.review && flow.review.asset.id !== NATIVE ? flow.review.asset : null;
  const code = asset?.code ?? m.common.xlm;
  const relay = ticket?.kind === 'send' ? ticket.relay : flow.review?.relay;
  const steps = relay && (
    <Checklist items={[
      ...(ticket?.kind === 'send' && ticket.addAsset ? [{
        key: 'add', label: m.relay.addStep(code), state: step === 'add' ? 'now' as const : 'done' as const,
      }] : []),
      { key: 'wallet', label: m.status.toRelay, state: step === 'add' ? 'todo' : step === 'wallet' ? 'now' : 'done' },
      { key: 'payment', label: m.status.fromRelay(shortAddress(to)), state: phase.kind === 'at-relay' ? 'failed' : step === 'payment' ? 'now' : 'todo' },
    ]} />
  );
  const what = m.status.what(fmt(amount), code, shortAddress(to));
  // Sent to an address not saved yet, with room for one more: one link to save it as it was sent.
  const sentTo = { address: to, relay: !!relay, memo: relay?.memo ?? '' };
  const canSave = !!to && contacts !== null && contacts.length < MAX_CONTACTS && matchContact(contacts, sentTo) === null;
  const tryAgain = () => {
    setPhase({ kind: 'sending' });
    setAttempt((n) => n + 1);
  };
  // Changing the amount starts from the same form, also after a reload.
  const changeDraft = () => {
    if (!flow.draft && to) flow.setDraft({ to, ...(relay ? { relay } : {}), amount: fmt(amount, { group: '' }), ...(asset ? { asset: asset.id } : {}) });
  };

  return (
    <Screen group="wallet">
      <Shore>
        <Brand />
      </Shore>
      <Sea>
        <div aria-live="polite">
          {phase.kind === 'unavailable' && <NetworkProblem onRetry={tryAgain} />}

          {phase.kind === 'sending' && (
            <section className="result">
              <ResultMark kind="wait" />
              <Title>{m.status.sending}</Title>
              <p className="what">{what}</p>
              {steps}
            </section>
          )}

          {phase.kind === 'at-relay' && (
            <section className="result">
              <ResultMark kind="bad" />
              <Title>{m.status.notSent}</Title>
              <p className="what">{what}</p>
              {steps}
              <RelayReturn amount={fmt(amount)} code={code} />
              <div className="stack">
                <Link className="btn" to={PATHS.home}>{m.common.backToHome}</Link>
              </div>
            </section>
          )}

          {phase.kind === 'sent' && (
            <section className="result">
              <ResultMark kind="done" />
              <Title>{m.status.sent}</Title>
              <p className="what">{what}</p>
              <dl className="kv">
                <dt>{m.review.networkFee}</dt>
                <dd>{m.common.amountXlm(fmt(phase.outcome.fee))}</dd>
              </dl>
              {explorerTx(network, phase.outcome.hash) !== null && (
                <a className="explorer" href={explorerTx(network, phase.outcome.hash) ?? undefined} target="_blank" rel="noopener noreferrer">
                  {m.status.explorer}
                </a>
              )}
              {savedAs ? (
                <p className="hint saved-as-done" role="status">
                  {m.contacts.savedAs(savedAs)}
                </p>
              ) : (
                canSave && (
                  <p className="save-address">
                    <button className="link" type="button" aria-haspopup="dialog" onClick={() => setSaving(true)}>
                      {m.contacts.saveAddress}
                    </button>
                  </p>
                )
              )}
              <div className="stack">
                <Link className="btn" to={PATHS.home}>
                  {m.common.backToHome}
                </Link>
              </div>
            </section>
          )}

          {(phase.kind === 'not-found' || phase.kind === 'expired' || phase.kind === 'failed') && (
            <section className="result">
              <ResultMark kind="bad" />
              <Title>{m.status.notSent}</Title>
              <p className="what">{what}</p>
              <p className="lead">{phase.kind === 'expired' ? m.status.expired : phase.kind === 'failed' ? m.common.refused : m.status.newAccount(shortAddress(to))}</p>
              <div className="stack">
                <Link className="btn" to={PATHS.send} onClick={changeDraft}>
                  {m.status.changeAmount}
                </Link>
                <Link className="btn ghost" to={PATHS.home}>
                  {m.common.backToHome}
                </Link>
              </div>
            </section>
          )}

          {phase.kind === 'no-answer' && (
            <section className="result">
              <ResultMark kind="bad" />
              <Title>{m.status.notConfirmed}</Title>
              <p className="what">{what}</p>
              <p className="lead">{m.status.noAnswer}</p>
              <div className="stack">
                <button className="btn" type="button" onClick={tryAgain}>
                  {m.common.tryAgain}
                </button>
                <Link className="btn ghost" to={PATHS.home}>
                  {m.common.backToHome}
                </Link>
              </div>
            </section>
          )}
        </div>
      </Sea>

      {contacts && (
        <ContactSheet
          open={saving}
          title={m.contacts.saveAddress}
          start={{ name: '', ...sentTo }}
          contacts={contacts}
          onClose={() => setSaving(false)}
          onSave={async (contact) => {
            const saved = await saveContacts([...contacts, contact]);
            if (saved) {
              setSaving(false);
              setSavedAs(contact.name);
            }
            return saved;
          }}
        />
      )}
    </Screen>
  );
}

/** Keep the return running even if the person stays on this result. */
function RelayReturn({ amount, code }: { amount: string; code: string }) {
  const m = useMessages();
  useBalances({ live: true });
  return <p className="lead">{m.status.atRelay(amount, code)}</p>;
}
