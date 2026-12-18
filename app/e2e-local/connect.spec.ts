// The authorisation page with the real wallet in Chrome on the local
// network: a site opens a window, the wallet is created in it (passkeys come
// from Chrome's virtual authenticator, which belongs to that window), then
// the site sends the same window to /connect with an operation for the
// wallet to send (submitOperations). The passkey confirms in the popup, with
// nobody signed in there; the transaction lands where the site was told.

import { buildSiteOperation, configFromNetworkFile, transferCall, type NetworkFile } from '@manatee/chain';
import { ed25519KeyPairFromSeed, encodeAccountAddress } from '@manatee/core';
import { expect, test, type Page } from '@playwright/test';

const SITE = 'https://site.test';
let local: NetworkFile & { friendbotUrl: string };
let wallet = '';

test.beforeAll(async () => {
  const base = test.info().project.use.baseURL ?? 'http://localhost:5175';
  local = (await (await fetch(`${base}/local-network.json`)).json()) as typeof local;
  if (!/^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(local.rpcUrl)) throw new Error(`refusing to run against ${local.rpcUrl}`);
});

async function friendbot(address: string): Promise<void> {
  const response = await fetch(`${local.friendbotUrl}?addr=${encodeURIComponent(address)}`);
  if (!response.ok) throw new Error(`friendbot ${response.status}`);
}

async function virtualAuthenticator(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable', { enableUI: false });
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', ctap2Version: 'ctap2_1', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true, hasPrf: true },
  });
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });

/** A site: opens the wallet's window by name, sends `request` whenever the wallet says ready, acknowledges every hand-over, keeps what it hears. */
function sitePage(walletOrigin: string): string {
  return `<!doctype html><meta charset="utf-8"><title>Site</title><button id="open">Open</button><button id="ask">Ask</button><script>
window.heard = [];
let popup = null;
window.addEventListener('message', (event) => {
  if (event.source !== popup || event.origin !== '${walletOrigin}') return;
  window.heard.push(event.data);
  if (event.data.type === 'ready' && window.request) popup.postMessage(window.request, '${walletOrigin}');
  if (event.data.type === 'event' && event.data.event === 'signed') popup.postMessage({ protocol: 'stellar-wallet-popup', type: 'ack', id: event.data.id, txHash: event.data.data.txHash }, '${walletOrigin}');
});
document.getElementById('open').addEventListener('click', () => { popup = window.open('${walletOrigin}/welcome', 'manatee', 'popup,width=420,height=720'); });
document.getElementById('ask').addEventListener('click', () => { popup = window.open('${walletOrigin}/connect', 'manatee', 'popup,width=420,height=720'); });
</script>`;
}

