import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { AppProviders, AppRoutes } from '../../src/app/App';
import { CONFIRM_AFTER_CREATE_MS, type Timing } from '../../src/app/timing';
import { useDevConfirmDelay } from '../../src/app/devState';
import { MockWalletService, type MockSetup } from '../../src/wallet/mock/MockWalletService';

import { MockScanner } from '../../src/device/MockScanner';
import { networkConfig } from '../../src/config/networks';
import { agreeToTerms, click, heading, renderApp, tapPasskey } from '../renderApp';

/** The creation screen with this timing; records when the passkey was made and when its confirmation was asked for. */
function createWith(timing: Timing, path = '/create', setup: MockSetup = {}) {
  const service = new MockWalletService({ speed: 0, setup, network: networkConfig('mainnet') });
  const times = watch(service);
  render(
    <AppProviders service={service} scanner={new MockScanner((purpose) => service.sampleQr(purpose), { autoStart: 'skip' })} timing={timing} locale="en" network="mainnet">
      <MemoryRouter initialEntries={[path]}>
        <AppRoutes />
      </MemoryRouter>
    </AppProviders>,
  );
  return times;
}

function watch(service: MockWalletService) {
  const times: { created: number | null; confirming: number | null } = { created: null, confirming: null };
  const create = service.createPasskey.bind(service);
  const confirm = service.confirmNewPasskey.bind(service);
  service.createPasskey = async (type) => {
    const made = await create(type);
    times.created = performance.now();
    return made;
  };
  service.confirmNewPasskey = () => {
    times.confirming = performance.now();
    return confirm();
  };
  return times;
}

async function createPasskey(): Promise<void> {
  await heading('Create your passkey');
  agreeToTerms();
  await click('Create passkey');
  await tapPasskey();
}

describe('the wait between creating the passkey and confirming it', () => {
  it('waits the timing given, and nothing confirms before it', async () => {
    const times = createWith({ pollMs: 1, confirmAfterCreateMs: 300 });
    await createPasskey();
    await waitFor(() => expect(times.created).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(times.confirming).toBeNull();
    await heading('Confirm once more');
    expect((times.confirming ?? 0) - (times.created ?? 0)).toBeGreaterThanOrEqual(290);
  });

  it(`waits ${CONFIRM_AFTER_CREATE_MS} ms when the timing leaves it out`, async () => {
    expect(CONFIRM_AFTER_CREATE_MS).toBe(1500);
    const times = createWith({ pollMs: 1 });
    await createPasskey();
    await waitFor(() => expect(times.created).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 1200));
    expect(times.confirming).toBeNull();
    await waitFor(() => expect(times.confirming).not.toBeNull(), { timeout: 2000 });
    expect((times.confirming ?? 0) - (times.created ?? 0)).toBeGreaterThanOrEqual(1490);
  });

  it('confirms at once with a wait of 0', async () => {
    const { service } = renderApp('/create');
    const times = watch(service);
    await createPasskey();
    await heading('Confirm once more');
    expect((times.confirming ?? 0) - (times.created ?? 0)).toBeLessThan(100);
  });

  it('takes ?confirmDelay= over the timing in development', async () => {
    const times = createWith({ pollMs: 1, confirmAfterCreateMs: 0 }, '/create?confirmDelay=300');
    await createPasskey();
    await heading('Confirm once more');
    expect((times.confirming ?? 0) - (times.created ?? 0)).toBeGreaterThanOrEqual(290);
  });
});

describe('the same wait when adding a passkey and joining', () => {
  it('passes the wait to the service when adding a passkey on this device', async () => {
    const add = vi.spyOn(MockWalletService.prototype, 'createAdditionalPasskey');
    createWith({ pollMs: 1, confirmAfterCreateMs: 300 }, '/settings/add-passkey?state=name', { signedIn: true });
    await heading('Add a passkey on this device');
    // The suggested name comes a moment after the form; without it the tap asks for one.
    await waitFor(() => expect(document.querySelector<HTMLInputElement>('#new-name')?.value).not.toBe(''));
    await click('Create passkey');
    await waitFor(() => expect(add).toHaveBeenCalled());
    expect(add.mock.calls[0]?.[2]).toEqual({ confirmAfterMs: 300 });
    add.mockRestore();
  });

  it('passes the wait to the service when joining', async () => {
    const join = vi.spyOn(MockWalletService.prototype, 'createJoinRequest');
    createWith({ pollMs: 1 }, '/join?state=create');
    await heading('Create a passkey on this device');
    await click('Create passkey');
    await waitFor(() => expect(join).toHaveBeenCalled());
    expect(join.mock.calls[0]?.[2]).toEqual({ confirmAfterMs: CONFIRM_AFTER_CREATE_MS });
    join.mockRestore();
  });

  it('waits in the mock before the confirmation', async () => {
    const service = new MockWalletService({ speed: 0, setup: { signedIn: true }, network: networkConfig('mainnet') });
    const adding = service.createAdditionalPasskey('a key', 'ML-DSA-87', { confirmAfterMs: 200 });
    await waitFor(() => expect(service.passkeyPrompt.state().waiting).toBe(true));
    const tapped = performance.now();
    service.passkeyPrompt.activate();
    expect(service.passkeyPrompt.state().waiting).toBe(false);
    await waitFor(() => expect(service.passkeyPrompt.state().waiting).toBe(true));
    expect(performance.now() - tapped).toBeGreaterThanOrEqual(190);
    service.passkeyPrompt.activate();
    expect(await adding).toMatchObject({ ok: true });
  });
});

describe('?confirmDelay=', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  const delayAt = (search: string) => {
    const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter initialEntries={[`/create${search}`]}>{children}</MemoryRouter>;
    return renderHook(() => useDevConfirmDelay(), { wrapper }).result.current;
  };

  it('reads milliseconds, at most 10 s', () => {
    expect(delayAt('?confirmDelay=1500')).toBe(1500);
    expect(delayAt('?confirmDelay=250.5')).toBe(250.5);
    expect(delayAt('?confirmDelay=10000')).toBe(10_000);
    expect(delayAt('?confirmDelay=60000')).toBe(10_000);
  });

  it('is 0, no override, when absent or not a positive number', () => {
    for (const search of ['', '?confirmDelay=', '?confirmDelay=0', '?confirmDelay=-5', '?confirmDelay=abc', '?confirmDelay=Infinity', '?confirmDelay=NaN']) {
      expect(delayAt(search)).toBe(0);
    }
  });

  it('is 0 outside development', () => {
    vi.stubEnv('DEV', false);
    expect(delayAt('?confirmDelay=1500')).toBe(0);
  });
});
