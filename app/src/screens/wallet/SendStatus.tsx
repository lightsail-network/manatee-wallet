import { useState } from 'react';
import { Link, Navigate } from 'react-router';
import { shortAddress } from '../../lib/address';
import { toInputValue } from '../../lib/amount';
import { Brand, Checklist, NetworkProblem, Screen, Sea, Shore } from '../../design/components';
import { useFormatXlm, useMessages } from '../../i18n';
import type { RelayStep } from '../../wallet/types';
import { PATHS } from '../../app/paths';
import { usePage } from '../../app/usePage';
import { BackHome, NotConfirmed, Receipt, Result } from './Result';
import { useSendFlow } from './sendFlow';
import { useBalances } from './useBalances';
import { useSubmission } from './useSubmission';
import { NATIVE } from '../../lib/assets';
import { matchContact, MAX_CONTACTS } from '../../lib/contacts';
import { ContactSheet } from '../contacts/ContactSheet';
import { useContacts } from '../contacts/useContacts';

/** Sending, then sent, or one of the ways it can fail. */
export function SendStatus() {
  const m = useMessages();
  const fmt = useFormatXlm();
  const flow = useSendFlow();
  const signed = flow.result?.kind === 'ticket' && flow.result.ticket.kind === 'send' ? flow.result.ticket : null;
  const [step, setStep] = useState<RelayStep>(signed?.addAsset ? 'add' : 'wallet');
  const { ticket, state, missing, retry } = useSubmission('send', flow, setStep);
  const phase = state.status === 'failed' && state.atRelay ? 'at-relay' : state.status;
  const { list: contacts, save: saveContacts } = useContacts();
  const [saving, setSaving] = useState(false);
  const [savedAs, setSavedAs] = useState('');
  const titles = {
    loading: m.status.sending,
    waiting: m.status.sending,
    confirmed: m.status.sent,
    'no-answer': m.status.notConfirmed,
    expired: m.status.notSent,
    failed: m.status.notSent,
    'at-relay': m.status.notSent,
    'new-account-minimum': m.status.notSent,
    unavailable: m.status.sending,
  };
  usePage(titles[phase], phase);

  if (missing || (!ticket && phase !== 'loading' && !flow.review)) return <Navigate to={PATHS.send} replace />;

  const to = ticket ? ticket.to : (flow.review?.to ?? '');
  const amount = ticket ? BigInt(ticket.amount) : (flow.review?.amount ?? 0n);
  // Tickets of XLM sends carry no asset.
  const asset = ticket ? (ticket.asset ?? null) : flow.review && flow.review.asset.id !== NATIVE ? flow.review.asset : null;
  const code = asset?.code ?? m.common.xlm;
  const relay = ticket ? ticket.relay : flow.review?.relay;
  const steps = relay && (
    <Checklist items={[
      ...(ticket?.addAsset ? [{
        key: 'add', label: m.relay.addStep(code), state: step === 'add' ? 'now' as const : 'done' as const,
      }] : []),
      { key: 'wallet', label: m.status.toRelay, state: step === 'add' ? 'todo' : step === 'wallet' ? 'now' : 'done' },
      { key: 'payment', label: m.status.fromRelay(shortAddress(to)), state: phase === 'at-relay' ? 'failed' : step === 'payment' ? 'now' : 'todo' },
    ]} />
  );
  const what = m.status.what(fmt(amount), code, shortAddress(to));
  // Sent to an address not saved yet, with room for one more: one link to save it as it was sent.
  const sentTo = { address: to, relay: !!relay, memo: relay?.memo ?? '' };
  const canSave = !!to && contacts !== null && contacts.length < MAX_CONTACTS && matchContact(contacts, sentTo) === null;
  // Changing the amount starts from the same form, also after a reload.
  const changeDraft = () => {
    if (!flow.draft && to) flow.setDraft({ to, ...(relay ? { relay } : {}), amount: toInputValue(amount), ...(asset ? { asset: asset.id } : {}) });
  };

  return (
    <Screen group="wallet">
      <Shore>
        <Brand />
      </Shore>
      <Sea>
        <div aria-live="polite">
          {phase === 'unavailable' && <NetworkProblem onRetry={retry} />}

          {phase === 'waiting' && (
            <Result mark="wait" title={m.status.sending} what={what}>
              {steps}
            </Result>
          )}

          {phase === 'at-relay' && (
            <Result mark="bad" title={m.status.notSent} what={what}>
              {steps}
              <RelayReturn amount={fmt(amount)} code={code} />
              <div className="stack">
                <BackHome />
              </div>
            </Result>
          )}

          {state.status === 'confirmed' && (
            <Result mark="done" title={m.status.sent} what={what}>
              <Receipt outcome={state} />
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
                <BackHome />
              </div>
            </Result>
          )}

          {(phase === 'new-account-minimum' || phase === 'expired' || phase === 'failed') && (
            <Result mark="bad" title={m.status.notSent} what={what} lead={phase === 'expired' ? m.status.expired : phase === 'failed' ? m.common.refused : m.status.newAccount(shortAddress(to))}>
              <div className="stack">
                <Link className="btn" to={PATHS.send} onClick={changeDraft}>
                  {m.status.changeAmount}
                </Link>
                <BackHome quiet />
              </div>
            </Result>
          )}

          {phase === 'no-answer' && <NotConfirmed what={what} lead={m.status.noAnswer} onRetry={retry} />}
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
