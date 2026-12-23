// The authorisation page's wallet on a real network. It reads, it signs what
// the site asked for, and it sends only the transaction it built around the
// site's operation, and before it, when the fee balance does not cover it, a
// top-up from the wallet that the person confirmed here: never another
// transaction of the fee account (no moving the excess, no finishing a setup).
//
// Which passkey signs: the digest depends on the passkey's rule, so it is
// chosen before the passkey is asked. The one this device used last, when it
// is the requested wallet's and still has a rule; otherwise two steps: any
// passkey of this site first (to learn which), then that one on the digest.

import {
  type ChainConfig,
  type ClassicAccount,
  type ContractCall,
  type ContractFunctions,
  type OpenCall,
  type RecordedCall,
  type SignedAuthorization,
  type SitePreimage,
  type SiteTransaction,
  type TxRecord,
  ArchivedEntriesError,
  SignerMismatchError,
  checkInvocations,
  checkSignedSiteTransaction,
  checkSiteBounds,
  completeContractCall,
  completeFeeOnlyCall,
  confirmedFeeLimit,
  expectedFee,
  forbiddenContracts,
  innerInvocations,
  mlDsaSignature,
  openCallToSign,
  operationsHandOver,
  passkeyKeyOf,
  passkeySignature,
  readClassicAccount,
  readContractFunctions,
  readMinTemporaryTtl,
  readSiteOperations,
  readSitePreimage,
  readStellarAsset,
  readTokenBalance,
  readTokenDecimals,
  readTrace,
  readWalletAccount,
  recordContractCall,
  recordOpenCall,
  sendRecord,
  signsAlone,
  siteAuthorizationExpiry,
  submitRecord,
  transferCall,
} from '@manatee/chain';
import {
  type AccountView,
  type AuthorizedInvocation,
  type PasskeyPublicKey,
  type PasskeyRule,
  type Signer,
  type SignerSignature,
  authDigest,
  authPayload,
  base64Encode,
  encodeContractAddress,
  encodeScVal,
  parseUserId,
  decodeContractAddress,
  deriveFeeSeed,
  deriveHardeningKeyPair,
  ed25519KeyPairFromSeed,
  equalBytes,
  rulesForCredential,
  sameRuleForEveryInvocation,
  scAddressToStrKey,
  secureRandomBytes,
  wipe,
} from '@manatee/core';
import type { NetworkConfig } from '../../config/networks';
import { feeToShow } from '../../lib/amount';
import { XLM_ASSET } from '../../lib/assets';
import { fromBase64Url, toBase64Url } from '../../lib/base64url';
import { NetworkUnavailable } from '../../wallet/errors';
import { CeremonyPrompt, type CeremonyStart } from '../../wallet/real/CeremonyPrompt';
import { chainConfigFor, isNetworkFailure } from '../../wallet/real/chainConfig';
import { type FeeKey, holdFeeKey } from '../../wallet/real/feeKey';
import type { CeremonyResult, PasskeyAssertion, PasskeyProvider } from '../../wallet/real/passkeys/PasskeyProvider';
import type { DeviceStore } from '../../wallet/real/storage/DeviceStore';
import { topUpQuote } from '../../wallet/topUp';
import type { TopUpQuote } from '../../wallet/types';
import { type Effects, type EffectsInput, MAX_LOOKUPS, effectsOf, touchedTokens } from '../changes';
import { type CallView, describeCall, describeInvocation } from '../describe';
import { argumentNamesOf, orNull } from '../names';
import { stopOf } from '../stops';
import type { HandOver } from '../protocol';
import type { Approval, Chosen, ConnectService, OperationsSending, Prepared, Review, SignInResult, SigningRequest, Stop, TopUpFailure, TopUpResult, WalletAddress } from '../service';
import { type KnownAssets, type TokenAsset, type TokenView, LEDGER_SECONDS, readTokenCall, tokenAssetOf, tokenView } from '../token';

/** How long the wallet's authorisation in a site's transaction lasts: about five minutes. */
const AUTH_LEDGERS = 60;
/** How often the latest ledger is read again while the page waits, so the authorisation's expiry is counted from the tap. */
const LEDGER_REFRESH_MS = 20_000;

interface Wallet {
  readonly account: string;
  readonly contractId: Uint8Array;
  readonly view: AccountView;
  readonly feeAccount: string;
  readonly fee: ClassicAccount;
}

interface Signing {
  readonly rule: PasskeyRule;
  readonly credentialId: Uint8Array;
  /** The passkey's key: needed for an ML-DSA passkey's signature. */
  passkeyKey: PasskeyPublicKey | null;
}

/** A top-up recorded for a rule's passkey, and the fee it was found to cost. */
interface TopUp {
  readonly quote: TopUpQuote;
  readonly unsigned: RecordedCall;
  readonly fee: bigint;
}

