/**
 * What signing in needs, from a contract id and a credential id.
 */
import {
  type ContextRule,
  type PasskeyPublicKey,
  type PasskeyRule,
  ManateeError,
  equalBytes,
  passkeyPublicKey,
  encodeContractAddress,
  rulesForCredential,
} from '@manatee/core';
import type { SignerChange } from '../classic.ts';
import type { ChainConfig } from '../config.ts';
import {
  type ClassicAccount,
  type EntryState,
  type WalletAccount,
  RegistryKeyMismatchError,
  readClassicAccount,
  readRegisteredKey,
  readWalletAccount,
  signsAlone,
} from '../read.ts';
import { feeSignerHousekeeping } from './manage.ts';
import { type FeeAccountStatus, feeAccountStatus } from './money.ts';

export type SignInData =
  /** No contract at the address: creation did not finish. */
  | { readonly state: 'no-account'; readonly account: string }
  /**
   * The credential has an ML-DSA rule, but its key cannot be read from the
   * key registry: never registered (`not-registered`, or the network has no
   * registry), or the registry's bytes are not the key (`different-key`). The
   * passkey is still on the account: this is not "removed". Nothing can be
   * signed with it from this device until the key is there.
   */
  | {
      readonly state: 'key-unavailable';
      readonly account: string;
      readonly wallet: WalletAccount;
      readonly rules: readonly PasskeyRule[];
      readonly reason: 'not-registered' | 'different-key';
    }
  | {
      readonly state: 'ready';
      readonly account: string;
      readonly wallet: WalletAccount;
      /** False: warn about unknown code. */
      readonly knownCode: boolean;
      /**
       * Some of the account's entries are archived. Nothing to do before use:
       * the next transaction restores them, paid by the fee account (its fee
       * is higher; `PreparedCall.restore` says by how much).
       */
      readonly archived: boolean;
      /** This passkey's rules: none (removed), one, or two (a protection switch half done). */
      readonly rules: readonly PasskeyRule[];
      /**
       * The passkey's key, with its algorithm: from `key_data` for P-256, from
       * the key registry for ML-DSA (checked against the rule's hash). Null
       * when it has no rule. Pass it to `passkeyAccountSigner`.
       */
      readonly publicKey: PasskeyPublicKey | null;
      readonly feeAccount: {
        readonly address: string | null;
        readonly account: EntryState<ClassicAccount> | null;
        readonly status: FeeAccountStatus | null;
        /** Whether this passkey's fee key signs for it (null when no fee key was given or no fee account is known). */
        readonly feeKeyIsSigner: boolean | null;
      };
      /** Fee account signers left to add or remove (an interrupted change), or null. */
      readonly pendingSignerChange: SignerChange | null;
      readonly excessToMove: boolean;
      readonly needsTopUp: boolean;
    };

export async function signInData(
  cfg: ChainConfig,
  params: {
    /** From the passkey's `user.id`. */
    readonly contractId: Uint8Array;
    readonly credentialId: Uint8Array;
    /** This passkey's fee key, derived from the PRF output of this sign-in. */
    readonly feePublicKey?: Uint8Array;
  },
): Promise<SignInData> {
  const account = encodeContractAddress(params.contractId);
  const wallet = await readWalletAccount(cfg, account);
  if (wallet.state === 'missing') return { state: 'no-account', account };
  const view = wallet.value.view;
  const rules = rulesForCredential(view, params.credentialId);
  const key = await passkeyKeyOf(cfg, rules);
  if (key.state !== 'ok') return { state: 'key-unavailable', account, wallet: wallet.value, rules, reason: key.state };

  const feeAddress = view.feeAccount?.address ?? null;
  const fee = feeAddress === null ? null : await readClassicAccount(cfg, feeAddress);
  const live = fee?.state === 'live' ? fee.value : null;
  let feeKeyIsSigner: boolean | null = null;
  if (params.feePublicKey !== undefined && live !== null) {
    const pk = params.feePublicKey;
    // Weight enough for any change of the fee account, not merely above 0.
    feeKeyIsSigner = signsAlone(live, pk);
  }
  const status = live === null ? null : feeAccountStatus(cfg, live);
  return {
    state: 'ready',
    account,
    wallet: wallet.value,
    knownCode: wallet.value.knownCode,
    archived: wallet.state === 'archived',
    rules,
    publicKey: key.publicKey,
    feeAccount: { address: feeAddress, account: fee, status, feeKeyIsSigner },
    pendingSignerChange: live === null ? null : feeSignerHousekeeping(view, live, params.feePublicKey),
    excessToMove: status?.shouldMoveExcess ?? false,
    needsTopUp: status?.needsTopUp ?? false,
  };
}

/**
 * A credential's key from its rules: P-256 from `key_data`, ML-DSA from the
 * registry by the rule's hash. All its rules must name the same key.
 */
export async function passkeyKeyOf(
  cfg: ChainConfig,
  rules: readonly PasskeyRule[],
): Promise<{ readonly state: 'ok'; readonly publicKey: PasskeyPublicKey | null } | { readonly state: 'not-registered' | 'different-key' }> {
  const first = rules[0];
  if (first === undefined) return { state: 'ok', publicKey: null };
  if (first.kind !== 'ml-dsa-passkey') {
    const bytes = first.passkey.publicKey;
    if (rules.some((r) => r.kind === 'ml-dsa-passkey' || !equalBytes(r.passkey.publicKey, bytes))) return { state: 'different-key' };
    return { state: 'ok', publicKey: { algorithm: 'P-256', bytes } };
  }
  const { algorithm, publicKeyHash } = first.passkey;
  if (rules.some((r) => r.kind !== 'ml-dsa-passkey' || r.passkey.algorithm !== algorithm || !equalBytes(r.passkey.publicKeyHash, publicKeyHash))) {
    return { state: 'different-key' };
  }
  try {
    const entry = await readRegisteredKey(cfg, publicKeyHash);
    if (entry.state === 'missing') return { state: 'not-registered' };
    return { state: 'ok', publicKey: passkeyPublicKey(algorithm, entry.value) };
  } catch (e) {
    // Bytes that are not the key, or not of the rule's parameter set.
    if (e instanceof RegistryKeyMismatchError || e instanceof ManateeError) return { state: 'different-key' };
    throw e;
  }
}

/** The rule ids a credential signs with: the plain rule, or (mid-switch) both. */
export function ruleIdsOf(rules: readonly PasskeyRule[]): number[] {
  return rules.map((r) => (r.rule as ContextRule).id);
}
