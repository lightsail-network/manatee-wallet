// The authorisation page in a real browser, opened by a site as a popup and
// spoken to only by postMessage, as the popup protocol says: ready, the
// request, the answer to the site's origin alone, where to find the outcome
// handed over (and acknowledged) before anything is sent, closing. The mock wallet stands behind it
// (a development build served by `vite preview`, see playwright.config.ts);
// the site is a page of its own origin, served by the test.

import { buildSiteOperation, transferCall } from '@manatee/chain';
import { encodeContractAddress } from '@manatee/core';
import { expect, test, type Page } from '@playwright/test';
import { MOCK_WALLET } from '../src/connect/mock/MockConnectService';

const WALLET = 'http://localhost:5174';
const SITE = 'https://site.test';
const TESTNET = 'Test SDF Network ; September 2015';
const TOKEN = encodeContractAddress(new Uint8Array(32).fill(7));
const SOMEONE = encodeContractAddress(new Uint8Array(32).fill(8));

/** A site that opens the wallet on a click, sends `request` when the wallet is ready, acknowledges every hand-over, and keeps everything it hears. */
const SITE_PAGE = `<!doctype html><meta charset="utf-8"><title>Site</title><button id="go">Go</button><script>
window.heard = [];
document.getElementById('go').addEventListener('click', () => {
  const popup = window.open('${WALLET}/connect', 'w' + Math.random().toString(16).slice(2), 'popup,width=420,height=720');
  window.addEventListener('message', (event) => {
    if (event.source !== popup || event.origin !== '${WALLET}') return;
    window.heard.push(event.data);
    if (event.data.type === 'ready') popup.postMessage(window.request, '${WALLET}');
    if (event.data.type === 'event' && event.data.event === 'signed') popup.postMessage({ protocol: 'stellar-wallet-popup', type: 'ack', id: event.data.id, txHash: event.data.data.txHash }, '${WALLET}');
  });
});
</script>`;

async function site(page: Page): Promise<void> {
  await page.route(`${SITE}/`, (route) => route.fulfill({ contentType: 'text/html', body: SITE_PAGE }));
  await page.goto(`${SITE}/`);
}

/** Opens the wallet from the site with `request` and returns its window. */
async function ask(page: Page, method: string, params: object): Promise<Page> {
  await page.evaluate((r) => ((window as unknown as { request: unknown }).request = r), { protocol: 'stellar-wallet-popup', type: 'request', v: 1, id: 'req-1', method, params, sdk: { name: 'test', version: '0' } });
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#go')]);
  await popup.waitForLoadState();
  return popup;
}

const heard = (page: Page) => page.evaluate(() => (window as unknown as { heard: { type: string; [k: string]: unknown }[] }).heard);