test('a site has the wallet send its operation from its popup', async ({ page }) => {
  const origin = new URL(test.info().project.use.baseURL ?? 'http://localhost:5175').origin;
  const errors: string[] = [];
  await page.route(`${SITE}/`, (route) => route.fulfill({ contentType: 'text/html', body: sitePage(origin) }));
  await page.goto(`${SITE}/`);
  const [popup] = await Promise.all([page.waitForEvent('popup'), page.click('#open')]);
  popup.on('pageerror', (e) => errors.push(e.message));
  popup.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await virtualAuthenticator(popup);

  // A wallet, made in the window the site opened.
  await popup.getByRole('link', { name: 'Create a wallet' }).click();
  await popup.getByRole('checkbox', { name: 'I agree to the Terms of Use' }).check();
  await popup.getByRole('button', { name: 'Create passkey' }).click();
  const tapButton = popup.getByRole('button', { name: /Tap to continue/ });
  await Promise.race([tapButton.waitFor(), heading(popup, 'Save your recovery code').waitFor()]);
  if (await tapButton.isVisible()) await tapButton.click();
  await heading(popup, 'Save your recovery code').waitFor();
  await popup.getByRole('button', { name: 'Show the 24 words' }).click();
  const words = await popup.getByRole('list', { name: 'Your 24-word recovery code' }).locator('li').allTextContents();
  await popup.getByRole('button', { name: 'I have saved it' }).click();
  await heading(popup, 'Check your recovery code').waitFor();
  for (const input of await popup.getByRole('textbox', { name: /^Word \d+$/ }).all()) {
    const position = Number(((await input.getAttribute('id')) ?? '').replace(/^w/, ''));
    await input.fill(words[position - 1] ?? '');
  }
  await popup.getByRole('button', { name: 'Check words' }).click();
  await heading(popup, 'Activate your wallet').waitFor();
  const feeAccount = ((await popup.getByLabel('Relay account address').locator('.addr-text').textContent()) ?? '').replace(/\s+/g, '');
  await friendbot(feeAccount);
  const setUp = popup.getByRole('button', { name: 'Set up wallet' });
  const ready = heading(popup, 'Your wallet is ready');
  await Promise.race([setUp.waitFor({ timeout: 150_000 }), ready.waitFor({ timeout: 150_000 })]);
  if (await setUp.isVisible()) {
    await setUp.click();
    await heading(popup, 'Your wallet is set up').waitFor({ timeout: 120_000 });
    await popup.getByRole('button', { name: 'See your wallet' }).click();
  }
  await ready.waitFor({ timeout: 120_000 });
  await popup.getByRole('link', { name: 'Open my wallet' }).click();
  await popup.getByRole('link', { name: 'Receive' }).click();
  wallet = ((await popup.locator('.wallet-card .addr-text').textContent()) ?? '').replace(/\s+/g, '');
  expect(wallet).toMatch(/^C[A-Z2-7]{55}$/);

  // The site sends the same window to /connect with its request: an operation, sent by the wallet.
  const to = encodeAccountAddress(ed25519KeyPairFromSeed(crypto.getRandomValues(new Uint8Array(32))).publicKey);
  await friendbot(to);
  const operation = buildSiteOperation({ call: transferCall(local.nativeToken, wallet, to, 10_000_000n) });
  await page.evaluate(
    (request) => ((window as unknown as { request: unknown }).request = request),
    { protocol: 'stellar-wallet-popup', type: 'request', v: 1, id: 'req-1', method: 'submitOperations', params: { operations: [operation], opts: { networkPassphrase: local.networkPassphrase, address: wallet, requestId: 'pay-1' } }, sdk: { name: 'test', version: '0' } },
  );
  await page.click('#ask');
  // The wallet recognizes the native transfer. The underlying call is expandable.
  await expect(heading(popup, 'Send')).toBeVisible({ timeout: 30_000 });
  await expect(popup.getByRole('button', { name: 'Contract call' })).toBeVisible();
  await expect(popup.getByText('site.test')).toBeVisible();
  const confirm = popup.getByRole('button', { name: 'Confirm with passkey' });
  await expect(confirm).not.toHaveAttribute('aria-disabled', 'true', { timeout: 10_000 });
  const closed = popup.waitForEvent('close', { timeout: 120_000 });
  await confirm.click();
  await closed;

  const heard = (await page.evaluate(() => (window as unknown as { heard: { type: string; [k: string]: unknown }[] }).heard)).filter((m) => m.type !== 'ready' && m.type !== 'closing');
  const handed = heard.filter((m) => m.type === 'event') as unknown as { id: string; event: string; data: { txHash: string } }[];
  expect(handed[0]).toMatchObject({ id: 'req-1', event: 'signed' });
  expect(handed[0]?.data).not.toHaveProperty('signedTxXdr');
  // Answered once the network took it, with the site's requestId.
  expect(heard.at(-1)).toEqual({ protocol: 'stellar-wallet-popup', type: 'response', id: 'req-1', result: { requestId: 'pay-1' } });
  // It lands, under the hash handed over last.
  const cfg = configFromNetworkFile(local);
  const hash = handed.at(-1)?.data.txHash ?? '';
  await expect.poll(async () => (await cfg.rpc.getTransaction(hash)).status, { timeout: 60_000 }).toBe('SUCCESS');
  expect(errors).toEqual([]);
});
