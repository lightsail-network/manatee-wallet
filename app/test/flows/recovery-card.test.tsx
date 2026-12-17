import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { checkRecoveryCode } from '@manatee/core';
import { qrPath } from '../../src/design/components/QrCode';
import { RecoveryCard } from '../../src/design/components/RecoveryCard';
import { printsInPage } from '../../src/app/printCard';
import { FIRST_RECOVERY_CODE, NEW_RECOVERY_CODE, WALLET_ADDRESS } from '../../src/wallet/mock/fixtures';
import { click, heading, renderApp } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';

/** Words of a real code found anywhere in a piece of markup, as whole words. */
const wordsIn = (markup: string, words: readonly string[]) => words.filter((w) => new RegExp(`\\b${w}\\b`, 'i').test(markup));

/** Prints as a phone does: the card in a host beside the app, the page printed. */
function asPhone() {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(IPHONE);
  return vi.spyOn(window, 'print').mockImplementation(() => undefined);
}

const shownWords = () => [...document.querySelectorAll('ol.words li')].map((li) => li.textContent);
const host = () => document.querySelector<HTMLElement>('.card-host');

afterEach(() => {
  document.documentElement.className = '';
  document.querySelectorAll('.card-host, .card-frame').forEach((el) => el.remove());
});

describe('the blank recovery card', () => {
  it('holds the full address and its QR, a date line and 24 empty spaces', () => {
    const { container } = render(<RecoveryCard address={WALLET_ADDRESS} locale="en" />);
    const card = container.querySelector('.rc') as HTMLElement;
    expect(card.querySelector('.rc-head p')?.textContent).toBe('Manatee Wallet');
    expect(card.querySelector('h1')?.textContent).toBe('Recovery card');
    expect(card.querySelector('.rc-date')?.textContent).toBe('Date');
    expect(card.querySelectorAll('.rc-lines li')).toHaveLength(24);
    expect([...card.querySelectorAll('.rc-lines li')].every((li) => li.textContent === '')).toBe(true);
    expect(card.querySelector('.rc-addr')?.textContent).toBe(WALLET_ADDRESS);
    expect(card.querySelectorAll('.rc-group')).toHaveLength(14);
    expect(card.querySelector('.rc-qr path')?.getAttribute('d')).toBe(qrPath(WALLET_ADDRESS).path);
    expect(card.querySelector('.rc-tool b')?.textContent).toBe('recovery.manateewallet.com');
    expect(card.textContent).toContain('Do not show this card to anyone.');
  });

  it('is in the app language', () => {
    const { container } = render(<RecoveryCard address={WALLET_ADDRESS} locale="zhHans" />);
    const card = container.querySelector('.rc') as HTMLElement;
    expect(card.getAttribute('lang')).toBe('zh-Hans');
    expect(card.querySelector('.rc-head p')?.textContent).toBe('Manatee Wallet');
    expect(card.querySelector('h1')?.textContent).toBe('恢复卡');
    expect(card.querySelector('.rc-tool b')?.textContent).toBe('recovery.manateewallet.com');
    expect(card.querySelector('.rc-date')?.textContent).toBe('日期');
    expect(card.textContent).toContain('不要给任何人看这张卡。');
  });

  it('tells phones from desktop browsers', () => {
    expect(printsInPage({ userAgent: IPHONE, maxTouchPoints: 5 })).toBe(true);
    expect(printsInPage({ userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36', maxTouchPoints: 5 })).toBe(true);
    expect(printsInPage({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 5 })).toBe(true);
    expect(printsInPage({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', maxTouchPoints: 0 })).toBe(false);
    expect(printsInPage({ userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36', maxTouchPoints: 0 })).toBe(false);
  });
});

describe('printing a blank card while creating a wallet', () => {
  it('prints the card with the new address and no word of the code; the screen itself prints nothing', async () => {
    expect(checkRecoveryCode(FIRST_RECOVERY_CODE.join(' ')).valid).toBe(true);
    const print = asPhone();
    const { unmount } = renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } }, 'en', undefined, 'testnet');
    await heading('Save your recovery code');
    expect(document.documentElement.classList.contains('print-nothing')).toBe(true);

    // The card can be printed before the words show, and after.
    await screen.findByRole('button', { name: 'Print a blank card' });
    await click('Show the 24 words');
    await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '');
    await click('Print a blank card');

    expect(print).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains('print-card')).toBe(true);
    const card = host();
    expect(card?.querySelector('.rc-addr')?.textContent).toBe(WALLET_ADDRESS);
    expect(card?.textContent).not.toContain('Testnet');
    expect(card?.querySelector('.rc-date')?.textContent).toBe('Date');
    // The words are on the page, and none of them on the card.
    expect(shownWords()).toEqual(FIRST_RECOVERY_CODE);
    expect(wordsIn(card?.outerHTML ?? '', FIRST_RECOVERY_CODE)).toEqual([]);

    unmount();
    await waitFor(() => expect(host()).toBeNull());
    expect(document.documentElement.classList.contains('print-card')).toBe(false);
    expect(document.documentElement.classList.contains('print-nothing')).toBe(false);
  });

  it('shows the address with a copy action under the words, and offers the card while they are covered', async () => {
    renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } });
    await heading('Save your recovery code');
    expect(await screen.findByRole('heading', { name: 'Write this address next to your recovery code.' })).toBeTruthy();
    expect(screen.getByText(WALLET_ADDRESS)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy wallet address' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Print a blank card' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Copy words' })).toBeNull();
  });

  it('prints from a hidden frame on desktop browsers, made of the card alone', async () => {
    const { unmount } = renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } }, 'zhHans', undefined, 'mainnet');
    await heading('保存恢复码');
    await click('显示 24 个单词');
    await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '');
    let printed = '';
    // The frame's own print, caught as soon as the frame is in the page.
    const seen = new MutationObserver(() => {
      const frame = document.querySelector<HTMLIFrameElement>('iframe.card-frame');
      const win = frame?.contentWindow;
      if (!win) return;
      win.focus = () => undefined;
      win.print = () => void (printed = frame?.contentDocument?.documentElement.outerHTML ?? '');
    });
    seen.observe(document.body, { childList: true });
    await click('打印空白恢复卡');
    await waitFor(() => expect(printed).not.toBe(''));
    seen.disconnect();
    expect(printed).toContain('class="card-doc"');
    expect(printed).toContain('Manatee Wallet 恢复卡');
    expect(printed).toContain('日期');
    expect(printed).not.toContain('主网');
    expect(printed).toContain(`aria-label="${WALLET_ADDRESS}"`);
    expect(wordsIn(printed, FIRST_RECOVERY_CODE)).toEqual([]);
    expect(host()).toBeNull();
    unmount();
  });
});