type Pending =
  | {
      readonly kind: 'transaction';
      readonly wallet: Wallet;
      readonly sent: SiteTransaction;
      readonly open: OpenCall;
      /** As the page shows it. */
      readonly fee: bigint;
      /** What comes first, when the fee balance does not cover the fee. */
      readonly topUp: TopUp | null;
      /** With the account's authorisation: the network's minimum lifetime of a temporary entry, for the hand-over's `conclusiveUntilLedger`. */
      readonly nonceLedgers: number | null;
      latest: number;
      signing: Signing | null;
      /** Signed, to send: with `signedAt`, the latest ledger known when the account's signature was made (its expiration is counted from it). */
      done: { record: TxRecord; feeKey: FeeKey; signedAt: number } | null;
    }
  | {
      readonly kind: 'entry';
      readonly wallet: Wallet;
      readonly preimage: SitePreimage;
      latest: number;
      signing: Signing | null;
      done: null;
    };

export interface RealConnectOptions {
  network: NetworkConfig;
  passkeys: PasskeyProvider;
  store: DeviceStore;
}

export class RealConnectService implements ConnectService {
  readonly passkeyPrompt = new CeremonyPrompt();
  readonly networkPassphrase: string;
  private readonly cfg: ChainConfig | null;
  private readonly network: NetworkConfig;
  private readonly passkeys: PasskeyProvider;
  private readonly store: DeviceStore;
  /** A passkey picked with "Use another passkey", by wallet. */
  private readonly chosen = new Map<string, Uint8Array>();
  private pending: Pending | null = null;
  /** A top-up that was signed and not confirmed: another has the same nonce, so that one of the two is applied at most. */
  private lastTopUp: SignedAuthorization | null = null;
  private refresh: ReturnType<typeof setInterval> | null = null;
  /** Contracts' descriptions read for this request, by contract. */
  private functions = new Map<string, Promise<ContractFunctions | 'stellar-asset' | null>>();
  /** Unverified tokens' decimals read for this request, by contract. */
  private decimals = new Map<string, Promise<number | null>>();

  constructor(options: RealConnectOptions) {
    this.networkPassphrase = options.network.networkPassphrase;
    this.network = options.network;
    this.passkeys = options.passkeys;
    this.store = options.store;
    // The endpoint the person chose in the wallet, if any.
    const rpc = options.store.readNow('rpc');
    this.cfg = chainConfigFor(options.network, rpc?.mode === 'custom' ? rpc.url : options.network.rpcUrl);
  }

  lastWallet(): string | null {
    return this.store.readNow('lastAccount')?.walletAddress ?? null;
  }

  // ---------- getAddress ----------

  async walletAddress(address: string): Promise<WalletAddress> {
    const cfg = this.cfg;
    if (!cfg) return { ok: false, reason: 'not-ready' };
    // Set up means a fee account that is there: without one the wallet can send nothing for a site.
    const wallet = await reading(() => this.readWallet(cfg, address));
    return wallet ? { ok: true, address: wallet.account } : { ok: false, reason: 'not-ready' };
  }

  signIn(): Promise<SignInResult> {
    const cfg = this.cfg;
    if (!cfg) return Promise.resolve({ ok: false, reason: 'not-ready' });
    const run = this.passkeyPrompt.run('now', (signal) => this.passkeys.get({ challenge: secureRandomBytes(32), credentialIds: [], signal, purpose: 'connect sign-in', start: 'now' }), late);
    return (async (): Promise<SignInResult> => {
      const result = await run;
      if (result === 'cancelled') return { ok: false, reason: 'cancelled' };
      if (!result.ok) {
        // No PRF, or WebAuthn refused as unsupported: this browser cannot run the wallet.
        const unsupported = result.reason === 'prf-unavailable' || (result.reason === 'failed' && result.problem === 'not-supported');
        return { ok: false, reason: unsupported ? 'unsupported' : 'cancelled' };
      }
      const a = result.value;
      wipe(a.prf);
      const account = accountOf(a);
      if (account === null) return { ok: false, reason: 'not-ready' };
      const wallet = await reading(() => this.readWallet(cfg, account));
      // Not set up yet, or this passkey's rule is gone (removed on another device).
      if (!wallet || rulesForCredential(wallet.view, a.credentialId).length === 0) return { ok: false, reason: 'not-ready' };
      this.chosen.set(account, a.credentialId);
      this.remember(account, a.credentialId);
      return { ok: true, address: account };
    })();
  }

