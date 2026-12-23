// The wallet on a real network, signed in for a unit test without a ceremony
// or a live network: what the network answers is each test's.

import { knownVerifiers } from '@manatee/chain';
import { type PasskeyRule, accountView, decodeContractAddress } from '@manatee/core';
import { afterEach, expect, vi } from 'vitest';
import { TESTNET } from '../src/config/networks';
import { newPasskeys } from '../src/wallet/createReal';
import { WALLET_ADDRESS } from '../src/wallet/mock/fixtures';
import { holdFeeKey } from '../src/wallet/real/feeKey';
import { RealWalletService } from '../src/wallet/real/RealWalletService';
import { createDeviceStore, memoryBackend } from '../src/wallet/real/storage/DeviceStore';
import type { PreparedAction } from '../src/wallet/types';

const CREDENTIAL_ID = Uint8Array.of(1);

/** `passkeys`: the account's rules, for a test that prepares something to sign. */
export async function signedInWallet({ network = TESTNET, backend = memoryBackend(), account = WALLET_ADDRESS, passkeys = [] as PasskeyRule[] } = {}) {
  const store = createDeviceStore(backend, network.id);
  const service = new RealWalletService({ network, passkeys: newPasskeys(network), store });
  const feeKey = await holdFeeKey(new Uint8Array(32));
  /** Signs in to a wallet, also one after another. */
  const open = (address: string) => service['openSession']({
    account: address, contractId: decodeContractAddress(address), credentialId: CREDENTIAL_ID, feeKey,
    hardeningKeyHash: new Uint8Array(), passkeyKey: { algorithm: 'P-256', bytes: new Uint8Array(65) },
    userHandle: null, view: { ...accountView([], knownVerifiers(service['requireChain']())), passkeys }, unknownCode: false,
  });
  const { feeAccount } = open(account);
  return { service, open, feeAccount, store };
}

/** The rule of the passkey signed in with. */
export const PASSKEY_RULE = { kind: 'p256', rule: { id: 7, name: 'manatee#01' }, passkey: { credentialId: CREDENTIAL_ID } } as unknown as PasskeyRule;

/** The passkey signs whatever it is asked for; what comes after is the test's. */
export function passkeySigns(service: RealWalletService) {
  const inner = service as unknown as { startAssertion(): Promise<unknown>; verifiedSignatures(): Promise<unknown> };
  vi.spyOn(inner, 'startAssertion').mockResolvedValue({ ok: true, value: null });
  vi.spyOn(inner, 'verifiedSignatures').mockResolvedValue({ ok: true, signatures: [] });
}

const watched: (() => void)[] = [];

/** The screens watching are gone: before the end of a test, for one that opens the wallet again. */
export const unwatch = () => watched.splice(0).forEach((stop) => stop());
afterEach(unwatch);

/** Watches a preparation, as a screen does until the test ends, and waits for how it comes out. */
export async function watch(handle: PreparedAction): Promise<PreparedAction> {
  watched.push(handle.subscribe(() => undefined));
  await vi.waitFor(() => expect(handle.state()).not.toBe('preparing'));
  return handle;
}

export function deferred<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => { finish = resolve; });
  return { promise, finish };
}
