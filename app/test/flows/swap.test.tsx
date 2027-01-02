import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { xlm } from '../../src/lib/amount';
import { SWAP_VENUES } from '../../src/lib/swapVenues';
import type { SwapQuote } from '../../src/wallet/types';
import { changeQuotes, fakePreparation } from '../fakes';
import { chooseAsset, click, heading, history, renderApp, tapPasskey } from '../renderApp';

const HOLDING = { signedIn: true, assets: { USDC: xlm(250), AQUA: xlm(18_400) } } as const;
const PROBLEM = 'Could not reach the network.';

const pay = () => screen.getByRole('textbox', { name: 'You pay' }) as HTMLInputElement;
const type = (amount: string) => fireEvent.change(pay(), { target: { value: amount } });
const pill = (side: 'You pay' | 'You receive', code: string) => screen.getByRole('button', { name: `${side} ${code}` });
const review = () => screen.getByRole('button', { name: 'Review' });

/** Opens one side's sheet and chooses an asset. */
const choose = (side: 'You pay' | 'You receive', now: string, code: string) => chooseAsset(`${side} ${now}`, side, code);

/** From the form to the review, with a quote. */
async function toReview(amount = '500') {
  await heading('Swap');
  await screen.findByText('Available 1,284.50');
  type(amount);
  await screen.findByText('57.4313');
  await click('Review');
  await heading('You are swapping');
}

/** Enough USDC to get well below the market price of an asset with little in its pools. */
const RICH = { signedIn: true, assets: { USDC: xlm(1520) } } as const;

/** To the review of USDC for BLND. */
async function toBlendReview(amount: string, quote: string) {
  await screen.findByText('Available 1,284.50');
  await choose('You pay', 'XLM', 'USDC');
  await choose('You receive', 'XLM', 'BLND');
  type(amount);
  await screen.findByText(quote);
  await click('Review');
  await heading('You are swapping');
}