  choosePasskey(account: string): Promise<Chosen> {
    const cfg = this.cfg;
    if (!cfg) return Promise.resolve({ ok: false, reason: 'cancelled' });
    const ceremony = this.ceremony('now', secureRandomBytes(32), [], 'connect choose passkey');
    return (async (): Promise<Chosen> => {
      const a = await ceremony;
      if (a === null) return { ok: false, reason: 'cancelled' };
      wipe(a.prf);
      const view = this.pending?.wallet.account === account ? this.pending.wallet.view : (await reading(() => this.readWallet(cfg, account)))?.view;
      if (!view || rulesForCredential(view, a.credentialId).length === 0) return { ok: false, reason: 'other-wallet' };
      const p = this.pending;
      if (p && p.wallet.account === account) {
        const signing = await reading(() => this.signingFor(cfg, p.wallet, a.credentialId));
        // As before the tap and in two steps: a fee key that does not sign for the fee account cannot pay (txBadAuth).
        if (p.kind === 'transaction' && !signsAlone(p.wallet.fee, signing.rule.passkey.feePublicKey)) return { ok: false, reason: 'not-ready' };
        p.signing = signing;
      }
      this.chosen.set(account, a.credentialId);
      return { ok: true };
    })();
  }

  // ---------- Preparing ----------

  async prepare(request: SigningRequest): Promise<Prepared> {
    this.release();
    const cfg = this.cfg;
    if (!cfg) return { ok: false, stop: { kind: 'not-ready' } };
    try {
      return await this.prepareWith(cfg, request);
    } catch (error) {
      if (isNetworkFailure(error) || error instanceof ArchivedEntriesError) throw new NetworkUnavailable();
      const stop = stopOf(error);
      if (stop) return { ok: false, stop };
      throw error;
    }
  }

  private async prepareWith(cfg: ChainConfig, request: SigningRequest): Promise<Prepared> {
    const latest = (await cfg.rpc.getLatestLedger()).sequence;
    const wallet = await this.readWallet(cfg, request.account);
    if (!wallet) return { ok: false, stop: { kind: 'not-ready' } };
    const forbidden = forbiddenContracts(cfg, wallet.account, wallet.view);
    // The passkey picked here, or the one used last; without a rule on the wallet (removed elsewhere), two steps.
    const credentialId = this.chosen.get(wallet.account) ?? this.lastCredential(wallet.account);
    const signing = credentialId && rulesForCredential(wallet.view, credentialId).length > 0 ? await this.signingFor(cfg, wallet, credentialId) : null;

    if (request.kind === 'entry') {
      const preimage = readSitePreimage(request.preimage, { networkPassphrase: cfg.networkPassphrase, account: wallet.account, latestLedger: latest });
      checkInvocations(null, [preimage.invocation], forbidden);
      const root = preimage.invocation.function;
      const token = root.type === 'contractFn' ? await this.token(cfg, { contract: scAddressToStrKey(root.contract), fn: root.functionName, args: root.args }, wallet.account, latest) : null;
      const review: Review = {
        kind: 'entry',
        call: describeInvocation(preimage.invocation, wallet.account),
        token,
        // No trial run here: only what the wallet signs.
        ...(await this.effects(cfg, { signed: callsOf(preimage.invocation), trace: { calls: null, tokenEvents: [] }, wallet: wallet.account, latestLedger: latest }, token)),
        fee: null,
        minutes: Math.max(1, Math.round(((preimage.signatureExpirationLedger - latest) * LEDGER_SECONDS) / 60)),
      };
      this.pending = { kind: 'entry', wallet, preimage, latest, signing, done: null };
      return { ok: true, review, topUp: null };
    }

    // The site's operation: the wallet builds the transaction around it, its fee account the source.
    const sent = readSiteOperations(request);
    checkSiteBounds(sent, { seconds: BigInt(Math.floor(Date.now() / 1000)), ledger: latest });
    // Nothing on the wallet itself is even tried.
    checkInvocations(sent.call, [], forbidden);
    // Which asset a token call is on: read beside the simulation, never failing.
    const token = this.token(cfg, sent.call, wallet.account, latest);
    const open = await recordOpenCall(cfg, { source: wallet.feeAccount, call: sent.call, account: wallet.account });
    checkInvocations(null, open.entry ? [open.entry.rootInvocation] : [], forbidden);
    // How long a used nonce stays readable, for the site to tell the outcome by; read before any passkey.
    const nonceLedgers = open.entry !== null ? readMinTemporaryTtl(cfg) : Promise.resolve(null);
    nonceLedgers.catch(() => undefined);
    const expected = expectedFee(cfg, open.resourceFee);
    const effects = token.then((t) => this.effects(cfg, { signed: open.entry ? callsOf(open.entry.rootInvocation) : [], trace: readTrace(open.events), wallet: wallet.account, latestLedger: latest }, t));
    // Waited for below; a stop before that must not leave it unheard.
    effects.catch(() => undefined);
    // The passkey's fee key must sign for the fee account (an interrupted setup leaves it out).
    if (signing && !signsAlone(wallet.fee, signing.rule.passkey.feePublicKey)) return { ok: false, stop: { kind: 'not-ready' } };
    // Before any passkey: can the fee account pay, or be topped up to?
    const exact = await expected;
    const short = wallet.fee.spendable < exact;
    const fee = feeToShow(exact);
    const topUp = short ? await this.prepareTopUp(cfg, wallet, fee, signing) : null;
    if (short && topUp === null) return { ok: false, stop: { kind: 'fee-low', fee } };
    const review: Review = {
      kind: 'transaction',
      call: describeCall(sent.call, wallet.account),
      token: await token,
      ...(await effects),
      fee,
      minutes: null,
    };
    this.pending = { kind: 'transaction', wallet, sent, open, fee, topUp, nonceLedgers: await nonceLedgers, latest, signing, done: null };
    this.keepLedgerFresh(cfg);
    return { ok: true, review, topUp: topUp?.quote ?? null };
  }

