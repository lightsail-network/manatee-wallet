import type { UnsignedCall } from '@manatee/chain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { freshness, Preparations, type Built } from './preparations';
import { NetworkUnavailable } from '../errors';

const COST = { fee: 60_800_000n, locks: 0n, feeBalance: 20_000_000n };
const FEE_SHORT: Built = { kind: 'fee-short', cost: COST };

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
    finishFirst(FEE_SHORT);
    await settle();
    expect(calls).toBe(2);
    expect(handle.state()).toBe('fee-short');
    expect(handle.cost?.()).toEqual(COST);
    stop();
    preparations.reset();
  });

  /** Builds a call for `validFor` ledgers from the ledger `now` gives, counting. */
  function calls(now: () => number, validFor?: number) {
    const count = { builds: 0, fail: null as Error | null };
    const build = async (): Promise<Built> => {
      count.builds += 1;
      if (count.fail) throw count.fail;
      return { kind: 'call', unsigned: { recordedAt: now(), expiresAt: now() + (validFor ?? 120) } as UnsignedCall, cost: COST, rule: {} as never, label: 'x', ...(validFor === undefined ? {} : { validFor }) };
    };
    return { count, build };
  }

  it('leaves the tap most of a short call’s time, and a call of 120 ledgers as it was', () => {
    expect(freshness(120)).toEqual({ readyAbove: 15, refreshBelow: 60, short: false });
    expect(freshness(24)).toEqual({ readyAbove: 18, refreshBelow: 21, short: true });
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
        .handle(`until ${expiresAt}`, async () => ({ kind: 'call', unsigned: { recordedAt: 1000, expiresAt } as UnsignedCall, cost: COST, rule: {} as never, label: 'x', validFor: 24 }))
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

  it.each([
    { once: undefined, builds: 2, state: 'ready' },
    { once: true as const, builds: 1, state: 'preparing' },
  ])('once it is spent, prepares again for who still watches unless it was wanted once only (once: $once)', async ({ once, builds, state }) => {
    vi.useFakeTimers();
    const { count, build } = calls(() => 1000);
    const preparations = new Preparations(async () => 1000);
    const handle = preparations.handle('k', async () => ({ ...(await build()), ...(once ? { once } : {}) }) as Built);
    const stop = handle.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    preparations.spent('k');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count.builds).toBe(builds);
    expect(handle.state()).toBe(state);
    expect(preparations.ready('k') === null).toBe(once === true);
    // No longer valid for another reason: prepared again either way.
    preparations.invalidate(() => true);
    await vi.advanceTimersByTimeAsync(0);
    expect(handle.state()).toBe('ready');
    stop();
    preparations.reset();
  });

  it('prepares a ready call again when asked to, still offering it, but not while the passkey is asked for', async () => {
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
    // Eight ledgers pass at the prompt: nothing is recorded meanwhile, and it is once the prompt is given up.
    const done = preparations.asking('k');
    ledger = 1010;
    handle.refresh();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(count.builds).toBe(2);
    done(false);
    expect(handle.state()).toBe('preparing');
    await vi.advanceTimersByTimeAsync(0);
    expect(count.builds).toBe(3);
    expect(handle.state()).toBe('ready');
    stop();
    preparations.reset();
  });

  describe('while the page is hidden', () => {
    function page() {
      let visibility: DocumentVisibilityState = 'visible';
      vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visibility);
      return (next: DocumentVisibilityState) => {
        visibility = next;
        document.dispatchEvent(new Event('visibilitychange'));
      };
    }

    it('asks nothing for a short call, and offers it again only once it is checked', async () => {
      vi.useFakeTimers();
      const turn = page();
      let ledger = 1000;
      const { count, build } = calls(() => ledger, 24);
      let answer: (() => void) | null = null;
      const latest = vi.fn(() => new Promise<number>((resolve) => { answer = () => resolve(ledger); }));
      const preparations = new Preparations(latest);
      const handle = preparations.handle('k', build);
      const states: string[] = [];
      const stop = handle.subscribe(() => states.push(handle.state()));
      await vi.advanceTimersByTimeAsync(0);
      turn('hidden');
      await vi.advanceTimersByTimeAsync(60_000);
      expect([latest.mock.calls.length, count.builds]).toEqual([0, 1]);

      // Back soon: the same one is offered again.
      ledger = 1002;
      turn('visible');
      expect([handle.state(), preparations.ready('k')]).toEqual(['preparing', null]);
      answer!();
      await vi.advanceTimersByTimeAsync(0);
      expect(handle.state()).toBe('ready');
      expect(preparations.ready('k')).toMatchObject({ unsigned: { recordedAt: 1000 } });
      expect(states).toEqual(['ready', 'preparing', 'ready']);
      expect([latest.mock.calls.length, count.builds]).toEqual([1, 1]);

      // Back late: another is prepared, and the old one is never offered.
      turn('hidden');
      ledger = 1012;
      turn('visible');
      answer!();
      await vi.advanceTimersByTimeAsync(0);
      expect(preparations.ready('k')).toMatchObject({ unsigned: { recordedAt: 1012 } });
      expect(count.builds).toBe(2);
      stop();
      preparations.reset();
    });

    it('keeps a call of 120 ledgers fresh, and on offer when the page is back', async () => {
      vi.useFakeTimers();
      const turn = page();
      let ledger = 1000;
      const { count, build } = calls(() => ledger);
      const preparations = new Preparations(async () => ledger);
      const handle = preparations.handle('k', build);
      const stop = handle.subscribe(() => undefined);
      await vi.advanceTimersByTimeAsync(0);
      turn('hidden');
      ledger = 1061;
      await vi.advanceTimersByTimeAsync(5_000);
      expect(count.builds).toBe(2);
      turn('visible');
      expect(handle.state()).toBe('ready');
      expect(preparations.ready('k')).toMatchObject({ unsigned: { recordedAt: 1061 } });
      stop();
      preparations.reset();
    });
  });

  it.each([
    { validFor: 24, state: 'ready' },
    { validFor: undefined, state: 'unavailable' },
  ])('after a new try that finds no network, a call of $validFor ledgers is $state', async ({ validFor, state }) => {
    vi.useFakeTimers();
    let ledger = 1000;
    const { count, build } = calls(() => ledger, validFor);
    const preparations = new Preparations(async () => ledger);
    const handle = preparations.handle('k', build);
    const stop = handle.subscribe(() => undefined);
    await vi.advanceTimersByTimeAsync(0);
    count.fail = new NetworkUnavailable();
    ledger = validFor === undefined ? 1061 : 1004;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(count.builds).toBe(2);
    expect(handle.state()).toBe(state);
    // Not past the time it is good for.
    ledger = 1110;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(handle.state()).toBe('unavailable');
    stop();
    preparations.reset();
  });
});