const amounts = () => [...document.querySelectorAll('.review-amount')].map((p) => p.textContent);
/** The review's rows, by label. */
const rows = () => Object.fromEntries([...document.querySelectorAll('.kv dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

describe('where assets can be swapped', () => {
  it('home has a third button, to the swap form', async () => {
    renderApp('/home', HOLDING);
    await heading('Balance');
    expect([...document.querySelectorAll('.actions a')].map((a) => a.textContent)).toEqual(['Send', 'Receive', 'Swap']);
    await click('Swap', 'link');
    await heading('Swap');
  });

  it('elsewhere home has two, and the swap screens lead home', async () => {
    renderApp('/home', HOLDING, 'en', undefined, 'local');
    await heading('Balance');
    expect([...document.querySelectorAll('.actions a')].map((a) => a.textContent)).toEqual(['Send', 'Receive']);
    expect(document.querySelector('.actions')?.className).toBe('actions');
    for (const path of ['/swap', '/swap/review', '/swap/status']) {
      act(() => void history.navigate?.(path));
      await heading('Balance');
    }
  });
});

describe('the swap form', () => {
  it('starts with XLM for the first listed asset, and quotes what is typed', async () => {
    const { service } = renderApp('/swap', HOLDING);
    const quote = vi.spyOn(service, 'quoteSwap');
    await heading('Swap');
    await screen.findByText('Available 1,284.50');
    expect(pay().value).toBe('');
    expect(pill('You pay', 'XLM')).toBeTruthy();
    expect(pill('You receive', 'USDC')).toBeTruthy();
    // Typed in one go: asked once, for the last of it, with nothing to review meanwhile.
    for (const text of ['5', '50', '500']) type(text);
    expect(document.querySelector('.side.get .bubbles')).toBeTruthy();
    expect(review().getAttribute('aria-disabled')).toBe('true');
    expect(await screen.findByText('57.4313')).toBeTruthy();
    expect(screen.getByText('1 XLM ≈ 0.11486 USDC')).toBeTruthy();
    expect(quote.mock.calls.map(([request]) => request.amountIn)).toEqual([xlm(500)]);
    expect(review().hasAttribute('aria-disabled')).toBe(false);
  });

  it('abandons a quote for an amount no longer there, and one still on its way when the form is left', async () => {
    const { service } = renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    let answer!: (quote: SwapQuote) => void;
    const slow = vi.spyOn(service, 'quoteSwap').mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
    type('1');
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(1));
    const abandoned = (call: number) => slow.mock.calls[call]?.[1]?.aborted;
    expect(abandoned(0)).toBe(false);
    type('500');
    expect(abandoned(0)).toBe(true);
    await screen.findByText('57.4313');
    // An answer that comes all the same is not shown.
    await act(async () => answer({ ok: false, reason: 'cannot-swap' }));
    expect(screen.getByText('57.4313')).toBeTruthy();
    expect(document.querySelector('.error')).toBeNull();
    expect(abandoned(1)).toBe(false);
    slow.mockImplementationOnce((_, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))));
    type('400');
    await waitFor(() => expect(slow).toHaveBeenCalledTimes(3));
    await click('Home', 'link');
    await heading('Balance');
    expect(abandoned(2)).toBe(true);
  });

  it('says on tap that the amount is missing, and at once that it is over the balance', async () => {
    renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    expect(document.querySelector('.error')).toBeNull();
    fireEvent.click(review());
    expect(await screen.findByText('Enter how much XLM to swap.')).toBeTruthy();
    expect(document.activeElement).toBe(pay());
    type('2000');
    expect(screen.getByText('That is more than you have. You can swap up to 1,284.50 XLM.')).toBeTruthy();
    expect(pay().getAttribute('aria-invalid')).toBe('true');
    act(() => review().focus());
    fireEvent.click(review());
    expect(document.activeElement).toBe(pay());
    await heading('Swap');
    type('1,5');
    expect(screen.getByText('Use a dot for decimals, like 1.5.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Max' }));
    expect(pay().value).toBe('1284.50');
    expect(document.querySelector('.error')).toBeNull();
  });

  it('says when one cannot be swapped for the other, with nothing to review', async () => {
    renderApp('/swap', { ...HOLDING, assets: { ...HOLDING.assets, ARST: xlm(52_000) } });
    await screen.findByText('Available 1,284.50');
    await choose('You pay', 'XLM', 'ARST');
    type('20000');
    expect(await screen.findByText('ARST can’t be swapped for USDC right now.')).toBeTruthy();
    expect(review().getAttribute('aria-disabled')).toBe('true');
    fireEvent.click(review());
    await heading('Swap');
    // Another asset, and it is asked again.
    await choose('You pay', 'ARST', 'AQUA');
    expect(screen.queryByText(/can’t be swapped/)).toBeNull();
  });

  it('offers what the wallet holds to pay with, and the whole list to receive, held assets first', async () => {
    renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    const codes = (sheet: HTMLElement) => [...sheet.querySelectorAll('.pick')].map((p) => p.querySelector('b')?.textContent);
    fireEvent.click(pill('You pay', 'XLM'));
    let sheet = await screen.findByRole('dialog', { name: 'You pay' });
    expect(codes(sheet)).toEqual(['XLM', 'USDC', 'AQUA']);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    fireEvent.click(pill('You receive', 'USDC'));
    sheet = await screen.findByRole('dialog', { name: 'You receive' });
    expect(codes(sheet).slice(0, 5)).toEqual(['XLM', 'USDC', 'AQUA', 'EURC', 'PYUSD']);
    expect(codes(sheet)).toHaveLength(19);
  });

  it('changes the two around when one is picked for both sides, and keeps the amount', async () => {
    renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    type('100');
    await choose('You receive', 'USDC', 'XLM');
    expect(pill('You pay', 'USDC')).toBeTruthy();
    expect(pill('You receive', 'XLM')).toBeTruthy();
    expect(screen.getByText('Available 250.00')).toBeTruthy();
    expect(pay().value).toBe('100');
    await choose('You pay', 'USDC', 'XLM');
    expect(pill('You pay', 'XLM')).toBeTruthy();
    expect(pill('You receive', 'USDC')).toBeTruthy();
  });

  it('swaps the other way round with what would have come out', async () => {
    renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    type('500');
    await screen.findByText('57.4313');
    fireEvent.click(screen.getByRole('button', { name: 'Swap the other way round' }));
    expect(pill('You pay', 'USDC')).toBeTruthy();
    expect(pill('You receive', 'XLM')).toBeTruthy();
    expect(pay().value).toBe('57.4313');
    expect(await screen.findByText('500.00')).toBeTruthy();
  });

  describe('the price', () => {
    const price = (words: string) => screen.findByRole('button', { name: `${words} Show the price the other way round` });
    const footOfReceive = () => document.querySelector('.side.get .foot-line')?.textContent;

    async function quoted() {
      const view = renderApp('/swap', HOLDING);
      await screen.findByText('Available 1,284.50');
      expect(footOfReceive()).toBe('');
      type('500');
      expect(footOfReceive()).toBe('');
      return { ...view, button: await price('1 XLM ≈ 0.11486 USDC') };
    }

    it('turns round on a tap, and back on another', async () => {
      const { button } = await quoted();
      expect(button.closest('.side.get')).toBeTruthy();
      // It moves only when tapped.
      expect(button.classList.contains('tapped')).toBe(false);
      fireEvent.click(button);
      expect(await price('1 USDC ≈ 8.70605 XLM')).toBe(button);
      expect(button.classList.contains('tapped')).toBe(true);
      fireEvent.click(button);
      expect(await price('1 XLM ≈ 0.11486 USDC')).toBe(button);
    });

    it('stands still when a new quote arrives, and stays turned', async () => {
      const { button } = await quoted();
      fireEvent.click(button);
      type('100');
      expect(footOfReceive()).toBe('');
      expect((await price('1 USDC ≈ 8.70605 XLM')).classList.contains('tapped')).toBe(false);
    });

    it('stays with the asset chosen when the two change places', async () => {
      const { button } = await quoted();
      fireEvent.click(button);
      fireEvent.click(screen.getByRole('button', { name: 'Swap the other way round' }));
      expect(pill('You pay', 'USDC')).toBeTruthy();
      expect(await price('1 USDC ≈ 8.70605 XLM')).toBeTruthy();
      await choose('You pay', 'USDC', 'XLM');
      expect(pill('You receive', 'USDC')).toBeTruthy();
      expect(await price('1 USDC ≈ 8.70605 XLM')).toBeTruthy();
    });

    it('is of the asset paid again once the one chosen leaves the pair', async () => {
      const { button } = await quoted();
      fireEvent.click(button);
      // The other one leaves: the chosen asset is still there.
      await choose('You pay', 'XLM', 'AQUA');
      expect(await screen.findByText(/^1 USDC ≈ .* AQUA$/)).toBeTruthy();
      await choose('You receive', 'USDC', 'BTC');
      expect(await screen.findByText(/^1 AQUA ≈ .* BTC$/)).toBeTruthy();
      await choose('You receive', 'BTC', 'USDC');
      expect(await screen.findByText(/^1 AQUA ≈ .* USDC$/)).toBeTruthy();
    });

    it('changes nothing in the swap, nor asks for another quote', async () => {
      const { service, button } = await quoted();
      const quote = vi.spyOn(service, 'quoteSwap');
      fireEvent.click(button);
      await price('1 USDC ≈ 8.70605 XLM');
      expect(pay().value).toBe('500');
      expect(quote).not.toHaveBeenCalled();
      await click('Review');
      await heading('You are swapping');
      expect(amounts()).toEqual(['500.00XLM', '57.4313USDC']);
    });
  });

  it('offers Try again when a quote finds no network', async () => {
    renderApp('/swap', { ...HOLDING, flags: { swapQuoteUnavailableOnce: true } });
    await screen.findByText('Available 1,284.50');
    type('500');
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    await click('Try again');
    expect(await screen.findByText('57.4313')).toBeTruthy();
    expect(review()).toBeTruthy();
  });

  it('asks again before the review when its quote has aged', async () => {
    const { service } = renderApp('/swap', HOLDING);
    await screen.findByText('Available 1,284.50');
    type('500');
    await screen.findByText('57.4313');
    const quote = vi.spyOn(service, 'quoteSwap').mockResolvedValueOnce({ ok: false, reason: 'cannot-swap' });
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    fireEvent.click(review());
    expect(await screen.findByText('XLM can’t be swapped for USDC right now.')).toBeTruthy();
    expect(quote).toHaveBeenCalledTimes(1);
  });
});

