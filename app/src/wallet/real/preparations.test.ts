import type { UnsignedCall } from '@manatee/chain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshness, Preparations, type Built } from './preparations';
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

  /** Builds a call for `validFor` ledgers from the ledger `now` gives, counting. */
  function calls(now: () => number, validFor?: number) {
    const count = { builds: 0 };
    const build = async (): Promise<Built> => {
      count.builds += 1;
      return { kind: 'call', unsigned: { recordedAt: now(), expiresAt: now() + (validFor ?? 120) } as UnsignedCall, rule: {} as never, label: 'x', ...(validFor === undefined ? {} : { validFor }) };
    };
    return { count, build };
  }

  it('leaves the tap most of a short call’s time, and a call of 120 ledgers as it was', () => {
    expect(freshness(120)).toEqual({ readyAbove: 15, refreshBelow: 60 });
    expect(freshness(24)).toEqual({ readyAbove: 18, refreshBelow: 21 });
  });

  it.each([
    { validFor: undefined, kept: 1060, renewed: 1061, offered: 1105, late: 1106 },
    { validFor: 24, kept: 1003, renewed: 1004, offered: 1006, late: 1007 },
  ])('keeps to that for a call of $validFor ledgers', async ({ validFor, kept, renewed, offered, late }) => {
    vi.useFakeTimers();
    let ledger = 1000;
    const { count, build } = calls(() => ledger, validFor);
    const preparations = new Preparations(async () => ledger);
    const stop = preparations.handle('k', build).subscribe(() => undefined);
    const at = async (next: number) => {
      ledger = next;
      await vi.advanceTimersByTimeAsync(5_000);
    };
    await at(kept);
    expect(count.builds).toBe(1);
    // From here no new one gets through: how long is the first offered?
    const never = new Promise<Built>(() => undefined);
    preparations.handle('k', () => ((count.builds += 1), never));
    await at(renewed);
    expect(count.builds).toBe(2);
    expect(preparations.ready('k')).not.toBeNull();
    preparations['latest'] = offered;
    expect(preparations.ready('k')).not.toBeNull();
    preparations['latest'] = late;
    expect(preparations.ready('k')).toBeNull();
    stop();
    preparations.reset();
  });

  it('goes by the ledger a call was recorded at, not by when it expires, for how fresh the others are', async () => {
    vi.useFakeTimers();
    const preparations = new Preparations(async () => 1000);
    // The first replaces a call that expires later than it would by itself.
    const stops = [1100, 1024].map((expiresAt) =>
      preparations
        .handle(`until ${expiresAt}`, async () => ({ kind: 'call', unsigned: { recordedAt: 1000, expiresAt } as UnsignedCall, rule: {} as never, label: 'x', validFor: 24 }))
        .subscribe(() => undefined),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(preparations.ready('until 1100')).not.toBeNull();
    expect(preparations.ready('until 1024')).not.toBeNull();
    stops.forEach((stop) => stop());
    preparations.reset();
  });

  it('prepares again for whoever comes to watch what was spent while nobody did', async () => {
    vi.useFakeTimers();
    const { count, build } = calls(() => 1000);
    const preparations = new Preparations(async () => 1000);
    preparations.handle('k', build).subscribe(() => undefined)();
    await vi.advanceTimersByTimeAsync(0);
    preparations.spent('k');
    const handle = preparations.handle('k', build);
    const stop = handle.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.state()).toBe('ready');
    expect(count.builds).toBe(2);
    stop();
    preparations.reset();
  });

  it('prepares a ready call again when asked to, still offering it', async () => {
    vi.useFakeTimers();
    let ledger = 1000;
    const { count, build } = calls(() => ledger, 24);
    const preparations = new Preparations(async () => ledger);
    const handle = preparations.handle('k', build);
    const states: string[] = [];
    const stop = handle.subscribe(() => states.push(handle.state()));
    await vi.advanceTimersByTimeAsync(0);
    ledger = 1002;
    handle.refresh();
    expect(handle.state()).toBe('ready');
    await vi.advanceTimersByTimeAsync(0);
    expect(count.builds).toBe(2);
    expect(states).not.toContain('preparing');
    expect(preparations.ready('k')).toMatchObject({ unsigned: { expiresAt: 1026 } });
    stop();
    preparations.reset();
  });
});
