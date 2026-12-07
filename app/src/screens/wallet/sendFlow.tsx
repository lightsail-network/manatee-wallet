import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { SendDraft, SendReview, SubmissionTicket } from '../../wallet/types';

/**
 * The send in progress, shared by the form, the review and the status
 * screen. In memory only: after a reload the person starts from the form.
 */
export interface SendFlow {
  draft: SendDraft | null;
  review: SendReview | null;
  result: { kind: 'ticket'; ticket: SubmissionTicket } | { kind: 'new-account-minimum' } | null;
  setDraft: (draft: SendDraft | null) => void;
  setReview: (review: SendReview | null) => void;
  setResult: (result: SendFlow['result']) => void;
  clear: () => void;
}

const SendFlowContext = createContext<SendFlow | null>(null);

export function SendFlowProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<SendDraft | null>(null);
  const [review, setReview] = useState<SendReview | null>(null);
  const [result, setResult] = useState<SendFlow['result']>(null);
  const value = useMemo<SendFlow>(
    () => ({
      draft,
      review,
      result,
      setDraft,
      setReview,
      setResult,
      clear: () => {
        setDraft(null);
        setReview(null);
        setResult(null);
      },
    }),
    [draft, review, result],
  );
  return <SendFlowContext.Provider value={value}>{children}</SendFlowContext.Provider>;
}

export function useSendFlow(): SendFlow {
  const flow = useContext(SendFlowContext);
  if (!flow) throw new Error('useSendFlow outside SendFlowProvider');
  return flow;
}
