import { describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;
const PROBLEM = 'Could not reach the network.';
const PANEL = { name: /Confirm with your passkey/ };

async function openRename() {
  await heading('Settings');
  await screen.findByText('manatee#02');
  fireEvent.click(screen.getAllByRole('button', { name: 'Rename' })[0] as HTMLElement);
  await screen.findByRole('dialog', { name: 'Rename manatee#01' });
  type('Name', 'phone');
  await click('Save name');
  await tapPasskey();
}

describe('an account change the network did not confirm', () => {
  it('renaming: Try again resubmits the same signed change, no passkey', async () => {
    const { service } = renderApp('/settings', { ...SIGNED_IN, flags: { accountChangeNoAnswerOnce: true } });
    await openRename();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    await click('Try again');
    expect(await screen.findByText('Name saved. phone is now visible on the network.')).toBeTruthy();
    expect(screen.queryByRole('button', PANEL)).toBeNull();
    expect((await service.listRules())[0]).toMatchObject({ name: 'phone' });
  });

  it('renaming: once expired, Try again starts over and asks for the passkey', async () => {
    renderApp('/settings', { ...SIGNED_IN, flags: { accountChangeExpiresOnce: true } });
    await openRename();
    await screen.findByRole('alert');
    await click('Try again');
    // Back on the form: the tap on Save starts the passkey prompt.
    await click('Save name');
    await tapPasskey();
    expect(await screen.findByText('Name saved. phone is now visible on the network.')).toBeTruthy();
  });

  it('post-quantum step 1: Try again lands the same step', async () => {
    renderApp('/settings/protection/pk-1?turn=on', { ...SIGNED_IN, flags: { accountChangeNoAnswerOnce: true } });
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    await click('Try again');
    await heading('One more confirmation');
  });

  it('post-quantum step 2: once expired, Try again asks for the passkey again', async () => {
    const { service } = renderApp('/settings/protection/pk-1?turn=on', SIGNED_IN);
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    service.reset({ signedIn: true, flags: { accountChangeExpiresOnce: true } });
    await click('Start step 2');
    await tapPasskey();
    await screen.findByRole('alert');
    await click('Try again');
    // Back to the step's button: its tap starts the passkey prompt.
    await click('Start step 2');
    await tapPasskey();
    await heading('Post-quantum protection is on');
  });

  it('undoing step 1: Try again lands the undo', async () => {
    const { service } = renderApp('/settings/protection/pk-1?turn=on', SIGNED_IN);
    await heading('Turn on post-quantum protection for manatee#01');
    await click('Start step 1');
    await tapPasskey();
    await heading('One more confirmation');
    service.reset({ signedIn: true, flags: { accountChangeNoAnswerOnce: true } });
    await click('Stop and go back to how it was');
    await tapPasskey();
    await screen.findByRole('alert');
    await click('Try again');
    await heading('Back to how it was');
  });

  it('moving XLM out: Try again sends again', async () => {
    renderApp('/signin', { flags: { signIn: 'other-device', moveOutNoAnswerOnce: true } });
    await heading('Sign in with your passkey');
    await click('Sign in with a passkey');
    await tapPasskey();
    await heading('Finish setup on the device where you started');
    await click('Move XLM out');
    type('Send to', 'GDXKUJZDEGXDNCF32EPF3DHODZDOCIS2ILERNJFDBP4CAZQOIUCMT2LM');
    await click('Send 11.00\u00a0XLM');
    expect((await screen.findByRole('alert')).textContent).toBe(PROBLEM);
    await click('Try again');
    await heading('A Stellar wallet you open with a passkey');
  });
});