  /** The top-up that lets the fee account pay `fee`; null when the wallet has too little XLM, or the fee account too little for the top-up itself. */
  private async prepareTopUp(cfg: ChainConfig, wallet: Wallet, fee: bigint, signing: Signing | null): Promise<TopUp | null> {
    const quote = topUpQuote(this.network, { feeAccount: wallet.fee, wallet: await readTokenBalance(cfg, cfg.nativeToken, wallet.account), need: { fee, locks: 0n } });
    // Whichever passkey signs, it costs about the same; it is recorded again for another.
    const rule = signing?.rule ?? wallet.view.passkeys[0];
    if (quote.move === 0n || !rule) return null;
    const topUp = await this.recordTopUp(cfg, wallet, quote, rule);
    return topUp.fee > wallet.fee.spendable ? null : topUp;
  }

  private async recordTopUp(cfg: ChainConfig, wallet: Wallet, quote: TopUpQuote, rule: PasskeyRule): Promise<TopUp> {
    const unsigned = await recordContractCall(cfg, {
      source: wallet.feeAccount, account: wallet.account, ruleId: rule.rule.id, call: transferCall(cfg.nativeToken, wallet.account, wallet.feeAccount, quote.move),
      ...(this.lastTopUp ? { replaces: this.lastTopUp } : {}),
    });
    return { quote, unsigned, fee: await expectedFee(cfg, unsigned.resourceFee) };
  }

  /**
   * The call as what it does, when it is a token call on an asset the wallet
   * knows; null otherwise. The asset is looked up only for a call that is
   * one; the lookup never rejects (token.ts).
   */
  private async token(cfg: ChainConfig, call: ContractCall, wallet: string, latest: number): Promise<TokenView | null> {
    try {
      const read = readTokenCall(call, wallet, latest);
      if (!read) return null;
      const asset = await this.asset(cfg, read.contract);
      return asset ? tokenView(read, asset, wallet, latest) : null;
    } catch {
      return null;
    }
  }

  /** Which asset a contract is, when the wallet can verify it; null otherwise. Never rejects. */
  private asset(cfg: ChainConfig, contract: string): Promise<TokenAsset | null> {
    return tokenAssetOf(contract, this.known(cfg), (c) => readStellarAsset(cfg, c));
  }

  private known(cfg: ChainConfig): KnownAssets {
    return { nativeToken: cfg.nativeToken, xlm: { code: XLM_ASSET.code, icon: XLM_ASSET.icon, domain: XLM_ASSET.domain }, listed: this.network.assets };
  }

  /** What the call does besides a token call the page shows whole (`token`): then only what else it signs. */
  private async effects(cfg: ChainConfig, input: EffectsInput, token: TokenView | null): Promise<Effects> {
    if (token) return { changes: [], allowances: [], inside: [], inner: input.signed.slice(1).map((c) => describeCall(c, input.wallet)) };
    const codes = new Map([[cfg.nativeToken, XLM_ASSET.code], ...this.network.assets.map((a) => [a.contract, a.code] as const)]);
    const assets = new Map(await Promise.all(touchedTokens(input, (c) => codes.has(c)).map(async (c) => [c, await this.asset(cfg, c)] as const)));
    return effectsOf(input, assets, (c) => codes.get(c) ?? null);
  }

  async tokenDecimals(contract: string): Promise<number | null> {
    const cfg = this.cfg;
    const source = this.pending?.wallet.feeAccount;
    if (!cfg || !source) return null;
    // As with argumentNames: an answer after release() is nobody's.
    const decimals = this.decimals;
    // A call may name any number of tokens; the page asks for what leaves first.
    if (!decimals.has(contract) && decimals.size >= MAX_LOOKUPS) return null;
    const found = await orNull(() => {
      const read = decimals.get(contract) ?? readTokenDecimals(cfg, source, contract);
      decimals.set(contract, read);
      return read;
    });
    return decimals === this.decimals ? found : null;
  }