test.describe('the authorisation page, opened by a site', () => {
  test('says ready, connects, answers the site, and closes', async ({ page }) => {
    await site(page);
    const popup = await ask(page, 'getAddress', {});
    await expect(popup.getByRole('heading', { name: 'Connect your wallet?' })).toBeVisible();
    await expect(popup.getByText('site.test')).toBeVisible();
    await popup.waitForTimeout(700);
    const closed = popup.waitForEvent('close', { timeout: 5000 });
    await popup.getByRole('button', { name: 'Connect' }).click();
    await closed;
    const messages = await heard(page);
    expect(messages.filter((m) => m.type === 'ready')).toHaveLength(1);
    expect(messages[0]).toEqual({ protocol: 'stellar-wallet-popup', type: 'ready', versions: [1], wallet: { name: 'Manatee Wallet', rdns: 'com.manateewallet', version: '1' } });
    expect(messages).toContainEqual({ protocol: 'stellar-wallet-popup', type: 'response', id: 'req-1', result: { address: MOCK_WALLET } });
  });

  test('shows a call, signs on the passkey, hands over where to find it before it is sent, answers the requestId once taken, closes', async ({ page }) => {
    await site(page);
    const operation = buildSiteOperation({ call: transferCall(TOKEN, MOCK_WALLET, SOMEONE, 5n) });
    const popup = await ask(page, 'submitOperations', { operations: [operation], opts: { networkPassphrase: TESTNET, address: MOCK_WALLET, requestId: 'order-7' } });
    await expect(popup.getByRole('heading', { name: 'Contract call' })).toBeVisible();
    await expect(popup.getByText('transfer', { exact: true })).toBeVisible();
    await popup.waitForTimeout(700);
    await popup.getByRole('button', { name: 'Confirm with passkey' }).click();
    // The mock's stand-in for the passkey: a tap on the panel.
    const closed = popup.waitForEvent('close', { timeout: 10_000 });
    await popup.getByRole('button', { name: /Tap to continue/ }).click();
    await closed;
    const messages = (await heard(page)).filter((m) => m.type !== 'ready' && m.type !== 'closing');
    expect(messages.map((m) => m.type)).toEqual(['event', 'response']);
    const hash = expect.stringMatching(/^[0-9a-f]{64}$/);
    expect(messages[0]).toMatchObject({ id: 'req-1', event: 'signed', data: { txHash: hash, hashes: [hash], firstLedger: expect.any(Number), maxLedger: expect.any(Number) } });
    expect(messages[0]?.data).not.toHaveProperty('signedTxXdr');
    expect(messages[1]).toEqual({ protocol: 'stellar-wallet-popup', type: 'response', id: 'req-1', result: { requestId: 'order-7' } });
  });

  test('answers a rejection with -4 and closes', async ({ page }) => {
    await site(page);
    const operation = buildSiteOperation({ call: transferCall(TOKEN, MOCK_WALLET, SOMEONE, 5n) });
    const popup = await ask(page, 'submitOperations', { operations: [operation], opts: { address: MOCK_WALLET, requestId: 'order-8' } });
    const closed = popup.waitForEvent('close', { timeout: 5000 });
    await popup.getByRole('button', { name: 'Reject' }).click();
    await closed;
    expect(await heard(page)).toContainEqual(expect.objectContaining({ type: 'response', id: 'req-1', error: expect.objectContaining({ code: -4, reason: 'user-rejected' }) }));
  });

  test('answers what it does not take at once, and stays for the person to read', async ({ page }) => {
    await site(page);
    const popup = await ask(page, 'signMessage', { message: 'hi' });
    await expect(popup.getByRole('heading', { name: 'Can’t do this request' })).toBeVisible();
    await expect.poll(() => heard(page)).toContainEqual(expect.objectContaining({ type: 'response', error: expect.objectContaining({ code: -5, reason: 'unsupported-method' }) }));
    expect(popup.isClosed()).toBe(false);
    const closed = popup.waitForEvent('close', { timeout: 5000 });
    await popup.getByRole('button', { name: 'Close' }).click();
    await closed;
  });

  for (const method of ['signTransaction', 'sendEverything']) {
    test(`refuses a method it does not have (${method}) at once with -5, and hands nothing over`, async ({ page }) => {
      await site(page);
      const popup = await ask(page, method, { xdr: 'AAAA', opts: { address: MOCK_WALLET, submit: true } });
      await expect(popup.getByRole('heading', { name: 'Can’t do this request' })).toBeVisible();
      // As every request refused before anything is shown: the reason's own message, what was refused in `ext`.
      await expect.poll(() => heard(page)).toContainEqual({
        protocol: 'stellar-wallet-popup',
        type: 'response',
        id: 'req-1',
        error: { code: -5, reason: 'unsupported-method', message: 'Manatee Wallet does not support this method.', ext: [`Manatee Wallet does not support ${method}.`] },
      });
      expect((await heard(page)).filter((m) => m.type === 'event')).toEqual([]);
    });
  }

  test('says closing when the person closes the window', async ({ page }) => {
    await site(page);
    const popup = await ask(page, 'getAddress', {});
    await expect(popup.getByRole('heading', { name: 'Connect your wallet?' })).toBeVisible();
    // As the window's close button would: the page is hidden, then gone.
    await popup.evaluate(() => window.close());
    await expect.poll(() => heard(page)).toContainEqual({ protocol: 'stellar-wallet-popup', type: 'closing' });
  });

  test('opened directly, it says there is nothing to confirm', async ({ page }) => {
    await page.goto(`${WALLET}/connect`);
    await expect(page.getByRole('heading', { name: 'Nothing to confirm' })).toBeVisible();
  });
});
