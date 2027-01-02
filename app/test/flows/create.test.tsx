import { describe, expect, it } from 'vitest';
import { act, fireEvent, screen, within } from '@testing-library/react';
import { checkRecoveryCode } from '@manatee/core';
import { xlm } from '../../src/lib/amount';
import { MAINNET } from '../../src/config/networks';
import { FIRST_RECOVERY_CODE, NEW_RECOVERY_CODE } from '../../src/wallet/mock/fixtures';
import { MockWalletService, type MockSetup } from '../../src/wallet/mock/MockWalletService';
import { agreeToTerms, click, heading, history, renderApp, tapPasskey, type } from '../renderApp';

/** A network without the ML-DSA passkey verifier and key registry. */
const NO_ML_DSA = { ...MAINNET, contracts: { ...MAINNET.contracts, mlDsaPasskeyVerifier: null, keyRegistry: null } };
const withoutMlDsa = (path: string, setup: MockSetup = {}) => renderApp(path, {}, 'en', new MockWalletService({ speed: 0, setup, network: NO_ML_DSA }));

const TESTED = ['iPhone, Mac: Safari or Chrome, with iCloud Keychain or 1Password', 'Android: Chrome, with Google Password Manager', 'Windows, Linux: Chrome, with Google Password Manager', 'Security key: YubiKey 5 series, with Chrome or Firefox, on all of the above'];

/** From the recovery code to a ready wallet: the words typed back, the mock's XLM, setup. */
async function finishCreation(): Promise<void> {
  await heading('Save your recovery code');
  await click('Show the 24 words');
  await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '');
  await click('I have saved it');
  await heading('Check your recovery code');
  for (const n of [3, 11, 19]) type(`Word ${n}`, FIRST_RECOVERY_CODE[n - 1] ?? '');
  await click('Check words');
  await heading('Your wallet is ready');
}

/** Settings after creation: the P-256 first passkey with post-quantum protection on, and the wallet Post-quantum. */
async function expectHardenedP256(): Promise<void> {
  act(() => history.navigate?.('/settings'));
  await heading('Settings');
  const card = (await screen.findByText('manatee#01')).closest('.card') as HTMLElement;
  expect(within(card).getByText('P-256 + ML-DSA-87')).toBeTruthy();
  expect(within(card).getByRole('switch', { name: 'Post-quantum protection for manatee#01' }).getAttribute('aria-checked')).toBe('true');
  expect(within(document.querySelector('.overall') as HTMLElement).getByText('Post-quantum')).toBeTruthy();
}

