// Where the mock must refuse as the real wallet does: a screen that got past it here would do nothing in production.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { PAIRING } from '@manatee/core';
import { xlm } from '../../lib/amount';
import { NATIVE } from '../../lib/assets';
import type { PasskeyAction } from '../types';
import { SAMPLE_ACCOUNT } from './fixtures';
import { MockWalletService, type MockFlags } from './MockWalletService';

const CANCELLED = { ok: false, reason: 'cancelled' };

const signedIn = (flags: Partial<MockFlags> = {}) => new MockWalletService({ speed: 0, setup: { signedIn: true, flags } });

afterEach(() => vi.useRealTimers());

describe('confirming', () => {
  /** Every action confirmed on a button but an add request's, which needs its checks first. */
  async function actions(service: MockWalletService): Promise<[PasskeyAction, () => Promise<{ ok: boolean }>][]> {
    const send = await service.prepareSend({ to: SAMPLE_ACCOUNT, amount: '40' });
    const swap = await service.quoteSwap({ from: NATIVE, to: service.listedAssets()[1]?.id ?? '', amountIn: xlm(500) });
    if (!send.ok || !swap.ok) throw new Error('nothing to confirm');
    const { review } = send;
    const order = { ...swap.offer, minOut: 1n };
    const quote = await service.getTopUpQuote(null);
    const [passkeyId, change] = ['pk-1', 'on'] as const;
    return [
      [{ kind: 'send', review }, () => service.confirmSend(review)],
      [{ kind: 'swap', order }, () => service.confirmSwap(order)],
      [{ kind: 'top-up', quote }, () => service.confirmTopUp(quote)],
      [{ kind: 'rename', passkeyId, name: 'phone' }, () => service.renamePasskey(passkeyId, 'phone')],
      [{ kind: 'remove', passkeyId: 'pk-2' }, () => service.removePasskey('pk-2')],
      [{ kind: 'approve-passkey' }, () => service.approveAdditionalPasskey()],
      [{ kind: 'protection', step: 'step1', passkeyId, change }, () => service.protectionStep('step1', passkeyId, change)],
      [{ kind: 'protection', step: 'step2', passkeyId, change }, () => service.protectionStep('step2', passkeyId, change)],
      [{ kind: 'protection', step: 'undo', passkeyId, change }, () => service.protectionStep('undo', passkeyId, change)],
      [{ kind: 'replace-recovery-code' }, () => service.approveNewRecoveryCode()],
    ];
  }

  it('asks for the passkey only with what was prepared', async () => {
    const service = signedIn();
    const wait = vi.spyOn(service.passkeyPrompt, 'wait');
    for (const [action, confirm] of await actions(service)) {
      expect(await confirm(), action.kind).toEqual(CANCELLED);
      expect(wait, action.kind).not.toHaveBeenCalled();
      service.prepare(action);
      service.passkeyPrompt.autoConfirm(1);
      expect((await confirm()).ok, action.kind).toBe(true);
      wait.mockClear();
    }
  });

  it('refuses another action than the prepared one, and one let go of', async () => {
    const service = signedIn();
    service.passkeyPrompt.autoConfirm(1);
    const prepared = service.prepare({ kind: 'rename', passkeyId: 'pk-2', name: 'phone' });
    expect(await service.renamePasskey('pk-2', 'laptop')).toEqual(CANCELLED);
    expect(await service.renamePasskey('pk-1', 'phone')).toEqual(CANCELLED);
    prepared.release();
    expect(await service.renamePasskey('pk-2', 'phone')).toEqual(CANCELLED);
    prepared.subscribe(() => undefined);
    expect((await service.renamePasskey('pk-2', 'phone')).ok).toBe(true);
  });

  it('one no tap started needs none on the panel, unless the browser refuses it', async () => {
    const service = signedIn();
    const states: unknown[] = [];
    service.passkeyPrompt.subscribe(() => states.push(service.passkeyPrompt.state()));
    service.prepare({ kind: 'approve-passkey' });
    expect((await service.approveAdditionalPasskey({ untapped: true })).ok).toBe(true);
    expect(states).toMatchObject([{ waiting: true, needsTap: false }, { waiting: false }]);

    const refusing = signedIn({ untappedRefused: true });
    refusing.prepare({ kind: 'approve-passkey' });
    expect(await refusing.approveAdditionalPasskey({ untapped: true })).toEqual(CANCELLED);
    refusing.passkeyPrompt.autoConfirm(1);
    expect((await refusing.approveAdditionalPasskey()).ok).toBe(true);
  });

  it('refuses one whose preparation is not ready, until it is', async () => {
    const service = signedIn({ preparationUnavailableOnce: true });
    service.passkeyPrompt.autoConfirm(1);
    const prepared = service.prepare({ kind: 'remove', passkeyId: 'pk-2' });
    expect(await service.removePasskey('pk-2')).toEqual(CANCELLED);
    prepared.retry();
    expect((await service.removePasskey('pk-2')).ok).toBe(true);
  });
});

