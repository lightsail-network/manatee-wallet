// For unit tests of account changes: a network in memory that holds each
// account's rules and its fee account's signers, which a transaction changes
// when it lands, and a browser on it. The wallet is the real one, signed in
// through signIn() with software passkeys.

import * as chain from '@manatee/chain';
import {
  type ContextRule, type Op,
  accountView, addPasskeyRuleOp, addRecoveryRuleOp, buildUserId, decodeAccountAddress, decodeContractAddress, deriveFeeSeed,
  ed25519KeyPairFromSeed, encodeAccountAddress, encodeContractAddress, equalBytes, opsFromScVal, rulesForCredential,
} from '@manatee/core';
import { vi } from 'vitest';
import { TESTNET } from '../src/config/networks';
import { fromBase64Url, toBase64Url } from '../src/lib/base64url';
import { chainConfigFor } from '../src/wallet/real/chainConfig';
import { SoftPasskeyProvider } from '../src/wallet/real/passkeys/SoftPasskeyProvider';
import { RealWalletService } from '../src/wallet/real/RealWalletService';
import { createDeviceStore, memoryBackend } from '../src/wallet/real/storage/DeviceStore';
import { SAMPLE_SUBMISSIONS } from '../src/wallet/real/storage/samples';

interface Account {
  rules: ContextRule[];
  feeAccount: string;
  masterWeight: number;
  /** The fee account's signers besides its own key. */
  signers: Uint8Array[];
}

/** The backup signer of the recovery code each account begins with. */
export const OLD_BACKUP = new Uint8Array(32).fill(2);

const cfg = chainConfigFor(TESTNET, TESTNET.rpcUrl)!;
const contracts = chain.walletContracts(cfg);
const has = (keys: readonly Uint8Array[], key: Uint8Array) => keys.some((k) => equalBytes(k, key));
const without = (keys: readonly Uint8Array[], gone: readonly Uint8Array[]) => keys.filter((k) => !has(gone, k));

export function ruleOf(id: number, op: Extract<Op, { op: 'AddRule' }>): ContextRule {
  const { contextType, name, signers, validUntil } = op;
  return { id, contextType, name, signers, signerIds: signers.map((_, i) => i), policies: [], policyIds: [], validUntil };
}

/** What a transaction does to the account when it lands. */
function applyBatch(account: Account, call: chain.ContractCall): void {
  for (const op of opsFromScVal(call.args[0]!)) {
    if (op.op === 'AddRule') account.rules = [...account.rules, ruleOf(Math.max(...account.rules.map((r) => r.id)) + 1, op)];
    if (op.op === 'RemoveRule') account.rules = account.rules.filter((r) => r.id !== op.ruleId);
  }
}

class AccountNetwork {
  readonly accounts = new Map<string, Account>();
  ledger = 1000;
  /** Nothing can be read. */
  offline = false;
  /** How transactions with a label end, when not by landing. */
  answers: Record<string, 'no-answer' | 'failed'> = {};
  /** Every submission, in order. */
  submitted: chain.TxRecord[] = [];
  /** Runs as a transaction is submitted, before it lands. */
  onSubmit: (record: chain.TxRecord) => void = () => undefined;
  private readonly effects = new Map<string, () => void>();
  private readonly landed = new Set<string>();

  account(address: string): Account {
    const found = this.accounts.get(address);
    if (!found) throw new Error(`no account ${address}`);
    return found;
  }

  ofFeeAccount(address: string): Account {
    const found = [...this.accounts.values()].find((a) => a.feeAccount === address);
    if (!found) throw new Error(`no fee account ${address}`);
    return found;
  }

  view(address: string) {
    return accountView(this.account(address).rules, chain.knownVerifiers(cfg));
  }

  classic({ feeAccount, masterWeight, signers }: Account): chain.ClassicAccount {
    return {
      address: feeAccount, masterWeight, signers: signers.map((publicKey) => ({ publicKey, weight: 1 })), otherSignerCount: 0,
      balance: 100_000_000n, locked: 15_000_000n, spendable: 85_000_000n, sellingLiabilities: 0n, sequence: 1n, numSubEntries: signers.length, thresholds: { low: 0, medium: 0, high: 0 },
    };
  }

  ruleNames(address: string): string[] {
    return this.account(address).rules.map((r) => r.name);
  }

  hasBackup(address: string, key: Uint8Array): boolean {
    return has(this.account(address).signers, key);
  }