  async argumentNames(call: CallView): Promise<readonly string[] | null> {
    const cfg = this.cfg;
    if (!cfg) return null;
    // This request's reads: one that ends after release() names nothing, here or in another request.
    const functions = this.functions;
    const names = await argumentNamesOf(call, (contract) => {
      let read = functions.get(contract);
      if (!read) {
        read = readContractFunctions(cfg, contract);
        functions.set(contract, read);
      }
      return read;
    });
    return functions === this.functions ? names : null;
  }

  // ---------- The tap ----------

  approve(): Promise<Approval> {
    const cfg = this.cfg;
    const p = this.pending;
    if (!cfg || !p || p.done || (p.kind === 'transaction' && p.topUp)) return Promise.resolve({ ok: false, reason: 'cancelled' });
    const signing = p.signing;
    if (signing) {
      // Known passkey: one ceremony, started now, on the digest.
      const target = this.target(cfg, p, signing);
      const ceremony = this.ceremony('now', target.challenge, [signing.credentialId], 'connect approve');
      return (async () => this.finish(cfg, p, signing, target, await ceremony))();
    }
    // Two steps: which passkey (now), then the digest for its rule.
    const first = this.ceremony('now', secureRandomBytes(32), [], 'connect which passkey');
    return (async (): Promise<Approval> => {
      const a = await first;
      if (a === null) return { ok: false, reason: 'cancelled' };
      const picked = await this.signingWith(cfg, p, a);
      if (!picked.ok) {
        wipe(a.prf);
        return picked;
      }
      const s = picked.signing;
      const target = this.target(cfg, p, s);
      // A call that needs only the fee: this confirmation's PRF output is all it takes.
      if (target.digest === null) return this.finish(cfg, p, s, target, a);
      wipe(a.prf);
      return this.finish(cfg, p, s, target, await this.ceremony('auto', target.challenge, [s.credentialId], 'connect approve'));
    })();
  }

  topUp(signed: () => void): Promise<TopUpResult> {
    const cfg = this.cfg;
    const p = this.pending;
    if (!cfg || p?.kind !== 'transaction' || !p.topUp) return Promise.resolve({ ok: false, reason: 'cancelled' });
    const { topUp, signing } = p;
    const known = signing !== null && signing.rule.rule.id === topUp.unsigned.ruleId ? signing : null;
    // One ceremony where the passkey is known, else two, as for the request itself.
    const first = known
      ? this.ceremony('now', topUp.unsigned.digest, [known.credentialId], 'connect top-up')
      : this.ceremony('now', secureRandomBytes(32), [], 'connect which passkey');
    return (async (): Promise<TopUpResult> => {
      const a = await first;
      if (a === null) return { ok: false, reason: 'cancelled' };
      if (known) return this.finishTopUp(cfg, p, known, topUp, a, signed);
      const picked = await this.signingWith(cfg, p, a);
      wipe(a.prf);
      if (!picked.ok) return 'stop' in picked ? picked : { ok: false, reason: 'failed' };
      let own: TopUp;
      try {
        own = await this.recordTopUp(cfg, p.wallet, topUp.quote, picked.signing.rule);
      } catch (error) {
        return topUpFailed(error);
      }
      const b = await this.ceremony('auto', own.unsigned.digest, [picked.signing.credentialId], 'connect top-up');
      return b === null ? { ok: false, reason: 'cancelled' } : this.finishTopUp(cfg, p, picked.signing, own, b, signed);
    })();
  }

  private async finishTopUp(cfg: ChainConfig, p: Extract<Pending, { kind: 'transaction' }>, s: Signing, topUp: TopUp, a: PasskeyAssertion, signed: () => void): Promise<TopUpResult> {
    const { unsigned } = topUp;
    const keys = await this.signWith(cfg, p, s, unsigned.digest, a);
    if (!keys.ok) return { ok: false, reason: keys.reason === 'cancelled' ? 'cancelled' : 'failed' };
    signed();
    const feeKey = await holdFeeKey(keys.feeSeed);
    // Until it is known to have gone through, another takes its place.
    this.lastTopUp = { account: unsigned.account, nonce: unsigned.nonce, expirationLedger: unsigned.expiresAt };
    let sending = false;
    try {
      const feePayer = feeKey.payer(p.wallet.feeAccount);
      const { record } = await completeContractCall(cfg, unsigned, keys.signatures, { feePayer, label: 'top-up', maxFee: confirmedFeeLimit(cfg, topUp.fee) });
      // The page is gone.
      if (this.pending !== p) return { ok: false, reason: 'failed' };
      sending = true;
      const { outcome } = await submitRecord(cfg, record, { feePayer });
      if (outcome.status !== 'confirmed') return { ok: false, reason: outcome.status === 'no-answer' ? 'no-answer' : 'failed' };
      this.lastTopUp = null;
      this.remember(p.wallet.account, s.credentialId);
      return { ok: true };
    } catch (error) {
      return topUpFailed(error, sending ? 'no-answer' : 'failed');
    } finally {
      feeKey.forget();
    }
  }

