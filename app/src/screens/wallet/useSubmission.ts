import { useEffect, useRef, useState } from 'react';
import { useWalletService } from '../../wallet/context';
import { isNetworkUnavailable } from '../../wallet/errors';
import type { RelayProgress, SubmissionOutcome, TicketOf } from '../../wallet/types';
import { useOnce } from '../../app/useOnce';
import type { Flow } from './flow';

/** What a status screen needs of its flow. */
interface Followed<NotSent extends string> {
  result: Flow<unknown, unknown, NotSent>['result'];
  setDraft: (draft: null) => void;
  setReview: (review: null) => void;
}

/**
 * How a submission ended, or why nothing was sent. Until then: `loading`
 * while the stored one is looked up, `waiting` while the network has it, and
 * `unavailable` when the network could not be reached.
 */
export type SubmissionState<NotSent extends string> = SubmissionOutcome | { status: 'loading' | 'waiting' | 'unavailable' | NotSent };

export interface Submission<K extends 'send' | 'swap', NotSent extends string> {
  /** Null while it is looked up, and when nothing was sent. */
  ticket: TicketOf<K> | null;
  state: SubmissionState<NotSent>;
  /** After a reload: there is none to follow. */
  missing: boolean;
  /** Sends the same signed transaction again. */
  retry(): void;
}

/**
 * Follows what the review signed. Works from the ticket alone, so after a
 * reload it picks up the stored submission.
 */
export function useSubmission<K extends 'send' | 'swap', NotSent extends string>(kind: K, flow: Followed<NotSent>, progress?: RelayProgress): Submission<K, NotSent> {
  const service = useWalletService();
  const { result } = flow;
  const sent = result !== null && 'ticket' in result;
  // A flow's ticket is always of its own kind.
  const [ticket, setTicket] = useState(sent ? (result.ticket as TicketOf<K>) : null);
  const [state, setState] = useState<SubmissionState<NotSent>>({ status: result === null ? 'loading' : sent ? 'waiting' : result.kind });
  const [attempt, setAttempt] = useState(0);
  const [missing, setMissing] = useState(false);

  // After a reload there is nothing in memory: the stored submission says what it was.
  useOnce(() => {
    // Sent: the form and its review are done with; Back finds an empty form.
    if (sent) {
      flow.setReview(null);
      flow.setDraft(null);
    }
    if (result) return;
    void service.getPendingSubmission(kind).then((stored) => {
      if (stored) {
        setTicket(stored);
        setState({ status: 'waiting' });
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
      pending.current = { key, promise: attempt === 0 ? service.waitForSubmission(ticket, progress) : service.resubmit(ticket, progress) };
    }
    let active = true;
    pending.current.promise.then(
      (outcome) => active && setState(outcome),
      (error: unknown) => {
        if (active && isNetworkUnavailable(error)) setState({ status: 'unavailable' });
        else if (active) throw error;
      },
    );
    return () => {
      active = false;
    };
  }, [ticket, attempt, service]);

  const retry = () => {
    setState({ status: 'waiting' });
    setAttempt((n) => n + 1);
  };
  return { ticket, state, missing, retry };
}