  /** The fee account's signers are those the account's rules name, no more and no fewer. */
  signersMatchRules(address: string): boolean {
    return chain.feeSignerHousekeeping(this.view(address), this.classic(this.account(address))) === null;
  }

  labels(): string[] {
    return this.submitted.map((record) => record.label);
  }

  answered<T>(answer: T): T {
    if (this.offline) throw new chain.NetworkError('offline');
    return answer;
  }

  transaction(label: string, authorized: boolean, effect: () => void): chain.TxRecord {
    const hash = (this.effects.size + 1).toString(16).padStart(64, '0');
    const maxLedger = this.ledger + 120;
    this.effects.set(hash, effect);
    return { ...SAMPLE_SUBMISSIONS[0]!.record, label, hash, maxLedger, authExpirationLedger: authorized ? maxLedger : null };
  }

  /** Safe to repeat, as chain's: a transaction that landed is found, and does nothing more. */
  submit(record: chain.TxRecord): chain.Outcome {
    this.submitted.push(record);
    this.onSubmit(record);
    const { hash } = record;
    if (!this.landed.has(hash)) {
      const answer = this.answers[record.label];
      if (answer === 'no-answer') return { status: 'no-answer', hash, error: 'no answer yet' };
      if (answer === 'failed') return { status: 'failed', hash, ledger: this.ledger, codes: ['txFailed'], feeCharged: 100n, events: [] };
      if (this.ledger >= record.maxLedger) return { status: 'expired', hash };
      this.landed.add(hash);
      this.effects.get(hash)?.();
    }
    return { status: 'confirmed', hash, ledger: this.ledger, feeCharged: 100n, returnValue: null };
  }
}

/** The network, answering whatever the wallet asks @manatee/chain for until the test ends. */
export function accountNetwork(): AccountNetwork {
  const network = new AccountNetwork();
  const live = <T>(value: T) => ({ state: 'live', liveUntilLedger: null, value }) as const;

  // What is not answered below never reaches a real network.
  vi.stubGlobal('fetch', async () => {
    throw new TypeError('no network in unit tests');
  });
  vi.spyOn(chain.RpcClient.prototype, 'getLatestLedger').mockImplementation(async () => network.answered({ sequence: network.ledger }) as never);
  vi.spyOn(chain, 'readBalances').mockRejectedValue(new chain.NetworkError('no balances here'));
  vi.spyOn(chain, 'expectedFee').mockImplementation(async (_, resourceFee) => resourceFee);
  vi.spyOn(chain, 'readClassicAccount').mockImplementation(async (_, address) => network.answered(live(network.classic(network.ofFeeAccount(address)))));
  vi.spyOn(chain, 'readWalletAccount').mockImplementation(async (_, address) => network.answered(live({ view: network.view(address), rules: network.account(address).rules, knownCode: true })) as never);
  vi.spyOn(chain, 'checkPasskeyRule').mockImplementation(async (_, { account, passkey, hardeningKeyHash }) => network.answered(chain.passkeyRuleCheck(network.account(account).rules, contracts, passkey, hardeningKeyHash)));
  vi.spyOn(chain, 'checkRecoveryRule').mockImplementation(async (_, { account, recovery }) => network.answered(chain.recoveryRuleCheck(network.account(account).rules, contracts, recovery)));
  vi.spyOn(chain, 'signInData').mockImplementation(async (_, { contractId, credentialId, feePublicKey }) => {
    const address = encodeContractAddress(contractId);
    const view = network.answered(network.view(address));
    const fee = network.classic(network.account(address));
    const rules = rulesForCredential(view, credentialId);
    const key = rules[0]?.passkey;
    return {
      state: 'ready', account: address, wallet: { view }, knownCode: true, rules, publicKey: key && 'publicKey' in key ? { algorithm: 'P-256', bytes: key.publicKey } : null,
      feeAccount: { address: fee.address, feeKeyIsSigner: true }, pendingSignerChange: chain.feeSignerHousekeeping(view, fee, feePublicKey),
    } as unknown as chain.SignInData;
  });

  vi.spyOn(chain, 'recordContractCall').mockImplementation(async (_, { source, call, account }) =>
    network.answered({ call, account, digest: crypto.getRandomValues(new Uint8Array(32)), recordedAt: network.ledger, nonce: 1n, expiresAt: network.ledger + 120, resourceFee: 100_000n, feeAccount: network.classic(network.ofFeeAccount(source)) }) as unknown as chain.RecordedCall,
  );
  vi.spyOn(chain, 'completeContractCall').mockImplementation(async (_, { call, account }, signatures, { label }) => {
    if (signatures.length === 0) throw new Error('nobody signed');
    return network.answered({ record: network.transaction(label, true, () => applyBatch(network.account(account), call)) }) as chain.PreparedCall;
  });
  vi.spyOn(chain, 'prepareFeeSignerChange').mockImplementation(async (_, { feePayer, change }) => {
    const account = network.answered(network.ofFeeAccount(feePayer.address));
    const add = without(change.add ?? [], account.signers);
    const remove = (change.remove ?? []).filter((k) => has(account.signers, k));
    const masterWeight = change.masterWeight ?? account.masterWeight;
    if (add.length === 0 && remove.length === 0 && masterWeight === account.masterWeight) return null;
    return network.transaction('fee-account-signers', false, () => Object.assign(account, { signers: [...without(account.signers, remove), ...add], masterWeight }));
  });
  vi.spyOn(chain, 'prepareRemoveBackupSigner').mockImplementation(async (_, { feePayer, backupSignerPublicKey }) => {
    const account = network.answered(network.ofFeeAccount(feePayer.address));
    if (!has(account.signers, backupSignerPublicKey)) return null;
    return network.transaction('fee-account-old-backup', false, () => Object.assign(account, { signers: without(account.signers, [backupSignerPublicKey]) }));
  });
  vi.spyOn(chain, 'submitRecord').mockImplementation(async (_, record) => ({ outcome: network.submit(record), record }));
  return network;
}

