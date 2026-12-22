// What names the network follows the build's: the header's tag, the
// explorer links, the endpoint messages.

import { describe, expect, it, vi } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { TESTNET } from '../../src/config/networks';
import { MockWalletService } from '../../src/wallet/mock/MockWalletService';
import { click, heading, renderApp, tapPasskey, type } from '../renderApp';

const SIGNED_IN = { signedIn: true } as const;

describe("the build's network", () => {
  it('names no network on mainnet, and links to the public explorer', async () => {
    renderApp('/home', SIGNED_IN);
    await heading('Balance');
    expect(screen.queryByText('Testnet')).toBeNull();
    expect(screen.getByRole('link', { name: 'View activity on StellarExpert' }).getAttribute('href')).toMatch(/^https:\/\/stellar\.expert\/explorer\/public\/contract\//);
  });

  it('names testnet in the header of every kind of screen, and links to the testnet explorer', async () => {
    renderApp('/home', SIGNED_IN, 'en', undefined, 'testnet');
    await heading('Balance');
    // Beside the brand, not beside Settings.
    expect(screen.getByText('Testnet').closest('.brand-line')?.textContent).toBe('Manatee WalletTestnet');
    expect(screen.getByRole('link', { name: 'View activity on StellarExpert' }).getAttribute('href')).toMatch(/^https:\/\/stellar\.expert\/explorer\/testnet\/contract\//);
    await click(/^Passkeys and settings/, 'link');
    await heading('Settings');
    expect(screen.getByText('Testnet')).toBeTruthy();
  });

  it('says only Testnet on the welcome screen, and 测试网 in Chinese', async () => {
    const first = renderApp('/welcome', {}, 'en', undefined, 'testnet');
    expect((await screen.findByText('Testnet')).closest('header')).toBeTruthy();
    expect(screen.queryByText(/Beta/)).toBeNull();
    first.unmount();
    renderApp('/welcome', {}, 'zhHans', undefined, 'testnet');
    // One tag: the network is not named twice.
    expect(await screen.findAllByText('测试网')).toHaveLength(1);
    expect(screen.queryByText(/测试版/)).toBeNull();
  });

  it('says only Beta on the mainnet welcome screen', async () => {
    renderApp('/welcome');
    expect(await screen.findByText('Beta')).toBeTruthy();
  });

  it('asks for testnet XLM on the activation screen, with a Testnet tag and a button for test XLM', async () => {
    renderApp('/create/activate', { creation: { stage: 'activate' }, flags: { noDeposit: true } }, 'en', undefined, 'testnet');
    await heading('Activate your wallet');
    expect(screen.getByText('Send testnet XLM to this address.')).toBeTruthy();
    expect(screen.getByText('Testnet only. Do not send real XLM here.')).toBeTruthy();
    expect(screen.queryByText(/exchange/)).toBeNull();
    expect(screen.queryByText(/^Start small/)).toBeNull();
    expect(screen.getByText('Testnet').className).toBe('network-name');
    await click('Get test XLM');
    await heading('Your XLM has arrived');
    expect(screen.getByText('10,000.00 XLM arrived')).toBeTruthy();
  });

  it('asks on the activation screen for what the wallet says the network needs', async () => {
    const service = new MockWalletService({ speed: 0, setup: { creation: { stage: 'activate' }, flags: { noDeposit: true } }, network: TESTNET });
    const waiting = await service.getActivation();
    if (waiting.state === 'arrived') throw new Error('nothing was sent yet');
    vi.spyOn(service, 'getActivation').mockResolvedValue({ ...waiting, minimum: TESTNET.amounts.activationMinimum });
    renderApp('/create/activate', {}, 'en', service, 'testnet');
    await heading('Activate your wallet');
    expect((await screen.findByText('Send at least')).parentElement?.textContent).toContain('500 XLM');
  });

  it('says when friendbot gave nothing', async () => {
    renderApp('/create/activate', { creation: { stage: 'activate' }, flags: { testXlmFailsOnce: true, noDeposit: true } }, 'en', undefined, 'testnet');
    await heading('Activate your wallet');
    await click('Get test XLM');
    expect((await screen.findByRole('alert')).textContent).toBe('Could not get test XLM.');
  });

  it('has no test XLM on mainnet, names exchanges, and says to start small', async () => {
    renderApp('/create/activate', { creation: { stage: 'activate' }, flags: { noDeposit: true } });
    await heading('Activate your wallet');
    const exchange = screen.getByText('From an exchange, choose the Stellar network (XLM).');
    const small = screen.getByText('Start small. Until setup is done, only this passkey in this browser can reach this XLM.');
    expect(exchange.nextElementSibling).toBe(small);
    expect(small.className).toBe('hint under-min');
    expect(screen.queryByRole('button', { name: 'Get test XLM' })).toBeNull();
  });

  it('has no explorer to link to on a local network', async () => {
    renderApp('/home', SIGNED_IN, 'en', undefined, 'local');
    await heading('Balance');
    expect(screen.getByText('Local')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'View activity on StellarExpert' })).toBeNull();
  });

  it("asks for an endpoint of the build's network", async () => {
    renderApp('/settings/network', SIGNED_IN, 'en', undefined, 'testnet');
    await heading('RPC server');
    fireEvent.click(await screen.findByRole('radio', { name: 'Custom' }));
    expect(await screen.findByText('It must be a Testnet RPC server, starting with https://')).toBeTruthy();
    type('Server URL', 'https://mainnet-rpc.example.org');
    await click('Save');
    expect(await screen.findByText('This RPC server is on another network. Manatee Wallet needs a Testnet RPC server.')).toBeTruthy();
  });
});

describe('links out of the wallet', () => {
  it('open in a new tab, so leaving never ends the session in this one', async () => {
    renderApp('/home', { signedIn: true });
    const link = await screen.findByRole('link', { name: /StellarExpert/ });
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('include the recovery tool on the welcome screen, on its own site', async () => {
    renderApp('/welcome');
    const link = await screen.findByRole('link', { name: 'Recovery tool' });
    expect(link.getAttribute('href')).toBe('https://recovery.manateewallet.com');
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('rel')).toBe('noopener noreferrer');
  });
});

describe('the RPC server, signed out', () => {
  it('is offered on the welcome screen when the RPC server does not answer, and back', async () => {
    renderApp('/welcome', { flags: { networkDown: true } });
    expect((await screen.findByRole('alert')).textContent).toBe('Could not reach the network.');
    await click('Use another RPC server', 'link');
    await heading('RPC server');
    await click('Back', 'link');
    await heading('A Stellar wallet you open with a passkey');
  });

  it('is not on the welcome screen otherwise, which has no footer at all', async () => {
    renderApp('/welcome');
    await heading('A Stellar wallet you open with a passkey');
    expect(await screen.findByRole('button', { name: 'Sign in with a passkey' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'RPC server' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Use another RPC server' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'GitHub' })).toBeNull();
  });

  it('is reachable from a network problem while signing in', async () => {
    renderApp('/signin', { flags: { networkDown: true } });
    await click('Sign in with a passkey');
    await tapPasskey();
    await click('Use another RPC server', 'link');
    await heading('RPC server');
  });
});
