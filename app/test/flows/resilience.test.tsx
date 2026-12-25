import { describe, expect, it } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { NEW_RECOVERY_CODE, SAMPLE_ACCOUNT } from '../../src/wallet/mock/fixtures';
import { click, createAndConfirm, heading, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;
const PROBLEM = 'Could not reach the network.';

async function sendForty() {
  await heading('Send XLM');
  await screen.findByText('1,284.50 XLM');
  type('To', SAMPLE_ACCOUNT);
  type('Amount', '40');
  await click('Review');
  await heading('You are sending');
  await click('Confirm with passkey');
  await tapPasskey();
}

describe('when the network cannot be reached', () => {
  it('home offers to try again', async () => {
    const { service } = renderApp('/home', { ...SIGNED_IN, flags: { networkDown: true } });
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    expect(screen.queryByText('1,284.50')).toBeNull();
    await click('Try again');
    expect(await screen.findByRole('alert')).toBeTruthy();
    service.setNetworkDown(false);
    await click('Try again');
    expect(await screen.findByText('1,284.50')).toBeTruthy();
    expect(screen.queryByText(PROBLEM)).toBeNull();
  });

  it('settings offers to try again', async () => {
    const { service } = renderApp('/settings', { ...SIGNED_IN, flags: { networkDown: true } });
    await heading('Settings');
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    expect(screen.queryByText('manatee#01')).toBeNull();
    service.setNetworkDown(false);
    await click('Try again');
    expect(await screen.findByText('manatee#01')).toBeTruthy();
  });

  it('sign-in offers to try again', async () => {
    const { service } = renderApp('/signin', { flags: { networkDown: true } });
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    service.setNetworkDown(false);
    await click('Try again');
    await tapPasskey();
    await heading('Balance');
  });

  it('says it in Chinese too', async () => {
    renderApp('/home', { ...SIGNED_IN, flags: { networkDown: true } }, 'zhHans');
    expect((await screen.findByRole('alert')).textContent).toBe('无法连接网络。');
    expect(screen.getByRole('button', { name: '重试' })).toBeTruthy();
  });
});

describe('after a reload', () => {
  it('picks up a submitted send and resubmits the same transaction', async () => {
    const first = renderApp('/send', { ...SIGNED_IN, flags: { sendNoAnswerOnce: true } });
    await sendForty();
    await heading('Not confirmed yet');
    const ticket = await first.service.getPendingSubmission();
    expect(ticket).toMatchObject({ kind: 'send', to: SAMPLE_ACCOUNT, amount: '400000000' });
    expect(JSON.parse(JSON.stringify(ticket))).toEqual(ticket);
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    await heading('Sent');
    expect(screen.getByText('40.00 XLM to GDXK…T2LM')).toBeTruthy();
    expect(await first.service.getPendingSubmission()).toBeNull();
    expect((await first.service.getBalances()).wallet).toBe(12_445_000_000n);
  });

  it('sends nothing once the authorisation has expired', async () => {
    const { service } = renderApp('/send', { ...SIGNED_IN, flags: { submissionExpiresOnce: true } });
    await sendForty();
    await heading('Not confirmed yet');
    await click('Try again');
    await heading('Not sent');
    expect(screen.getByText('It was not confirmed in time. Nothing was sent.')).toBeTruthy();
    expect((await service.getBalances()).wallet).toBe(12_845_000_000n);
    await click('Change amount', 'link');
    await heading('Send XLM');
  });

  it('picks up a submitted top-up', async () => {
    const first = renderApp('/top-up', { ...SIGNED_IN, fee: 'low', flags: { sendNoAnswerOnce: true } });
    await heading('Top up fee balance');
    await screen.findByText('1.20 XLM');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Not confirmed yet');
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    await heading('Fee balance topped up');
    expect(await screen.findByText('2.00 XLM')).toBeTruthy();
  });

  it('shows an unfinished addition with its steps, and finishes it', async () => {
    const first = renderApp('/settings/add-passkey', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await heading('Add a passkey');
    await click(/On this device/);
    type('Name', 'laptop key');
    await click('Create passkey');
    await createAndConfirm('laptop key');
    await heading('Confirm adding laptop key');
    await click('Confirm with passkey');
    await tapPasskey('Confirm with manatee#01');
    await heading('Adding laptop key did not finish');
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    await heading('Adding laptop key did not finish');
    await click('Try again');
    await heading('laptop key added');
    expect(await first.service.getPendingOperation()).toBeNull();
  });

  it('shows an unfinished removal in its sheet, and finishes it', async () => {
    const first = renderApp('/settings', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await screen.findByText('manatee#02');
    fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[1] as HTMLElement);
    await click('Remove passkey');
    await tapPasskey();
    await screen.findByRole('dialog', { name: 'Removing manatee#02 did not finish' });
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    const dialog = await screen.findByRole('dialog', { name: 'Removing manatee#02 did not finish' }, { timeout: 3000 });
    within(dialog).getByText('Removing passkey from wallet');
    await click('Try again');
    expect(await screen.findByText('manatee#02 removed. It can no longer open this wallet.')).toBeTruthy();
  });

  it('shows an unfinished recovery code replacement, and finishes it', async () => {
    const first = renderApp('/settings/recovery-code/replace', { ...SIGNED_IN, flags: { operationStopsOnce: true } });
    await heading('Replace your recovery code');
    await click('Show new recovery code');
    await heading('Write these 24 words down');
    await click('I have saved it');
    type('Word 4', NEW_RECOVERY_CODE[3] ?? '');
    type('Word 11', NEW_RECOVERY_CODE[10] ?? '');
    type('Word 19', NEW_RECOVERY_CODE[18] ?? '');
    await click('Check words');
    await heading('Switch to the new recovery code');
    await click('Confirm with passkey');
    await tapPasskey();
    await heading('Replacing the recovery code did not finish');
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    await heading('Replacing the recovery code did not finish');
    await click('Try again');
    await heading('New recovery code is active');
  });

  it('returns to a post-quantum switch with step 1 done', async () => {
    const first = renderApp('/settings/protection/pk-1?turn=on', SIGNED_IN);
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    first.unmount();

    renderApp('/home', {}, 'en', first.service);
    await heading('One more confirmation');
    await click('Stop and go back to how it was');
    await tapPasskey();
    await heading('Back to how it was');
    expect(await first.service.getPendingOperation()).toBeNull();
  });
});

describe('signing in to a passkey with two rules', () => {
  it('goes to the protection switch with step 1 done, and finishes it', async () => {
    renderApp('/signin', { flags: { signIn: 'protection-half-done' } });
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('One more confirmation');
    expect(screen.getByText('manatee#01 is still')).toBeTruthy();
    await click('Start step 2');
    await tapPasskey();
    await heading('Post-quantum protection is on');
  });
});

describe('what the wallet does not recognize', () => {
  it('lists custom rules without controls and calls the account Custom', async () => {
    renderApp('/settings', { ...SIGNED_IN, wallet: 'with-custom' });
    const name = await screen.findByText('team-policy');
    const card = name.closest('.card') as HTMLElement;
    expect(within(card).getByText('Custom')).toBeTruthy();
    expect(within(card).queryByRole('switch')).toBeNull();
    expect(within(card).queryByRole('button')).toBeNull();
    const overall = (await screen.findByText('Overall protection')).parentElement as HTMLElement;
    expect(within(overall).getByText('Custom')).toBeTruthy();
  });

  it('warns on home about unknown account code', async () => {
    renderApp('/home', { ...SIGNED_IN, unknownCode: true });
    expect(await screen.findByText('This wallet runs code Manatee Wallet does not recognize.')).toBeTruthy();
  });

  it('does not warn for known code', async () => {
    renderApp('/home', SIGNED_IN);
    await screen.findByText('1,284.50');
    expect(screen.queryByText(/does not recognize/)).toBeNull();
  });
});

describe('the network screen', () => {
  it('refuses an endpoint that is not HTTPS, but takes localhost in development', async () => {
    renderApp('/settings/network', SIGNED_IN);
    await heading('RPC server');
    fireEvent.click(await screen.findByRole('radio', { name: 'Custom' }));
    type('Server URL', 'http://rpc.example.org');
    await click('Save');
    expect(await screen.findByText('Enter a full address starting with https://')).toBeTruthy();
    type('Server URL', 'http://localhost:8000/rpc');
    await click('Save');
    expect(await screen.findByText('Connected to Mainnet. Saved.')).toBeTruthy();
  });
});

describe('after signing in again', () => {
  it('picks up a send submitted before the session ended', async () => {
    const first = renderApp('/send', { signedIn: true, flags: { sendNoAnswerOnce: true } });
    await sendForty();
    await heading('Not confirmed yet');
    first.unmount();
    first.service.endSessionForTest();

    renderApp('/signin', {}, 'en', first.service);
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('Sent');
  });
});