describe('an add request', () => {
  async function scanned(flags: Partial<MockFlags> = {}) {
    const service = signedIn(flags);
    const code = await service.createPairingCode();
    return { service, code, request: await service.sampleQr('add-request') };
  }

  async function approve(service: MockWalletService, request: string) {
    service.prepare({ kind: 'approve-request', request, name: 'phone' });
    service.passkeyPrompt.autoConfirm(1);
    return service.approveAddRequest(request, 'phone');
  }

  const WRONG_CODE = {
    ok: false,
    reason: 'failed-checks',
    checks: [{ id: 'origin', ok: true }, { id: 'pairing', ok: false }, { id: 'verified', ok: true }],
  };

  it('is approved only after its checks', async () => {
    const { service, code, request } = await scanned();
    expect(await approve(service, request)).toEqual(CANCELLED);
    expect((await service.checkAddRequest(code, request)).ok).toBe(true);
    expect((await approve(service, request)).ok).toBe(true);
  });

  it('fails its check against a code already used', async () => {
    const { service, code, request } = await scanned();
    await service.checkAddRequest(code, request);
    await approve(service, request);
    expect(await service.checkAddRequest(code, request)).toEqual(WRONG_CODE);
  });

  it('fails its check, and its approval, once the code is forgotten', async () => {
    const { service, code, request } = await scanned();
    await service.checkAddRequest(code, request);
    service.forgetPairingCode();
    expect(await service.checkAddRequest(code, request)).toEqual(WRONG_CODE);
    expect(await approve(service, request)).toEqual(CANCELLED);
  });

  it('fails its check, and its approval, once the code is over 10 minutes old', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const { service, code, request } = await scanned();
    vi.setSystemTime(Date.now() + PAIRING.lifetimeMs);
    expect((await service.checkAddRequest(code, request)).ok).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    expect(await service.checkAddRequest(code, request)).toEqual(WRONG_CODE);
    expect(await approve(service, request)).toEqual(CANCELLED);
  });

  it('is not added twice', async () => {
    const { service, code, request } = await scanned({ addRequestAlreadyAdded: true });
    expect(await service.checkAddRequest(code, request)).toEqual({ ok: false, reason: 'already-added' });
  });
});

describe('a submission past its authorisation', () => {
  it('has expired when it is tried again', async () => {
    const service = signedIn({ submissionExpiresOnce: true });
    const send = await service.prepareSend({ to: SAMPLE_ACCOUNT, amount: '40' });
    if (!send.ok) throw new Error('nothing to send');
    service.prepare({ kind: 'send', review: send.review });
    service.passkeyPrompt.autoConfirm(1);
    const signed = await service.confirmSend(send.review);
    if (!signed.ok) throw new Error('not signed');
    expect(await service.waitForSubmission(signed.value)).toEqual({ status: 'no-answer' });
    expect(await service.waitForSubmission(signed.value)).toEqual({ status: 'expired' });
  });
});
