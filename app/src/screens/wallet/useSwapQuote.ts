import { useEffect, useRef, useState } from 'react';
import { useWalletService } from '../../wallet/context';
import { isNetworkUnavailable } from '../../wallet/errors';
import type { SwapQuote, SwapRequest } from '../../wallet/types';

/** A pause in typing this long asks for a quote. */
const TYPING_MS = 400;
/** The review starts from a quote no older than this. */
const STALE_MS = 15_000;

interface Answer {
  /** What was asked: an answer to anything else is not shown. */
  key: string;
  quote: SwapQuote | 'unavailable';
  at: number;
}

export interface SwapQuoting {
  /** Asked for and not answered yet. */
  quoting: boolean;
  /** The answer for what is asked now; null while there is none. */
  quote: SwapQuote | null;
  unavailable: boolean;
  /** After `unavailable`: asks again. */
  retry(): void;
  /** The quote again if it has aged, else as it is. Null when it cannot be had, or when what is asked changed meanwhile. */
  fresh(): Promise<SwapQuote | null>;
}

/** The quote for a swap as the person types it; `request` null: nothing to ask. */
export function useSwapQuote(request: SwapRequest | null): SwapQuoting {
  const service = useWalletService();
  const key = request && `${request.from} ${request.to} ${request.amountIn}`;
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failure, setFailure] = useState<unknown>(null);
  /** The quote on its way: abandoned once another swap is asked for, or the form is left. */
  const asking = useRef<AbortController | null>(null);

  /** Asks now. Null when it is abandoned, or cannot be had. */
  async function ask(what: SwapRequest, about: string): Promise<SwapQuote | null> {
    asking.current?.abort();
    const { signal } = (asking.current = new AbortController());
    let quote: Answer['quote'];
    try {
      quote = await service.quoteSwap(what, signal);
    } catch (error) {
      if (signal.aborted) return null;
      if (!isNetworkUnavailable(error)) throw error;
      quote = 'unavailable';
    }
    if (signal.aborted) return null;
    setAnswer({ key: about, quote, at: Date.now() });
    return quote === 'unavailable' ? null : quote;
  }

  useEffect(() => {
    if (request === null || key === null) return;
    const timer = setTimeout(() => void ask(request, key).catch(setFailure), TYPING_MS);
    return () => {
      clearTimeout(timer);
      asking.current?.abort();
    };
    // The request is compared by its key.
  }, [key, service, attempt]);

  // An unexpected error is re-thrown during render so it is not swallowed.
  if (failure) throw failure;

  const current = answer !== null && answer.key === key ? answer : null;
  return {
    quoting: key !== null && current === null,
    quote: current === null || current.quote === 'unavailable' ? null : current.quote,
    unavailable: current?.quote === 'unavailable',
    retry: () => {
      setAnswer(null);
      setAttempt((n) => n + 1);
    },
    fresh: async () => {
      if (request === null || key === null || current === null || current.quote === 'unavailable') return null;
      return Date.now() - current.at > STALE_MS ? ask(request, key) : current.quote;
    },
  };
}
