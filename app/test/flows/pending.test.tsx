import { describe, expect, it } from 'vitest';
import { act, screen, waitFor } from '@testing-library/react';
import { xlm } from '../../src/lib/amount';
import { NATIVE } from '../../src/lib/assets';
import { SAMPLE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import type { MockWalletService } from '../../src/wallet/mock/MockWalletService';
import { click, heading, history, renderApp } from '../renderApp';

const SEND = 'Not confirmed yet40.00\u00a0XLM to GDXK…T2LMTry again';
const SWAP = 'Not confirmed yet500.00 XLM for USDCTry again';
const notices = () => [...document.querySelectorAll('.notice.warn')].map((n) => n.textContent);
const goTo = (path: string) => act(() => void history.navigate?.(path));

const SIGN = {
  async send(service: MockWalletService) {
    const prepared = await service.prepareSend({ to: SAMPLE_ACCOUNT, amount: '40' });
    if (!prepared.ok) return;
    service.prepare({ kind: 'send', review: prepared.review });
    await service.confirmSend(prepared.review);
  },
  async swap(service: MockWalletService) {
    const usdc = service.listedAssets().find((a) => a.code === 'USDC');
    const quote = await service.quoteSwap({ from: NATIVE, to: usdc?.id ?? '', amountIn: xlm(500) });
    if (!quote.ok) return;
    const order = { ...quote.offer, minOut: 1n };
    service.prepare({ kind: 'swap', order });
    await service.confirmSwap(order);
  },
};

describe.each([['send', 'swap'], ['swap', 'send']] as const)('a send and a swap both unanswered, the %s signed first', (first, second) => {
  /** The app at another screen, with both signed since it was loaded. */
  async function start() {
    const { service } = renderApp('/receive', { signedIn: true, assets: { USDC: xlm(250) } });
    await heading('Receive');
    service.passkeyPrompt.autoConfirm(2);
    for (const kind of [first, second]) await SIGN[kind](service);
    return service;
  }

  it('the wallet gives each by its kind, and the first without one', async () => {
    const service = await start();
    expect((await service.getPendingSubmission())?.kind).toBe(first);
    expect((await service.getPendingSubmission('send'))?.kind).toBe('send');
    expect((await service.getPendingSubmission('swap'))?.kind).toBe('swap');
    expect(await service.getPendingSubmission('top-up')).toBeNull();
  });

  it('home shows both, the send above', async () => {
    await start();
    goTo('/home');
    await heading('Balance');
    await waitFor(() => expect(notices()).toEqual([SEND, SWAP]));
  });

  it('neither form takes a new one: each shows its own, and leads to its status', async () => {
    const service = await start();
    goTo('/swap');
    await heading('Swap');
    await waitFor(() => expect(notices()).toEqual([SWAP]));
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    goTo('/send');
    await heading('Send XLM');
    await waitFor(() => expect(notices()).toEqual([SEND]));
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    await click('Try again', 'link');
    await heading('Sent');
    // Settled: the swap is the only one left.
    expect(await service.getPendingSubmission('send')).toBeNull();
    goTo('/swap');
    await click('Try again', 'link');
    await heading('Swapped');
    expect(await service.getPendingSubmission()).toBeNull();
  });
});
