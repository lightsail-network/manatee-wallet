import { createContext, useContext, useMemo, useState, type ReactNode } from 'react';
import type { SubmissionTicket } from '../../wallet/types';

/**
 * What is being filled in and signed, shared by its form, its review and its
 * status screen. In memory only: after a reload the person starts from the form.
 */
export interface Flow<Draft, Review, NotSent extends string> {
  /** The form as filled in. */
  draft: Draft | null;
  review: Review | null;
  /** What was signed and is followed by its ticket, or why nothing was sent. */
  result: { kind: 'ticket'; ticket: SubmissionTicket } | { kind: NotSent } | null;
  setDraft: (draft: Draft | null) => void;
  setReview: (review: Review | null) => void;
  setResult: (result: Flow<Draft, Review, NotSent>['result']) => void;
  clear: () => void;
}

/** One kind of flow: the provider that holds it, and the hook that reads it. */
export function createFlow<Draft, Review, NotSent extends string>(name: string) {
  type ThisFlow = Flow<Draft, Review, NotSent>;
  const FlowContext = createContext<ThisFlow | null>(null);

  function FlowProvider({ children }: { children: ReactNode }) {
    const [draft, setDraft] = useState<Draft | null>(null);
    const [review, setReview] = useState<Review | null>(null);
    const [result, setResult] = useState<ThisFlow['result']>(null);
    const value = useMemo<ThisFlow>(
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
    return <FlowContext.Provider value={value}>{children}</FlowContext.Provider>;
  }

  function useFlow(): ThisFlow {
    const flow = useContext(FlowContext);
    if (!flow) throw new Error(`the ${name} flow is used outside its provider`);
    return flow;
  }

  return { FlowProvider, useFlow };
}