/** A browser: its passkeys and its storage, which outlive the page. */
export function browser(network: AccountNetwork) {
  const passkeys = new SoftPasskeyProvider({ relyingParty: { id: TESTNET.rpId, name: 'Manatee Wallet', origin: TESTNET.origin }, seed: new Uint8Array(32).fill(4) });
  /** Each time the passkey is asked for. */
  const asked = vi.spyOn(passkeys, 'get');  const store = createDeviceStore(memoryBackend(), TESTNET.id);

  return {
    passkeys,
    asked,
    store,
    /** A wallet with a P-256 passkey of each name, without post-quantum protection, and a recovery code. Gives the passkeys' ids. */
    async wallet(address: string, ...names: string[]): Promise<string[]> {
      const contractId = decodeContractAddress(address);
      const made = [];
      for (const name of names) {
        const created = await passkeys.create({ userId: buildUserId(contractId), userName: name, challenge: new Uint8Array(32) });
        if (!created.ok || !created.value.prf) throw new Error('no passkey');
        const { credentialId, publicKey, prf } = created.value;
        made.push({ name, passkey: { credentialId, publicKey, feePublicKey: ed25519KeyPairFromSeed(deriveFeeSeed(prf, contractId)).publicKey } });
      }
      const [first, ...others] = made.map(({ passkey }) => passkey.feePublicKey);
      const feeAccount = encodeAccountAddress(first!);
      const recovery = { publicKey: new Uint8Array(2592).fill(1), backupFeeSignerPublicKey: OLD_BACKUP, feeAccountPublicKey: decodeAccountAddress(feeAccount) };
      const ops = [addRecoveryRuleOp({ contracts, recovery }), ...made.map((m) => addPasskeyRuleOp({ contracts, ...m }))];
      network.accounts.set(address, { rules: ops.map((op, i) => ruleOf(i, op as Extract<Op, { op: 'AddRule' }>)), feeAccount, masterWeight: 1, signers: [OLD_BACKUP, ...others] });
      return made.map(({ passkey }) => toBase64Url(passkey.credentialId));
    },
    /** The page loads, with nothing in memory, and the person signs in with a passkey. */
    async load(passkeyId: string): Promise<RealWalletService> {
      const service = new RealWalletService({ network: TESTNET, passkeys, store });
      const { kind } = await this.signIn(service, passkeyId);
      if (kind !== 'signed-in' && kind !== 'protection-half-done') throw new Error(`not signed in: ${kind}`);
      return service;
    },
    async signIn(service: RealWalletService, passkeyId: string) {
      passkeys.pickNext(fromBase64Url(passkeyId)!);
      return service.signIn();
    },
  };
}