describe('printing a blank card from the recovery code page', () => {
  it('prints the card with the wallet address and no words', async () => {
    asPhone();
    renderApp('/settings/recovery-code', SIGNED_IN);
    await heading('Recovery code');
    await click('Print a blank card');
    const card = host();
    expect(card?.querySelector('.rc-addr')?.textContent).toBe(WALLET_ADDRESS);
    expect(wordsIn(card?.outerHTML ?? '', FIRST_RECOVERY_CODE)).toEqual([]);
  });
});

describe('printing a blank card while replacing the recovery code', () => {
  it('prints the card with the wallet address and none of the new words; words and check print nothing', async () => {
    expect(checkRecoveryCode(NEW_RECOVERY_CODE.join(' ')).valid).toBe(true);
    asPhone();
    renderApp('/settings/recovery-code/replace', SIGNED_IN);
    await heading('Replace your recovery code');
    expect(document.documentElement.classList.contains('print-nothing')).toBe(false);
    await click('Show new recovery code');
    await heading('Write these 24 words down');
    expect(document.documentElement.classList.contains('print-nothing')).toBe(true);
    expect(screen.getByRole('heading', { name: 'Write this address next to your recovery code.' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy wallet address' })).toBeTruthy();

    await click('Print a blank card');
    const card = host();
    expect(card?.querySelector('.rc-addr')?.textContent).toBe(WALLET_ADDRESS);
    expect(card?.textContent).not.toContain('Mainnet');
    expect(card?.querySelector('.rc-date')).not.toBeNull();
    expect(shownWords()).toEqual(NEW_RECOVERY_CODE);
    expect(wordsIn(card?.outerHTML ?? '', NEW_RECOVERY_CODE)).toEqual([]);

    await click('I have saved it');
    await heading('Type three words back');
    expect(document.documentElement.classList.contains('print-nothing')).toBe(true);
  });
});

describe('the ready screen', () => {
  it('has no note to write the address down any more', async () => {
    renderApp('/create/ready', SIGNED_IN);
    await heading('Your wallet is ready');
    expect(screen.queryByText('Write this address next to your recovery code.')).toBeNull();
  });
});
