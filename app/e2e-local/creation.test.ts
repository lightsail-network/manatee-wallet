// Creation interrupted: a reload while waiting for XLM, and a creation
// started on another device whose XLM is moved out.

import { readClassicAccount } from '@manatee/chain';
import { beforeAll, describe, expect, it } from 'vitest';
import { CountingPasskeys, Device, Exchange, XLM, cfg, taps, typedBack } from './kit';

let exchange: Exchange;
beforeAll(async () => {
  exchange = await Exchange.open();
});

async function startCreation(device: Device): Promise<string> {
  expect(await device.tap((service) => service.createPasskey())).toEqual({ ok: true });
  expect(await device.service.confirmNewPasskey()).toEqual({ ok: true });
  const words = await device.service.getRecoveryCode();
  const positions = await device.service.getRecoveryCheckPositions();
  // Nothing typed, or only some of the asked words, never passes.
  expect(await device.service.checkRecoveryCode({ kind: 'words', entries: [] })).toMatchObject({ ok: false, reason: 'empty' });
  const [first, ...rest] = positions;
  expect(await device.service.checkRecoveryCode({ kind: 'words', entries: [{ position: first ?? 1, value: words[(first ?? 1) - 1] ?? '' }] })).toMatchObject({
    ok: false,
    reason: 'empty',
    position: rest[0],
  });
  expect(await device.service.getRecoveryCode()).toEqual(words);
  expect(await device.service.checkRecoveryCode(await typedBack(device.service, words))).toEqual({ ok: true });
  expect(positions).toHaveLength(3);
  const status = await device.service.getActivation();
  return status.feeAccount;
}

describe('an interrupted creation', () => {
  it('continues after a reload while waiting for XLM, with one sign-in and no recovery code', async () => {
    const passkeys = new CountingPasskeys('desk');
    const desk = new Device(passkeys);
    const feeAccount = await startCreation(desk);

    const service = desk.reload();
    expect(await service.getCreation()).toEqual({ stage: 'resume' });
    const before = passkeys.ceremonies;
    expect(await desk.tap((service) => service.signIn({ credential: 'pending-creation' }))).toEqual({ kind: 'unfinished', feeAccount, received: 0n, minimum: 5n * XLM });
    expect(passkeys.ceremonies - before).toBe(1);
    expect(await service.getCreation()).toEqual({ stage: 'activate' });

    await exchange.pay(feeAccount, 7n * XLM, true);
    expect(await service.getActivation()).toMatchObject({ state: 'arrived', received: 7n * XLM });
    expect(await service.runSetup(() => undefined)).toEqual({ ok: true });
    expect(passkeys.ceremonies - before).toBe(1);
    expect(await service.getSession()).toMatchObject({ feeAccount, passkey: { name: 'manatee#01' } });
    expect((await service.getBalances()).wallet).toBeGreaterThan(3n * XLM);
  });

  it('continues setup after a reload part way through it', async () => {
    const passkeys = new CountingPasskeys('desk 2');
    const desk = new Device(passkeys);
    const feeAccount = await startCreation(desk);
    await exchange.pay(feeAccount, 5n * XLM, true);
    expect(await desk.service.getActivation()).toMatchObject({ state: 'arrived' });
    // The page reloads once the account is deployed; the old page stops at its next write.
    const old = desk.service;
    let reloaded: Promise<void> | null = null;
    const stopped = old.runSetup((step) => {
      if (step === 'check') reloaded ??= Promise.resolve().then(() => void desk.reload());
    }).catch(() => undefined);
    await stopped;
    const service = desk.service;
    expect(service).not.toBe(old);
    expect(await service.getCreation()).toEqual({ stage: 'resume' });
    expect(await desk.tap((service) => service.signIn({ credential: 'pending-creation' }))).toMatchObject({ kind: 'unfinished', feeAccount });
    await service.getActivation();
    const steps: string[] = [];
    expect(await service.runSetup((s) => steps.push(s))).toEqual({ ok: true });
    expect(steps[0]).not.toBe('account');
    expect(await service.getSession()).toMatchObject({ feeAccount });
  });

  it('on another device, moves the XLM out of a creation that cannot finish there', async () => {
    const passkeys = new CountingPasskeys('started elsewhere');
    const first = new Device(passkeys);
    const feeAccount = await startCreation(first);
    await exchange.pay(feeAccount, 6n * XLM, true);

    // The same synced passkey on a device without the creation's records.
    const other = new Device(passkeys);
    const outcome = await other.tap((service) => service.signIn());
    expect(outcome).toEqual({ kind: 'other-device', feeAccount, waiting: 6n * XLM, movable: 5n * XLM - 100n });
    expect(await other.service.moveOutUnfinished('not an address')).toEqual({ ok: false, reason: 'not-an-account' });
    // Not back into the fee account itself.
    expect(await other.service.moveOutUnfinished(feeAccount)).toEqual({ ok: false, reason: 'not-an-account' });
    const before = await readClassicAccount(cfg, exchange.address);
    // Pasted with spaces and a line break, as people do.
    const pasted = `${exchange.address.slice(0, 20)} ${exchange.address.slice(20, 40)}\n${exchange.address.slice(40)}`;
    expect(await other.service.moveOutUnfinished(pasted)).toEqual({ ok: true });
    const after = await readClassicAccount(cfg, exchange.address);
    if (before.state !== 'live' || after.state !== 'live') throw new Error('exchange missing');
    expect(after.value.balance - before.value.balance).toBe(5n * XLM - 100n);
  });

  it('moves it out when the network asks more than the minimum fee, leaving that fee aside', async () => {
    const passkeys = new CountingPasskeys('started elsewhere, busy network');
    const feeAccount = await startCreation(new Device(passkeys));
    await exchange.pay(feeAccount, 6n * XLM, true);
    // A busy network: recent inclusion fees of 20,000 stroops.
    const busy = 20_000n;
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as { id?: unknown; method?: string }) : null;
      if (body?.method === 'getFeeStats') {
        const d = { p50: String(busy), p70: String(busy), p90: String(busy), max: String(busy) };
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { sorobanInclusionFee: d, inclusionFee: d, latestLedger: 1 } }), { headers: { 'content-type': 'application/json' } });
      }
      return realFetch(input, init);
    }) as typeof fetch;
    try {
      const other = new Device(passkeys);
      expect(await other.tap((service) => service.signIn())).toEqual({ kind: 'other-device', feeAccount, waiting: 6n * XLM, movable: 5n * XLM - busy });
      const before = await readClassicAccount(cfg, exchange.address);
      expect(await other.service.moveOutUnfinished(exchange.address)).toEqual({ ok: true });
      const after = await readClassicAccount(cfg, exchange.address);
      if (before.state !== 'live' || after.state !== 'live') throw new Error('exchange missing');
      expect(after.value.balance - before.value.balance).toBe(5n * XLM - busy);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it('started every passkey prompt as the direct answer to a tap', () => {
    expect(taps.violations).toEqual([]);
  });
});