  /** The rule the passkey just asked for signs with, or why it cannot. Its PRF output is the caller's to wipe. */
  private async signingWith(cfg: ChainConfig, p: Pending, a: PasskeyAssertion): Promise<{ ok: true; signing: Signing } | { ok: false; stop: Stop } | { ok: false; reason: 'network' }> {
    if (rulesForCredential(p.wallet.view, a.credentialId).length === 0) {
      return { ok: false, stop: { kind: 'invalid', code: -3, reason: 'address-mismatch', detail: 'the passkey chosen is not this wallet’s' } };
    }
    let signing: Signing;
    try {
      signing = await this.signingFor(cfg, p.wallet, a.credentialId);
    } catch (error) {
      if (isNetworkFailure(error)) return { ok: false, reason: 'network' };
      throw error;
    }
    this.chosen.set(p.wallet.account, a.credentialId);
    p.signing = signing;
    if (p.kind === 'transaction' && !signsAlone(p.wallet.fee, signing.rule.passkey.feePublicKey)) return { ok: false, stop: { kind: 'not-ready' } };
    return { ok: true, signing };
  }

  /** What the passkey signs: the digest of the account's entry, or (only the fee) a random challenge. */
  private target(cfg: ChainConfig, p: Pending, s: Signing) {
    const ruleId = s.rule.rule.id;
    if (p.kind === 'entry') {
      // The account's digest over the payload the preimage gives (spec/formats.md section 10).
      const contextRuleIds = sameRuleForEveryInvocation(p.preimage.invocation, ruleId);
      const digest = authDigest({ account: p.wallet.account, contextRuleIds, signaturePayload: p.preimage.signaturePayload });
      return { challenge: digest, digest, contextRuleIds, unsigned: null, signedAt: p.latest };
    }
    if (p.open.entry === null) return { challenge: secureRandomBytes(32), digest: null, contextRuleIds: null, unsigned: null, signedAt: p.latest };
    // Never usable past the site's last ledger, when it gives one.
    const unsigned = openCallToSign(cfg, p.open, ruleId, siteAuthorizationExpiry(p.sent, p.latest + AUTH_LEDGERS));
    return { challenge: unsigned.digest, digest: unsigned.digest, contextRuleIds: null, unsigned, signedAt: p.latest };
  }

  private async finish(cfg: ChainConfig, p: Pending, s: Signing, target: ReturnType<RealConnectService['target']>, a: PasskeyAssertion | null): Promise<Approval> {
    if (a === null) return { ok: false, reason: 'cancelled' };
    const keys = await this.signWith(cfg, p, s, target.digest, a);
    if (!keys.ok) return keys;
    const { signatures, feeSeed } = keys;

    if (p.kind === 'entry') {
      wipe(feeSeed);
      if (!target.contextRuleIds) throw new Error('nothing prepared to sign');
      // What goes into the entry's credentials.signature: the account's AuthPayload.
      const signature = authPayload(target.contextRuleIds, signatures);
      this.remember(p.wallet.account, s.credentialId);
      return { ok: true, signed: { kind: 'entry', signedAuthEntry: base64Encode(encodeScVal(signature)), signerAddress: p.wallet.account } };
    }

    const feeKey = await holdFeeKey(feeSeed);
    const feePayer = feeKey.payer(p.wallet.feeAccount);
    const bounds = { ...(p.sent.timeBounds ? { timeBounds: p.sent.timeBounds } : {}), ...(p.sent.ledgerBounds ? { ledgerBounds: p.sent.ledgerBounds } : {}) };
    const maxFee = confirmedFeeLimit(cfg, p.fee);
    let record: TxRecord;
    try {
      const prepared = target.unsigned
        ? await completeContractCall(cfg, target.unsigned, signatures, { feePayer, label: 'site-call', maxFee, ...bounds })
        : await completeFeeOnlyCall(cfg, p.open, { feePayer, label: 'site-call', maxFee, validForLedgers: AUTH_LEDGERS, ...bounds });
      record = prepared.record;
      checkSignedSiteTransaction(record, p.sent, p.wallet.feeAccount, p.wallet.account);
    } catch (error) {
      feeKey.forget();
      if (isNetworkFailure(error) || error instanceof ArchivedEntriesError) return { ok: false, reason: 'network' };
      const stop = stopOf(error);
      if (stop) return { ok: false, stop };
      // A signed transaction that does not match what was asked: a wallet bug; nothing goes out.
      return { ok: false, stop: { kind: 'invalid', code: -1, reason: 'internal-error', detail: error instanceof Error ? error.message : String(error) } };
    }
    this.stopRefresh();
    this.remember(p.wallet.account, s.credentialId);
    // Held until sendOperations() sends it: it forgets the fee key.
    p.done = { record, feeKey, signedAt: target.signedAt };
    return { ok: true, signed: { kind: 'transaction' } };
  }