describe('creating a wallet', () => {
  it('shows real BIP-39 recovery codes', () => {
    expect(checkRecoveryCode(FIRST_RECOVERY_CODE.join(' ')).valid).toBe(true);
    expect(checkRecoveryCode(NEW_RECOVERY_CODE.join(' ')).valid).toBe(true);
    expect(FIRST_RECOVERY_CODE).toHaveLength(24);
  });

  it('goes from welcome to a ready wallet with an ML-DSA-87 passkey, through a stopped setup', async () => {
    const { service } = renderApp('/welcome', { flags: { setupStopsOnce: true } });

    await heading('A Stellar wallet you open with a passkey');
    await click('Create a wallet', 'link');

    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    // The network takes ML-DSA passkeys: asked for alone, and made.
    expect(service.creationRequests).toEqual(['ML-DSA-87']);

    // The recovery code: covered, and no way on until it is shown.
    await heading('Save your recovery code');
    const saved = screen.getByRole('button', { name: 'I have saved it' });
    expect(saved.getAttribute('aria-disabled')).toBe('true');
    await click('Show the 24 words');
    await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '');
    const words = within(screen.getByRole('list', { name: 'Your 24-word recovery code' }))
      .getAllByRole('listitem')
      .map((li) => li.textContent ?? '');
    expect(words).toHaveLength(24);
    await click('I have saved it');

    // Typed back: a wrong word first.
    await heading('Check your recovery code');
    type('Word 3', words[2] ?? '');
    type('Word 11', 'pillow');
    type('Word 19', words[18] ?? '');
    await click('Check words');
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Word 11 does not match your recovery code. Count along your copy again to find word 11.');
    expect(screen.getByLabelText('Word 11').getAttribute('aria-invalid')).toBe('true');
    type('Word 11', words[10] ?? '');
    await click('Check words');

    // Activation: the mock's XLM arrives after a few polls.
    await heading('Activate your wallet');
    expect(screen.getByText('Send at least')).toBeTruthy();
    await heading('Your XLM has arrived');
    expect(screen.getByText('≈ 21.50 XLM')).toBeTruthy();
    expect(screen.getByText('25.00 XLM arrived')).toBeTruthy();
    expect(screen.getByText('The rest stays in your Relay account for network fees.')).toBeTruthy();
    // Setup starts by itself; it stops at the fee account once, and trying again finishes it.
    expect(screen.queryByRole('button', { name: 'Set up wallet' })).toBeNull();
    expect((await screen.findByRole('alert')).textContent).toBe('Setup stopped before it finishedYour XLM is safe. Try again to continue.');
    await click('Try again');

    await heading('Your wallet is ready');
    expect((await screen.findByText('21.50')).textContent).toBe('21.50 XLM');
    expect(screen.getByText(/set aside for fees/).textContent).toBe('2.00\u00a0XLM set aside for fees');
    await click('Open my wallet', 'link');
    await heading('Balance');
    expect(await screen.findByText('21.50')).toBeTruthy();

    act(() => history.navigate?.('/settings'));
    await heading('Settings');
    const card = (await screen.findByText('manatee#01')).closest('.card') as HTMLElement;
    expect(within(card).getByText('ML-DSA-87')).toBeTruthy();
    // Post-quantum by itself: no switch, no hardening.
    expect(within(card).queryByRole('switch')).toBeNull();
    expect(within(document.querySelector('.overall') as HTMLElement).getByText('Post-quantum')).toBeTruthy();
  });

  it('shows the full wallet balance and the actual amount set aside for fees in Chinese', async () => {
    renderApp('/create/ready', { signedIn: true, balance: xlm(9_996, 6_969_245), fee: 'low' }, 'zhHans');
    await heading('钱包已就绪');
    expect((await screen.findByText('9,996.6969245')).textContent).toBe('9,996.6969245 XLM');
    expect(screen.getByText(/用于支付手续费/).textContent).toBe('另有 0.82\u00a0XLM 用于支付手续费');
  });

  it('lets the hardened P-256 first passkey turn its protection off', async () => {
    renderApp('/create', { flags: { mlDsaRefused: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    await finishCreation();
    await expectHardenedP256();
    fireEvent.click(screen.getByRole('switch', { name: 'Post-quantum protection for manatee#01' }));
    await heading('Turn off post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    await click('Start step 2');
    await tapPasskey();
    await heading('Post-quantum protection is off');
    act(() => history.navigate?.('/settings'));
    await heading('Settings');
    const card = (await screen.findByText('manatee#01')).closest('.card') as HTMLElement;
    expect(within(card).getByText('P-256')).toBeTruthy();
    expect(within(document.querySelector('.overall') as HTMLElement).getByText('Standard')).toBeTruthy();
  });

  it('goes straight on with a P-256 passkey when the password manager picks P-256 from the list', async () => {
    const { service } = renderApp('/create', { flags: { mlDsaRefused: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    expect(screen.queryByText('No post-quantum passkey was created.')).toBeNull();
    await tapPasskey();
    await finishCreation();
    expect(service.creationRequests).toEqual(['ML-DSA-87']);
    await expectHardenedP256();
  });

  it('offers P-256 when the password manager fails on the list, and makes one on that tap', async () => {
    const { service } = renderApp('/create', { flags: { createPasskeyCancelledOnce: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    expect(await screen.findByText('No post-quantum passkey was created.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Create your passkey' })).toBeTruthy();
    // Nothing more is asked for without a tap.
    expect(service.creationRequests).toEqual(['ML-DSA-87']);
    expect(screen.queryByRole('button', { name: /Confirm with your passkey/ })).toBeNull();
    await click('Use a standard passkey instead');
    expect(service.creationRequests).toEqual(['ML-DSA-87', 'P-256']);
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    await finishCreation();
    await expectHardenedP256();
  });

  it('tries ML-DSA-87 again after a cancelled attempt', async () => {
    const { service } = renderApp('/create', { flags: { createPasskeyCancelledOnce: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await screen.findByText('No post-quantum passkey was created.');
    await click('Try again');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    await heading('Save your recovery code');
    expect(service.creationRequests).toEqual(['ML-DSA-87', 'ML-DSA-87']);
  });

  it('asks for a P-256 passkey on a network without ML-DSA passkeys', async () => {
    const { service } = withoutMlDsa('/create');
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    await heading('Save your recovery code');
    expect(service.creationRequests).toEqual(['P-256']);
  });

  it('takes only the three asked words: there is no pasting the whole code', async () => {
    renderApp('/create/verify', { creation: { stage: 'recovery-code' } });
    await heading('Check your recovery code');
    expect(screen.queryByRole('button', { name: 'Paste the whole code' })).toBeNull();
    expect(screen.queryByLabelText('Recovery code')).toBeNull();
    expect(await screen.findAllByRole('textbox')).toHaveLength(3);
  });

  it('shows no word of the code before Show is tapped', async () => {
    renderApp('/create/recovery-code', { creation: { stage: 'recovery-code' } });
    await heading('Save your recovery code');
    const list = screen.getByRole('list', { hidden: true });
    expect(FIRST_RECOVERY_CODE.some((w) => list.textContent?.includes(w))).toBe(false);
    await click('Show the 24 words');
    expect(await screen.findByText(FIRST_RECOVERY_CODE[0] ?? '')).toBeTruthy();
  });

  it('asks for one more passkey confirmation when the check expired, never for the recovery code', async () => {
    renderApp('/create/setting-up', { creation: { stage: 'setup', received: xlm(25) }, flags: { setupNeedsPasskey: true } });
    await heading('Setting up your wallet');
    await tapPasskey();
    await heading('Your wallet is set up');
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('continues an unfinished setup from the welcome screen', async () => {
    renderApp('/welcome', { creation: { stage: 'resume', received: xlm(3) } });
    await heading('A Stellar wallet you open with a passkey');
    expect(await screen.findByText('A wallet on this device is waiting to be activated')).toBeTruthy();
    // The passkey is asked for on this screen, inside the tap.
    await click('Continue setup');
    expect(screen.getByRole('heading', { name: 'A Stellar wallet you open with a passkey' })).toBeTruthy();
    await tapPasskey();
    await heading('Your wallet is not activated yet');
    expect(screen.getByText('3.00 XLM')).toBeTruthy();
    await click('Continue activation');
    await heading('Activate your wallet');
  });

  it('stops on an unsupported browser, before and after creating', async () => {
    const first = renderApp('/create', { flags: { environmentSupported: false } });
    await heading('This browser is not supported');
    expect(screen.getByText('Manatee Wallet cannot create or open a wallet here.')).toBeTruthy();
    // Device, browser and password manager, and only the tested ones.
    expect(screen.getByRole('heading', { name: 'Tested and working' })).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(TESTED);
    first.unmount();

    renderApp('/create', { flags: { prfAfterCreate: false } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    // An ML-DSA-87 passkey it cannot use: a P-256 one may do.
    await screen.findByText('No post-quantum passkey was created.');
    await click('Use a standard passkey instead');
    await tapPasskey();
    await heading('Confirm once more');
    await tapPasskey();
    // The browser is fine: where the passkey was saved is not.
    await heading('This passkey cannot be used');
    expect(
      screen.getByText('The password manager where you saved it does not support what the wallet needs, so no wallet was made. Create a new passkey in another password manager.'),
    ).toBeTruthy();
    expect(screen.getAllByRole('listitem').map((li) => li.textContent)).toEqual(TESTED);
    expect(screen.queryByText(/browser/i)).toBeNull();
  });

  it('asks for the Terms of Use before the first passkey, and keeps no answer', async () => {
    const { service, unmount } = renderApp('/create');
    await heading('Create your passkey');
    const box = screen.getByRole('checkbox', { name: 'I agree to the Terms of Use' }) as HTMLInputElement;
    const button = screen.getByRole('button', { name: 'Create passkey' }) as HTMLButtonElement;
    expect(box.checked).toBe(false);
    expect(button.disabled).toBe(true);
    fireEvent.click(button);
    expect(service.creationRequests).toEqual([]);
    // The whole sentence is the box's label; its link opens the terms in a new tab.
    const link = screen.getByRole('link', { name: 'Terms of Use' });
    expect(link.getAttribute('href')).toBe('https://manateewallet.com/terms');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
    expect(link.closest('label')).toBe(box.closest('label'));
    fireEvent.click(box);
    expect(button.disabled).toBe(false);
    fireEvent.click(box);
    expect(button.disabled).toBe(true);
    fireEvent.click(box);
    unmount();
    // Opened again: unticked.
    renderApp('/create');
    await heading('Create your passkey');
    expect((screen.getByRole('checkbox', { name: 'I agree to the Terms of Use' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('button', { name: 'Create passkey' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('asks no second time once a passkey was tried: not after ML-DSA made nothing', async () => {
    renderApp('/create', { flags: { createPasskeyCancelledOnce: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await screen.findByRole('button', { name: 'Use a standard passkey instead' });
    expect(screen.queryByRole('checkbox')).toBeNull();
  });

  it('shows the cancelled state when the passkey is not created', async () => {
    withoutMlDsa('/create', { flags: { createPasskeyCancelledOnce: true } });
    await heading('Create your passkey');
    agreeToTerms();
    await click('Create passkey');
    await tapPasskey();
    await heading('The passkey was not created');
    // The app's own Cancel goes back to the start instead.
    await click('Create passkey');
    await heading('Create your passkey');
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByRole('button', { name: 'Create passkey' })).toBeTruthy();
  });

  it.each([
    '/create/ready', '/home', '/send', '/send/review', '/send/status', '/receive', '/top-up',
    '/settings', '/settings/add-passkey', '/settings/add-device', '/settings/protection/pk-1?turn=on',
    '/settings/recovery-code', '/settings/recovery-code/replace', '/settings/fee-account',
  ])('redirects signed-out visitors from %s to the welcome screen', async (path) => {
    renderApp(path);
    await heading('A Stellar wallet you open with a passkey');
  });

  it('resumes the current creation stage when a later step is opened directly', async () => {
    renderApp('/create/activate', { creation: { stage: 'recovery-code' } });
    await heading('Save your recovery code');
  });
});

describe('setup that loses the network at its end', () => {
  it('stops with Try again instead of running forever, and finishes on Try again', async () => {
    renderApp('/create/setting-up', { creation: { stage: 'setup', received: xlm(25) }, flags: { setupNetworkDownOnce: true } });
    await heading('Setup stopped before it finished');
    await click('Try again');
    await heading('Your wallet is set up');
  });
});
