// The real wallet in Chrome on the local network (or on testnet, when asked
// for by name), through the screens only:
// create a wallet, fund its fee account from here, watch it activate, send
// XLM, reload, sign in again. Passkeys come from Chrome's virtual
// authenticator (resident keys, user verification, PRF).

import { encodeAccountAddress, ed25519KeyPairFromSeed } from '@manatee/core';
import type { NetworkFile } from '@manatee/chain';
import { expect, test, type Page } from '@playwright/test';
import { mintTestAsset, type TestAssetFile } from './testAsset';

interface LocalNetwork extends NetworkFile, TestAssetFile {
  rpcUrl: string;
  friendbotUrl: string;
}

let local: LocalNetwork;

test.beforeAll(async () => {
  // The config copies the network file in beside the build, as local-network.json.
  const base = test.info().project.use.baseURL ?? 'http://localhost:5175';
  local = (await (await fetch(`${base}/local-network.json`)).json()) as LocalNetwork;
  // Testnet only from the testnet config (npm run test:browser:testnet), which is asked for by name.
  const allowed = test.info().project.name === 'testnet' ? /^https:\/\/soroban-testnet\.stellar\.org\b/ : /^http:\/\/(localhost|127\.0\.0\.1)[:/]/;
  if (!allowed.test(local.rpcUrl)) throw new Error(`refusing to run against ${local.rpcUrl}`);
});

async function friendbot(address: string): Promise<void> {
  const response = await fetch(`${local.friendbotUrl}?addr=${encodeURIComponent(address)}`);
  if (!response.ok) throw new Error(`friendbot ${response.status}`);
}

async function virtualAuthenticator(page: Page): Promise<void> {
  const client = await page.context().newCDPSession(page);
  await client.send('WebAuthn.enable', { enableUI: false });
  await client.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      ctap2Version: 'ctap2_1',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
}

/** Taps the passkey panel when its ceremony waits for a tap. */
async function tapPanel(page: Page): Promise<void> {
  await page.getByRole('button', { name: /Tap to continue/ }).click();
}

const heading = (page: Page, name: string | RegExp) => page.getByRole('heading', { level: 1, name });

/**
 * Records every navigator.credentials call made outside a tap's handling:
 * between a click (or the submit it causes) reaching the window first and
 * leaving it last. A call after an await that followed the tap lands outside,
 * where iPhone Safari would not show the passkey prompt.
 */
async function watchTaps(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const record: string[] = [];
    const calls: string[] = [];
    (window as unknown as { tapViolations: string[]; tapCalls: string[] }).tapViolations = record;
    (window as unknown as { tapViolations: string[]; tapCalls: string[] }).tapCalls = calls;
    let handling = 0;
    for (const type of ['click', 'submit']) {
      window.addEventListener(type, () => (handling += 1), true);
      window.addEventListener(type, () => (handling -= 1), false);
    }
    const credentials = navigator.credentials;
    for (const name of ['get', 'create'] as const) {
      const original = credentials[name].bind(credentials);
      Object.defineProperty(credentials, name, {
        configurable: true,
        value: (options?: CredentialRequestOptions & CredentialCreationOptions) => {
          calls.push(`${name} ${location.pathname}`);
          if (handling <= 0) record.push(`credentials.${name} outside a tap (${location.pathname})`);
          return original(options);
        },
      });
    }
  });
}

/** A confirm button waits (aria-disabled) until its passkey action is prepared; then the tap. */
async function tapWhenReady(page: Page, name: string): Promise<void> {
  const button = page.getByRole('button', { name, exact: true });
  await expect(button).not.toHaveAttribute('aria-disabled', 'true', { timeout: 30_000 });
  await button.click();
}