  /**
   * What a passkey's confirmation gives: the account's signatures over
   * `digest` (none without one) and its fee key's seed, for the caller to use
   * and wipe. The PRF output is wiped here.
   */
  private async signWith(
    cfg: ChainConfig,
    p: Pending,
    s: Signing,
    digest: Uint8Array | null,
    a: PasskeyAssertion,
  ): Promise<{ ok: true; signatures: SignerSignature[]; feeSeed: Uint8Array } | { ok: false; reason: 'cancelled' | 'network' }> {
    const contractId = p.wallet.contractId;
    const feeSeed = deriveFeeSeed(a.prf, contractId);
    try {
      // The PRF output must give this rule's fee key: else it is not the passkey the rule was made with.
      const pair = ed25519KeyPairFromSeed(feeSeed);
      wipe(pair.secretKey);
      if (!equalBytes(pair.publicKey, s.rule.passkey.feePublicKey)) throw new SignerMismatchError('the passkey gives another fee key');
      let signatures: SignerSignature[] = [];
      if (digest !== null) {
        if (s.rule.kind === 'ml-dsa-passkey' && s.passkeyKey === null) s.passkeyKey = await reading(() => this.keyOf(cfg, s));
        signatures = signaturesFor(cfg, s, a, contractId, digest);
      }
      return { ok: true, signatures, feeSeed };
    } catch (error) {
      wipe(feeSeed);
      if (error instanceof SignerMismatchError) return { ok: false, reason: 'cancelled' };
      if (error instanceof NetworkUnavailable) return { ok: false, reason: 'network' };
      throw error;
    } finally {
      wipe(a.prf);
    }
  }

  private async keyOf(cfg: ChainConfig, s: Signing): Promise<PasskeyPublicKey | null> {
    const key = await passkeyKeyOf(cfg, [s.rule]);
    return key.state === 'ok' ? key.publicKey : null;
  }

  async sendOperations(handOver: (data: HandOver) => Promise<void>): Promise<OperationsSending> {
    const cfg = this.cfg;
    const p = this.pending;
    if (!cfg || !p || p.kind !== 'transaction' || !p.done) throw new Error('nothing signed to send');
    const { feeKey } = p.done;
    const account = p.wallet.account;
    // The same for every envelope of this request: when the signature was made, not when an envelope was built.
    const nonce = p.nonceLedgers === null ? null : { signedAt: p.done.signedAt, nonceLedgers: p.nonceLedgers };
    // The site holds where to find every envelope before it goes out, or it could not look the outcome up.
    const told = async (r: TxRecord): Promise<void> => {
      const data = operationsHandOver(r, account, nonce);
      try {
        await handOver(data);
      } catch {
        throw new NotAcknowledged();
      }
    };
    try {
      await told(p.done.record);
      // Nobody else ever held an envelope (the site gets none), so a refused one may be rebuilt as sendRecord
      // does; once the network has one, nothing more is sent: the site looks the outcome up itself.
      const out = await sendRecord(cfg, p.done.record, { feePayer: feeKey.payer(p.wallet.feeAccount), onRecord: told });
      if (out.status === 'refused') return { status: 'refused', codes: out.codes };
      return out.status === 'accepted' ? { status: 'accepted' } : { status: 'unknown' };
    } catch (error) {
      // An envelope the site did not acknowledge did not go out, and every one before it was refused.
      if (error instanceof NotAcknowledged) return { status: 'unreachable' };
      // A network failure comes only from sending, after the site acknowledged: one may have been taken.
      if (!isNetworkFailure(error)) throw error;
      return { status: 'unknown' };
    } finally {
      // Nothing more will be signed.
      feeKey.forget();
      p.done = null;
    }
  }

  release(): void {
    this.stopRefresh();
    const p = this.pending;
    if (p?.kind === 'transaction' && p.done) p.done.feeKey.forget();
    this.pending = null;
    this.functions = new Map();
    this.decimals = new Map();
  }

  // ---------- Helpers ----------

  /** The wallet, its rules and its fee account; null when it is not there or not set up. */
  private async readWallet(cfg: ChainConfig, account: string): Promise<Wallet | null> {
    let contractId: Uint8Array;
    try {
      contractId = decodeContractAddress(account);
    } catch {
      return null;
    }
    const read = await readWalletAccount(cfg, account);
    if (read.state === 'missing') return null;
    const feeAccount = read.value.view.feeAccount?.address;
    if (!feeAccount) return null;
    const fee = await readClassicAccount(cfg, feeAccount);
    if (fee.state !== 'live') return null;
    return { account, contractId, view: read.value.view, feeAccount, fee: fee.value };
  }