describe('swapping', () => {
  it('shows both sides and the least that arrives, then swaps with one confirmation', async () => {
    const { service } = renderApp('/swap', HOLDING);
    await toReview();
    expect(amounts()).toEqual(['500.00XLM', '57.4313USDC']);
    // Not below market: it is far under 2%, and there is nothing to agree to first.
    expect(screen.queryByRole('alert')).toBeNull();
    expect(Object.entries(rows())).toEqual([['At least', '57.1441 USDC'], ['Wallet fee', 'Free'], ['Network fee', 'about 0.02 XLM'], ['Through', 'Aquarius']]);
    const confirm = vi.spyOn(service, 'confirmSwap');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ from: 'native', amountIn: xlm(500), minOut: 571_441_435n });
    expect(screen.getByText('500.00 XLM for 57.4083274 USDC')).toBeTruthy();
    expect(rows()).toEqual({ 'Network fee': '0.02 XLM' });
    expect(screen.getByRole('link', { name: 'View on StellarExpert' }).getAttribute('href')).toMatch(/\/tx\//);
    const balances = await service.getBalances();
    expect(balances.wallet).toBe(xlm(784, 5_000_000));
    expect(balances.assets.find((a) => a.code === 'USDC')?.balance).toBe(xlm(250) + 574_083_274n);
    await click('Back to home', 'link');
    expect(await screen.findByText('784.50')).toBeTruthy();
  });

  it('names the venue the swap goes through', async () => {
    const { service, unmount } = renderApp('/swap', HOLDING);
    changeQuotes(service, () => ({ path: { venue: 'elsewhere' } as never }));
    const names = SWAP_VENUES as Record<string, string>;
    names['elsewhere'] = 'Another venue';
    try {
      await toReview();
      expect(rows()['Through']).toBe('Another venue');
    } finally {
      unmount();
      delete names['elsewhere'];
    }
  });

  it('shows the pair alone when the network does not say what arrived', async () => {
    const { service } = renderApp('/swap', HOLDING);
    vi.spyOn(service, 'waitForSubmission').mockResolvedValue({ status: 'confirmed', hash: 'ab'.repeat(32), fee: 100_000n });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
    expect(screen.getByText('500.00 XLM for USDC')).toBeTruthy();
  });

  it('shows from 2% how far below the market it lands, and confirms as usual under 10%', async () => {
    renderApp('/swap', RICH);
    await toBlendReview('300', '41,269.31');
    await waitFor(() => expect(rows()['Below market']).toBe('5.1%'));
    expect(Object.keys(rows())).toEqual(['At least', 'Below market', 'Wallet fee', 'Network fee', 'Through']);
    expect(rows()['Wallet fee']).toBe('Free');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
  });

  it('takes one more tap from 10%, before the passkey can be asked for', async () => {
    const { service } = renderApp('/swap', RICH);
    const confirm = vi.spyOn(service, 'confirmSwap');
    const prepare = vi.spyOn(service, 'prepare');
    await toBlendReview('1000', '122,840.35');
    expect((await screen.findByRole('alert')).textContent).toBe('You get about 15% less than the market price.');
    expect(rows()['Below market']).toBe('15.1%');
    expect(screen.getByRole('link', { name: 'Cancel' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /passkey/ })).toBeNull();
    // Prepared meanwhile, so that the confirm button is ready at once.
    expect(prepare).toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Swap anyway' }));
    expect(screen.getByRole('button', { name: 'Confirm with passkey' }).hasAttribute('aria-disabled')).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(rows()['Below market']).toBe('15.1%');
    expect(confirm).not.toHaveBeenCalled();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ amountIn: xlm(1000) });
  });

  it('stops when the price falls under the minimum shown, and goes on at the new price once taken', async () => {
    const { service } = renderApp('/swap', { ...HOLDING, flags: { swapPriceFalls: true } });
    await toReview();
    expect((await screen.findByRole('alert')).textContent).toBe('The price has moved.');
    expect(amounts()).toEqual(['500.00XLM', '56.7995USDC']);
    expect(rows()['At least']).toBe('56.5155 USDC');
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    const confirm = vi.spyOn(service, 'confirmSwap');
    await click('Use the new price');
    expect(screen.queryByText('The price has moved.')).toBeNull();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
    expect(confirm.mock.calls[0]?.[0].minOut).toBe(565_155_579n);
  });

  it('lets the least that arrives be chosen: shown, signed, held to and remembered', async () => {
    const { service, unmount } = renderApp('/swap', HOLDING);
    await toReview();
    fireEvent.click(screen.getByRole('button', { name: 'At least' }));
    let sheet = await screen.findByRole('dialog', { name: 'At least' });
    const choices = () => [...sheet.querySelectorAll('.pick')].map((p) => [p.textContent, p.getAttribute('aria-current')]);
    expect(choices()).toEqual([['0.1%57.3738 USDC', null], ['0.5%57.1441 USDC', 'true'], ['1%56.8569 USDC', null]]);
    expect(screen.getByText('If the price moves more than this before your swap goes through, nothing is swapped.')).toBeTruthy();
    fireEvent.click(within(sheet).getByRole('button', { name: /^1%/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(rows()['At least']).toBe('56.8569 USDC');
    // 0.8% lower: under the minimum of before, not under this one.
    const lower = changeQuotes(service, () => ({ amountOut: 569_718_496n }));
    await waitFor(() => expect(lower.mock.calls.length).toBeGreaterThan(2));
    expect(screen.queryByText('The price has moved.')).toBeNull();
    const confirm = vi.spyOn(service, 'confirmSwap');
    await click('Confirm with passkey');
    expect(confirm.mock.calls[0]?.[0].minOut).toBe(568_569_870n);
    // Not while the passkey is asked for.
    fireEvent.click(screen.getByRole('button', { name: 'At least' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    lower.mockRestore();
    unmount();

    renderApp('/swap', {}, 'en', service);
    await toReview();
    expect(rows()['At least']).toBe('56.8569 USDC');
    fireEvent.click(screen.getByRole('button', { name: 'At least' }));
    sheet = await screen.findByRole('dialog', { name: 'At least' });
    expect(choices()[2]).toEqual(['1%56.8569 USDC', 'true']);
    // Closed without a choice: as it was.
    fireEvent.click(within(sheet).getByRole('button', { name: 'Close' }));
    expect(rows()['At least']).toBe('56.8569 USDC');
  });

  it('says it cannot be done when the network will not take it, and does not prepare it again', async () => {
    const { service } = renderApp('/swap', HOLDING);
    const prepare = vi.spyOn(service, 'prepare').mockReturnValue(fakePreparation('refused', { kind: 'cannot-swap' }).handle);
    await toReview();
    expect((await screen.findByRole('alert')).textContent).toBe('XLM can’t be swapped for USDC right now.');
    expect(screen.queryByRole('button', { name: /Confirm|Try again|new price/ })).toBeNull();
    expect(prepare).toHaveBeenCalledTimes(1);
    fireEvent.click(document.querySelector('.cancel') as HTMLElement);
    await heading('Swap');
    expect(pay().value).toBe('500');
  });

  it('keeps the passkey panel when the network stops taking the swap while the passkey is asked for', async () => {
    const { service } = renderApp('/swap', HOLDING);
    const { handle, set } = fakePreparation('ready');
    const prepare = service.prepare.bind(service);
    vi.spyOn(service, 'prepare').mockImplementation((action) => {
      prepare(action);
      return handle;
    });
    await toReview();
    await click('Confirm with passkey');
    await screen.findByRole('button', { name: /Confirm with your passkey/ });
    act(() => set('refused', { kind: 'cannot-swap' }));
    expect(screen.getByRole('button', { name: /Confirm with your passkey/ })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    // Not given: said now, with nothing to confirm.
    act(() => service.passkeyPrompt.cancel());
    expect((await screen.findByRole('alert')).textContent).toBe('XLM can’t be swapped for USDC right now.');
    expect(screen.queryByRole('button', { name: /passkey/ })).toBeNull();
  });
});

describe('a swap that does not go through', () => {
  const backToForm = async () => {
    await heading('Not swapped');
    expect(screen.getByText('500.00 XLM for USDC')).toBeTruthy();
    expect(screen.getByText('The price moved too far. Nothing was swapped.')).toBeTruthy();
    await click('Try again', 'link');
    await heading('Swap');
    expect(pay().value).toBe('500.00');
    expect(pill('You pay', 'XLM')).toBeTruthy();
    expect(pill('You receive', 'USDC')).toBeTruthy();
    expect(await screen.findByText('57.4313')).toBeTruthy();
  };

  it('failed by its price on the network: Try again is the form as it was, with a new quote', async () => {
    const { service } = renderApp('/swap', { ...HOLDING, flags: { swapPriceMovedOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await backToForm();
    expect((await service.getBalances()).wallet).toBe(xlm(1284, 5_000_000));
  });

  it('says the same when the price moved between the passkey and sending', async () => {
    const { service } = renderApp('/swap', HOLDING);
    await toReview();
    vi.spyOn(service, 'confirmSwap').mockResolvedValue({ ok: false, reason: 'price-moved' });
    await click('Confirm with passkey');
    await backToForm();
  });

  it('the passkey took too long: says so on the review, and it can be confirmed again', async () => {
    const { service } = renderApp('/swap', { ...HOLDING, flags: { swapPasskeyTooLateOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe('That took too long. Nothing was swapped.');
    await heading('You are swapping');
    expect(screen.getByRole('link', { name: 'Cancel' })).toBeTruthy();
    await click('Confirm with passkey');
    expect(screen.queryByRole('alert')).toBeNull();
    await tapPasskey();
    await heading('Swapped');
    expect((await service.getBalances()).wallet).toBe(xlm(784, 5_000_000));
  });

  it('not taken by the network in time: says so, and Try again is the form as it was', async () => {
    renderApp('/swap', { ...HOLDING, flags: { swapExpiresOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not swapped');
    expect(screen.getByText('It was not confirmed in time. Nothing was swapped.')).toBeTruthy();
    await click('Try again', 'link');
    await heading('Swap');
    expect(pay().value).toBe('500.00');
  });

  it('refused for another reason: says so', async () => {
    renderApp('/swap', { ...HOLDING, flags: { submissionRefusedOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not swapped');
    expect(screen.getByText('The network refused it.')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Try again' })).toBeTruthy();
  });

  it('no longer possible after the passkey: stays on the review with nothing to confirm', async () => {
    const { service } = renderApp('/swap', HOLDING);
    await toReview();
    vi.spyOn(service, 'confirmSwap').mockResolvedValue({ ok: false, reason: 'cannot-swap' });
    await click('Confirm with passkey');
    expect((await screen.findByRole('alert')).textContent).toBe('XLM can’t be swapped for USDC right now.');
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
  });

  it('not answered: Try again sends the same one, once', async () => {
    const { service } = renderApp('/swap', { ...HOLDING, flags: { sendNoAnswerOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not confirmed yet');
    expect(screen.getByText('The network did not answer in time. Trying again is safe and cannot swap twice.')).toBeTruthy();
    await click('Try again');
    await heading('Swapped');
    expect((await service.getBalances()).wallet).toBe(xlm(784, 5_000_000));
  });

  it('not answered, then left: home and the form lead back to it, and so does a reload', async () => {
    const { service, unmount } = renderApp('/swap', { ...HOLDING, flags: { sendNoAnswerOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not confirmed yet');
    await click('Back to home', 'link');
    await heading('Balance');
    expect((await screen.findByText('Not confirmed yet')).closest('.notice')?.textContent).toContain('500.00 XLM for USDC');
    await click('Swap', 'link');
    await heading('Swap');
    expect(await screen.findByText('Not confirmed yet')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Review' })).toBeNull();
    unmount();
    renderApp('/home', {}, 'en', service);
    await heading('Swapped');
    expect(screen.getByText('500.00 XLM for 57.4083274 USDC')).toBeTruthy();
  });

  it('signed and not sent: can be tried again at once', async () => {
    renderApp('/swap', { ...HOLDING, flags: { actionNetworkOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    await click('Try again');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
  });

  it('the swap signed before it went through: says so, with home as the only way on', async () => {
    const ends = async () => {
      await heading('Not swapped');
      expect(screen.getByText('500.00 XLM for USDC')).toBeTruthy();
      expect(screen.getByText('Your earlier swap went through instead.')).toBeTruthy();
      expect(screen.queryByText('Try again')).toBeNull();
      await click('Back to home', 'link');
      await heading('Balance');
    };
    // Refused by the network.
    const { unmount } = renderApp('/swap', { ...HOLDING, flags: { swapEarlierWentThroughOnce: true } });
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await ends();
    unmount();
    // Found out before it was sent.
    const { service } = renderApp('/swap', HOLDING);
    await toReview();
    vi.spyOn(service, 'confirmSwap').mockResolvedValue({ ok: false, reason: 'earlier-swap' });
    await click('Confirm with passkey');
    await ends();
  });

  it.each(['on arriving at the review', 'while it is open'])('the swap signed before it is found to have gone through %s: says so, and the next one is a new swap', async (when) => {
    const { service } = renderApp('/swap', HOLDING);
    const seen = vi.spyOn(service, 'earlierSwapSeen');
    const confirm = vi.spyOn(service, 'confirmSwap');
    const arriving = when === 'on arriving at the review';
    const { handle, set } = arriving ? fakePreparation('refused', { kind: 'earlier-swap' }) : fakePreparation('ready');
    const prepare = vi.spyOn(service, 'prepare').mockReturnValue(handle);
    await toReview();
    if (!arriving) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Confirm with passkey' }).hasAttribute('aria-disabled')).toBe(false));
      act(() => set('refused', { kind: 'earlier-swap' }));
    }
    await heading('Not swapped');
    expect(screen.getByText('Your earlier swap went through instead.')).toBeTruthy();
    expect(screen.queryByText('Try again')).toBeNull();
    expect(screen.queryByRole('button', { name: /passkey/ })).toBeNull();
    expect(seen).toHaveBeenCalledTimes(1);
    expect(confirm).not.toHaveBeenCalled();
    prepare.mockRestore();
    await click('Back to home', 'link');
    await click('Swap', 'link');
    await toReview();
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
  });

  it('asks for a top-up first when the fee balance cannot pay for it', async () => {
    const { service } = renderApp('/swap', { ...HOLDING, flags: { networkFee: 60_800_000n } });
    await toReview();
    const notice = (await screen.findByText('Fee balance is too low')).closest('.notice');
    expect(notice?.textContent).toBe('Fee balance is too lowIt has 2.00\u00a0XLM.');
    expect(screen.getByText('about 6.08 XLM')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Confirm with passkey' })).toBeNull();
    await click('Top up fee balance', 'link');
    expect(await screen.findByText('For a network fee of about 6.08 XLM.')).toBeTruthy();
    expect(screen.getByText('6.10 XLM')).toBeTruthy();
    const quote = vi.spyOn(service, 'quoteSwap');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Fee balance topped up');
    // Back at the review, with a quote of its own, and now it can be paid for.
    await click('Back to the swap', 'link');
    await heading('You are swapping');
    await waitFor(() => expect(quote).toHaveBeenCalled());
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Swapped');
  });
});
