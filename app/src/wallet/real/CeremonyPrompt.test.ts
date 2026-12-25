import { describe, expect, it } from 'vitest';
import { CeremonyPrompt } from './CeremonyPrompt';

type Result = { ok: true; value: string } | { ok: false; reason: 'cancelled' };

describe('the ceremony prompt', () => {
  it("starts an 'auto' ceremony straight away, without a tap", async () => {
    const prompt = new CeremonyPrompt();
    let untapped = false;
    const done = prompt.run<Result>('auto', () => {
      untapped = prompt.startingWithoutTap;
      return Promise.resolve({ ok: true, value: 'signed' });
    });
    expect(prompt.state()).toEqual({ waiting: true, needsTap: false });
    expect(await done).toEqual({ ok: true, value: 'signed' });
    expect(untapped).toBe(true);
    expect(prompt.state()).toEqual({ waiting: false });
  });

  it('waits for a tap on the panel when the browser refuses one started without a tap', async () => {
    const prompt = new CeremonyPrompt();
    const calls: boolean[] = [];
    const done = prompt.run<Result>('auto', () => {
      calls.push(prompt.startingWithoutTap);
      return Promise.resolve(calls.length === 1 ? { ok: false, reason: 'cancelled' } : { ok: true, value: 'signed' });
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(prompt.state()).toEqual({ waiting: true, needsTap: true });
    prompt.activate();
    expect(await done).toEqual({ ok: true, value: 'signed' });
    expect(calls).toEqual([true, false]);
  });

  it('says what it is for as long as it waits, also once refused without a tap, and nothing after', async () => {
    const prompt = new CeremonyPrompt();
    const what = { kind: 'confirm', passkey: 'new', name: 'manatee#03' } as const;
    let calls = 0;
    const done = prompt.run<Result>('auto', () => Promise.resolve((calls += 1) === 1 ? { ok: false, reason: 'cancelled' } : { ok: true, value: 'signed' }), undefined, what);
    expect(prompt.state()).toEqual({ waiting: true, needsTap: false, what });
    await Promise.resolve();
    await Promise.resolve();
    expect(prompt.state()).toEqual({ waiting: true, needsTap: true, what });
    prompt.activate();
    expect(prompt.state()).toEqual({ waiting: true, needsTap: false, what });
    await done;
    expect(prompt.state()).toEqual({ waiting: false });
  });

  it("starts a 'try' ceremony straight away too, and ends it when refused, with no tap to wait for", async () => {
    const prompt = new CeremonyPrompt();
    const states: unknown[] = [];
    prompt.subscribe(() => states.push(prompt.state()));
    let untapped = false;
    const done = prompt.run<Result>('try', () => {
      untapped = prompt.startingWithoutTap;
      return Promise.resolve({ ok: false, reason: 'cancelled' });
    });
    expect(untapped).toBe(true);
    expect(prompt.startingWithoutTap).toBe(false);
    expect(await done).toEqual({ ok: false, reason: 'cancelled' });
    expect(states).toEqual([{ waiting: true, needsTap: false }, { waiting: false }]);
  });

  it('gives up when the tapped ceremony is refused too', async () => {
    const prompt = new CeremonyPrompt();
    const done = prompt.run<Result>('auto', () => Promise.resolve({ ok: false, reason: 'cancelled' }));
    await Promise.resolve();
    await Promise.resolve();
    prompt.activate();
    expect(await done).toEqual({ ok: false, reason: 'cancelled' });
  });

  it('ends a refused ceremony waiting for its tap on Cancel', async () => {
    const prompt = new CeremonyPrompt();
    const done = prompt.run<Result>('auto', () => Promise.resolve({ ok: false, reason: 'cancelled' }));
    await Promise.resolve();
    await Promise.resolve();
    prompt.cancel();
    expect(await done).toBe('cancelled');
  });

  it("does not wait for a tap after the wallet's own cancel", async () => {
    const prompt = new CeremonyPrompt();
    const done = prompt.run<Result>('auto', (signal) => new Promise((resolve) => signal.addEventListener('abort', () => resolve({ ok: false, reason: 'cancelled' }))));
    prompt.cancel();
    expect(await done).toBe('cancelled');
    expect(prompt.state()).toEqual({ waiting: false });
  });
});

describe('a ceremony that ends after its cancel', () => {
  it('hands what it made to the late handler instead of losing it', async () => {
    const prompt = new CeremonyPrompt();
    let finish: (value: Result) => void = () => undefined;
    const late: Result[] = [];
    const done = prompt.run<Result>('now', () => new Promise((resolve) => (finish = resolve)), (value) => late.push(value));
    prompt.cancel();
    expect(await done).toBe('cancelled');
    finish({ ok: true, value: 'made anyway' });
    await Promise.resolve();
    await Promise.resolve();
    expect(late).toEqual([{ ok: true, value: 'made anyway' }]);
  });
});
