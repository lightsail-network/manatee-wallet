import { afterEach, describe, expect, it, vi } from 'vitest';
import { Preparations, type Built } from './preparations';
import { NetworkUnavailable } from '../errors';

const FEE_SHORT: Built = { kind: 'fee-short' };

afterEach(() => vi.useRealTimers());

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
}

describe('preparations', () => {
  it('tells a network that cannot be reached from a build that is refused', async () => {
    const preparations = new Preparations(async () => 1);
    const offline = preparations.handle('a', () => Promise.reject(new NetworkUnavailable()));
    const refused = preparations.handle('b', () => Promise.reject(new Error('the contract said no')));
    const stop = [offline.subscribe(() => undefined), refused.subscribe(() => undefined)];
    await settle();
    expect(offline.state()).toBe('unavailable');
    expect(refused.state()).toBe('refused');
    stop.forEach((s) => s());
    preparations.reset();
  });

  it('throws away a build that started before it was spent, and builds again', async () => {
    const preparations = new Preparations(async () => 1);
    let calls = 0;
    let finishFirst: (b: Built) => void = () => undefined;
    const handle = preparations.handle('k', () => {
      calls += 1;
      return calls === 1 ? new Promise<Built>((resolve) => (finishFirst = resolve)) : Promise.resolve(FEE_SHORT);
    });
    const stop = handle.subscribe(() => undefined);
    // The build under way no longer counts: a new session (or endpoint) began.
    preparations.reset();
    finishFirst({ kind: 'fee-short' });
    await settle();
    expect(calls).toBe(2);
    expect(handle.state()).toBe('fee-short');
    stop();
    preparations.reset();
  });
});