test('create, activate, send, reload and sign in again', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error') errors.push(m.text());
  });
  await virtualAuthenticator(page);
  await watchTaps(page);

  await page.goto('/welcome');
  await page.getByRole('link', { name: 'Create a wallet' }).click();
  await heading(page, 'Create your passkey').waitFor();
  await page.getByRole('checkbox', { name: 'I agree to the Terms of Use' }).check();

  // From the first tap to "Your wallet is ready".
  const started = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => (marks[name] = Math.round((Date.now() - started) / 100) / 10);

  await page.getByRole('button', { name: 'Create passkey' }).click();
  // After the wait before confirming (CONFIRM_AFTER_CREATE_MS), the confirmation may pass too fast to see.
  await Promise.race([heading(page, 'Confirm once more').waitFor(), heading(page, 'Save your recovery code').waitFor()]);
  // The confirmation starts by itself where the browser allows it (Chrome does); a tap on the panel otherwise.
  const tapButton = page.getByRole('button', { name: /Tap to continue/ });
  await Promise.race([tapButton.waitFor(), heading(page, 'Save your recovery code').waitFor()]);
  if (await tapButton.isVisible()) await tapPanel(page);
  await heading(page, 'Save your recovery code').waitFor();
  mark('passkey');

  await page.getByRole('button', { name: 'Show the 24 words' }).click();
  const words = await page.getByRole('list', { name: 'Your 24-word recovery code' }).locator('li').allTextContents();
  expect(words).toHaveLength(24);
  await page.getByRole('button', { name: 'I have saved it' }).click();
  await heading(page, 'Check your recovery code').waitFor();
  for (const input of await page.getByRole('textbox', { name: /^Word \d+$/ }).all()) {
    const label = (await input.getAttribute('id')) ?? '';
    const position = Number(label.replace(/^w/, ''));
    await input.fill(words[position - 1] ?? '');
  }
  await page.getByRole('button', { name: 'Check words' }).click();
  await heading(page, 'Activate your wallet').waitFor();
  mark('recovery code');

  // The address as screen readers get it (the cells beside it are hidden from them).
  const feeAccount = ((await page.getByLabel('Relay account address').locator('.addr-text').textContent()) ?? '').replace(/\s+/g, '');
  expect(feeAccount).toMatch(/^G[A-Z2-7]{55}$/);
  await friendbot(feeAccount);
  mark('funded');
  // With fresh checks, setup runs by itself once the XLM arrives; otherwise "Set up wallet" starts it.
  const setUp = page.getByRole('button', { name: 'Set up wallet' });
  const ready = heading(page, 'Your wallet is ready');
  await Promise.race([setUp.waitFor({ timeout: 150_000 }), ready.waitFor({ timeout: 150_000 })]);
  mark('arrived');
  if (await setUp.isVisible()) {
    await setUp.click();
    await heading(page, 'Your wallet is set up').waitFor({ timeout: 120_000 });
    await page.getByRole('button', { name: 'See your wallet' }).click();
  }
  await ready.waitFor({ timeout: 120_000 });
  mark('ready');
  console.log(`creation: ${JSON.stringify(marks)} (seconds from the first tap)`);

  await page.getByRole('link', { name: 'Open my wallet' }).click();
  await page.getByRole('link', { name: 'Send' }).waitFor();
  await expect(page.locator('.balance .amount')).toHaveText(/^[\d,]+\.\d+/);

  // Two transactions with a memo and a single passkey prompt (counted below).
  const seed = crypto.getRandomValues(new Uint8Array(32));
  const to = encodeAccountAddress(ed25519KeyPairFromSeed(seed).publicKey);
  await friendbot(to);
  await page.getByRole('link', { name: 'Send' }).click();
  await heading(page, 'Send XLM').waitFor();
  await page.getByLabel('To', { exact: true }).fill(to);
  const relay = page.getByRole('switch', { name: 'To an exchange, or with a memo' });
  await expect(relay).not.toBeChecked();
  await relay.click();
  await page.getByLabel('Memo', { exact: true }).fill('4417229');
  await page.getByLabel('Amount').fill('25');
  await page.getByRole('button', { name: 'Review' }).click();
  await expect(page.getByText('4417229')).toBeVisible();
  await tapWhenReady(page, 'Confirm with passkey');
  await heading(page, 'Sent').waitFor({ timeout: 90_000 });

  // A listed asset (TEST on the local network): received, shown on home, refused for an account
  // without a trustline for it, sent to a contract. Not on testnet, which has no test asset of ours.
  const withAsset = local.assets?.[0] !== undefined && local.fixtures?.testAssetIssuerSecret !== undefined;
  if (withAsset) {
    await page.getByRole('link', { name: 'Back to home' }).click();
    await page.getByRole('link', { name: 'Receive' }).click();
    const wallet = ((await page.locator('.wallet-card .addr-text').textContent()) ?? '').replace(/\s+/g, '');
    expect(wallet).toMatch(/^C[A-Z2-7]{55}$/);
    await page.getByRole('switch', { name: 'Sender needs a G address' }).click();
    await expect(page.locator('.wallet-card .addr-text')).toHaveText(feeAccount);
    await expect(page.locator('.takes li').first()).toHaveText('XLM');
    await page.getByRole('button', { name: 'Add an asset' }).click();
    await page.getByRole('button', { name: /^TEST/ }).click();
    // TEST's icon is the letter T, hidden from assistive technology.
    await expect(page.locator('.takes li')).toContainText(['XLM', 'TEST'], { timeout: 30_000 });
    await mintTestAsset(local, wallet, 400_000_000n);
    await page.getByRole('link', { name: 'Home' }).click();
    const row = page.getByRole('link', { name: /^TEST/ });
    await expect(row).toContainText('localhost', { timeout: 30_000 });
    await expect(row).toContainText('40.00');
    await row.click();
    await heading(page, 'Send TEST').waitFor();
    // The XLM recipient has no trustline for TEST.
    await page.getByLabel('To', { exact: true }).fill(to);
    await page.getByLabel('Amount').fill('10');
    await page.getByRole('button', { name: 'Review' }).click();
    await page.getByText('This account can’t receive TEST · localhost yet.').waitFor();
    await page.getByLabel('To', { exact: true }).fill(local.contracts.recoveryIndex);
    await page.getByRole('button', { name: 'Review' }).click();
    await heading(page, 'You are sending').waitFor();
    await expect(page.locator('.review-asset > span:not(.coin)')).toHaveText('TEST · localhost');
    await tapWhenReady(page, 'Confirm with passkey');
    await heading(page, 'Sent').waitFor({ timeout: 90_000 });
    await expect(page.locator('.what')).toHaveText(/^10\.00 TEST to C/);
  }

  // Rename the passkey: a sheet whose Save is prepared as the name is typed.
  await page.getByRole('link', { name: 'Back to home' }).click();
  await page.getByRole('link', { name: 'Passkeys and settings' }).click();
  await heading(page, 'Settings').waitFor();
  if (withAsset) {
    await page.getByRole('link', { name: /^Relay account/ }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).click();
    await page.getByRole('button', { name: 'Remove TEST' }).click();
    await expect(page.getByRole('status')).toHaveText('TEST removed.', { timeout: 30_000 });
    await expect(page.locator('.relay-assets li')).toHaveCount(1);
    await page.getByRole('link', { name: 'Settings' }).click();
  }
  await page.getByRole('button', { name: 'Rename', exact: true }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('phone');
  await tapWhenReady(page, 'Save name');
  await page.getByText('Name saved. phone is now visible on the network.').waitFor({ timeout: 90_000 });

  // Asked with ML-DSA first: post-quantum either way. Chrome's virtual authenticator made an ML-DSA-87
  // passkey (2026-12-09); one that makes P-256 gets rule 0 hardened from the start, which the person can turn off.
  const alg = ((await page.locator('.alg').first().textContent()) ?? '').trim();
  console.log(`asked with ML-DSA first, the virtual authenticator made: ${alg}`);
  expect(['ML-DSA-87', 'P-256 + ML-DSA-87']).toContain(alg);
  await expect(page.locator('.overall .tag')).toHaveText('Post-quantum');
  const hardened = alg === 'P-256 + ML-DSA-87';
  if (hardened) {
    // Post-quantum protection off: two steps, each prepared before its tap.
    await page.getByRole('switch', { name: /Post-quantum protection/ }).first().click();
    await heading(page, 'Turn off post-quantum protection for phone').waitFor();
    await tapWhenReady(page, 'Start step 1');
    await heading(page, 'One more confirmation').waitFor({ timeout: 90_000 });
    await tapWhenReady(page, 'Start step 2');
    await heading(page, 'Post-quantum protection is off').waitFor({ timeout: 90_000 });
  } else {
    // An ML-DSA passkey is post-quantum by itself: no switch.
    await expect(page.getByRole('switch', { name: /Post-quantum protection/ })).toHaveCount(0);
  }

  // A reload ends the session; signing in brings the wallet back.
  // Every passkey prompt so far started inside a tap's handling.
  const watched = await page.evaluate(() => {
    const w = window as unknown as { tapViolations: string[]; tapCalls: string[] };
    return { violations: w.tapViolations, calls: w.tapCalls.map((c) => c.replace(/\/protection\/.*/, '/protection')) };
  });
  // The one prompt allowed to start by itself: the confirmation right after creating the passkey.
  expect(watched.violations.filter((v) => v !== 'credentials.get outside a tap (/create)')).toEqual([]);
  // Creating, confirming once more (the panel's tap), sending (XLM, then TEST), renaming (a form submit), protection steps 1 and 2 (P-256).
  expect(watched.calls).toEqual(['create /create', 'get /create', 'get /send/review', ...(withAsset ? ['get /send/review'] : []), 'get /settings', ...(hardened ? ['get /settings/protection', 'get /settings/protection'] : [])]);

  await page.reload();
  await heading(page, 'A Stellar wallet you open with a passkey').waitFor();
  // Signing in starts from the welcome screen's button: the prompt is the tap's answer.
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  // Nothing left to finish: straight to the wallet, the passkey's key read back from the chain (the registry for ML-DSA).
  await page.getByRole('link', { name: 'Send' }).waitFor({ timeout: 60_000 });
  await expect(page.getByRole('region', { name: 'Passkey' })).toContainText('phone');

  expect(errors).toEqual([]);
  expect(await page.evaluate(() => (window as unknown as { tapViolations: string[] }).tapViolations)).toEqual([]);
  // The calls since the last page load (sign-in) were all seen by the watch.
  expect(await page.evaluate(() => (window as unknown as { tapCalls: string[] }).tapCalls)).toHaveLength(1);
});