  /** The rule a passkey signs with: its plain one while a protection switch is half done. Null: not on this wallet. */
  private async signingFor(cfg: ChainConfig, wallet: Wallet, credentialId: Uint8Array): Promise<Signing> {
    const rules = rulesForCredential(wallet.view, credentialId);
    const rule = rules.find((r) => r.kind === 'p256') ?? rules[0];
    if (!rule) throw new Error('the passkey has no rule on this wallet');
    const key = rule.kind === 'ml-dsa-passkey' ? await passkeyKeyOf(cfg, [rule]) : null;
    return { rule, credentialId, passkeyKey: key?.state === 'ok' ? key.publicKey : null };
  }

  /** The passkey this device used last for `account`. */
  private lastCredential(account: string): Uint8Array | null {
    const last = this.store.readNow('lastAccount');
    if (!last || last.walletAddress !== account) return null;
    return fromBase64Url(last.credentialId) ?? null;
  }

  private remember(account: string, credentialId: Uint8Array): void {
    void this.store.write('lastAccount', { walletAddress: account, credentialId: toBase64Url(credentialId), usedAt: Date.now() }).catch(() => undefined);
  }

  private ceremony(how: CeremonyStart, challenge: Uint8Array, credentialIds: readonly Uint8Array[], purpose: string): Promise<PasskeyAssertion | null> {
    const run = this.passkeyPrompt.run(how, (signal) => this.passkeys.get({ challenge, credentialIds, signal, purpose, start: how }), late);
    return run.then((result) => (result === 'cancelled' || !result.ok ? null : result.value));
  }

  private keepLedgerFresh(cfg: ChainConfig): void {
    this.stopRefresh();
    this.refresh = setInterval(() => {
      void cfg.rpc.getLatestLedger().then(
        (l) => {
          if (this.pending && l.sequence > this.pending.latest) this.pending.latest = l.sequence;
        },
        () => undefined,
      );
    }, LEDGER_REFRESH_MS);
  }

  private stopRefresh(): void {
    if (this.refresh !== null) clearInterval(this.refresh);
    this.refresh = null;
  }
}

/** The site did not acknowledge an envelope: it was not sent. */
class NotAcknowledged extends Error {}

/** The calls an authorisation covers, the root first (contract functions only: anything else is refused before). */
function callsOf(root: AuthorizedInvocation): ContractCall[] {
  return [root, ...innerInvocations(root)].flatMap(({ function: f }) => (f.type === 'contractFn' ? [{ contract: scAddressToStrKey(f.contract), fn: f.functionName, args: f.args }] : []));
}

/** A top-up that did not get through for a reason of the network's; anything else is a bug. */
function topUpFailed(error: unknown, reason: TopUpFailure = 'failed'): TopUpResult {
  if (!isNetworkFailure(error) && !(error instanceof ArchivedEntriesError) && stopOf(error) === null) throw error;
  return { ok: false, reason };
}

/** A ceremony that ended after it was given up: its PRF output goes. */
function late(result: CeremonyResult<PasskeyAssertion>): void {
  if (result.ok) wipe(result.value.prf);
}

/** The wallet a passkey belongs to, from its user.id. */
function accountOf(a: PasskeyAssertion): string | null {
  if (!a.userHandle) return null;
  try {
    return encodeContractAddress(parseUserId(a.userHandle).contractId);
  } catch {
    return null;
  }
}

/** The passkey's signature, and with a hardened rule the ML-DSA key's from the same PRF output. */
function signaturesFor(cfg: ChainConfig, s: Signing, a: PasskeyAssertion, contractId: Uint8Array, digest: Uint8Array): SignerSignature[] {
  const external = s.rule.rule.signers.filter((x): x is Extract<Signer, { type: 'External' }> => x.type === 'External');
  const verifier = s.rule.kind === 'ml-dsa-passkey' ? cfg.contracts.mlDsaPasskeyVerifier : cfg.contracts.p256Verifier;
  const passkey = external.find((x) => x.verifier === verifier);
  if (!passkey) throw new SignerMismatchError('a passkey rule without a passkey signer');
  if (s.rule.kind === 'ml-dsa-passkey' && !s.passkeyKey) throw new SignerMismatchError('the passkey’s key is not available');
  const out: SignerSignature[] = [passkeySignature(passkey, a, s.rule.kind === 'ml-dsa-passkey' ? (s.passkeyKey ?? undefined) : undefined)];
  if (s.rule.kind === 'p256-hardened') {
    const hardening = external.find((x) => x.verifier === cfg.contracts.mlDsaVerifier);
    if (!hardening) throw new SignerMismatchError('a hardened rule without its ML-DSA signer');
    const pair = deriveHardeningKeyPair(a.prf, contractId);
    try {
      out.push(mlDsaSignature(hardening, pair, digest));
    } finally {
      wipe(pair.secretKey);
    }
  }
  return out;
}

/** Runs a read; a network failure becomes NetworkUnavailable. */
async function reading<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (isNetworkFailure(error)) throw new NetworkUnavailable();
    throw error;
  }
}
