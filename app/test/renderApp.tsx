import { expect } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { AppProviders, AppRoutes } from '../src/app/App';
import { MockWalletService, type MockSetup } from '../src/wallet/mock/MockWalletService';
import type { Locale } from '../src/i18n';
import { MockScanner, type MockScannerOptions } from '../src/device/MockScanner';
import type { QrScanner } from '../src/device/scanner';
import { networkConfig, type NetworkId } from '../src/config/networks';

/**
 * The whole app at one path, against a mock wallet with no waits. The camera
 * a page starts by itself stays off unless `scannerOptions` asks for it; a tap
 * on a scanner box reads the mock's sample at once. `camera`: a scanner to use
 * instead of the mock (a CameraScanner with a fake camera).
 */
export function renderApp(path: string, setup: MockSetup = {}, locale: Locale | undefined = 'en', existing?: MockWalletService, network: NetworkId = 'mainnet', scannerOptions: MockScannerOptions = { autoStart: 'skip' }, camera?: QrScanner) {
  // Passing the service of an earlier render stands for a reload: what the
  // real wallet keeps in local storage is still there, the page state is not.
  const service = existing ?? new MockWalletService({ speed: 0, setup, network: networkConfig(network) });
  const scanner = new MockScanner((purpose) => service.sampleQr(purpose), scannerOptions);
  const view = render(
    <AppProviders service={service} scanner={camera ?? scanner} timing={{ pollMs: 1, confirmAfterCreateMs: 0 }} locale={locale} network={network}>
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
        <History />
      </MemoryRouter>
    </AppProviders>,
  );
  return { service, scanner, ...view };
}

/** The browser's own history buttons, for tests: back() is the back button. */
export const history: { navigate: NavigateFunction | null; back: () => void } = {
  navigate: null,
  back() {
    this.navigate?.(-1);
  },
};

function History() {
  history.navigate = useNavigate();
  // Chrome on iOS reloads the page for state this throws on, a BigInt for one (e2e/history.spec.ts). Fails whatever test gets there.
  JSON.stringify(useLocation().state);
  return null;
}

/** Taps the passkey panel once the wallet is waiting for it. `title`: what it says, where it names the passkey. */
export async function tapPasskey(title = 'Confirm with your passkey'): Promise<void> {
  const panel = { name: (name: string) => name.startsWith(title) };
  await waitFor(() => {
    if (screen.getByRole('button', panel).getAttribute('aria-disabled') !== 'false') throw new Error('not waiting yet');
  });
  fireEvent.click(screen.getByRole('button', panel));
}

/** Adding a passkey on this device: the new one is made, and confirms once. */
export async function createAndConfirm(name: string): Promise<void> {
  await tapPasskey(`Create ${name}`);
  await tapPasskey(`Confirm with ${name}`);
}

export const heading = (name: string | RegExp) => screen.findByRole('heading', { name }, { timeout: 3000 });

/** Ticks the Terms of Use box on Create your passkey, which the button waits for. */
export function agreeToTerms(): void {
  const box = screen.getByRole('checkbox', { name: 'I agree to the Terms of Use' });
  if (!(box as HTMLInputElement).checked) fireEvent.click(box);
}

/** Clicks a control once it is ready: a confirm button waits (aria-disabled) until its passkey action is prepared. */
export async function click(name: string | RegExp, role: 'button' | 'link' = 'button'): Promise<void> {
  const target = await waitFor(() => {
    const element = screen.getByRole(role, { name });
    if (element.getAttribute('aria-disabled') === 'true') throw new Error('not ready yet');
    return element;
  }, { timeout: 3000 });
  fireEvent.click(target);
}

export function type(label: string | RegExp, value: string): void {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

export async function submit(name: string | RegExp): Promise<void> {
  const target = await waitFor(() => {
    const element = screen.getByRole('button', { name });
    if (element.getAttribute('aria-busy') === 'true') throw new Error('not ready yet');
    return element;
  }, { timeout: 3000 });
  fireEvent.click(target);
}

/** Opens an asset sheet from its button and chooses an asset, which closes it. */
export async function chooseAsset(button: string | RegExp, title: string, code: string): Promise<void> {
  fireEvent.click(await screen.findByRole('button', { name: button }));
  const sheet = await screen.findByRole('dialog', { name: title });
  fireEvent.click(within(sheet).getByRole('button', { name: new RegExp(`^${code}`) }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
}
