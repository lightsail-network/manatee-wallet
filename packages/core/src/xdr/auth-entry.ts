/**
 * Soroban authorisation entries (`SorobanAuthorizationEntry`) and the
 * standard payload an address signs for one (section 10).
 *
 * Credentials `SOURCE_ACCOUNT` (0), `ADDRESS` (1) and `ADDRESS_V2` (2) are
 * supported. `ADDRESS_WITH_DELEGATES` (3) is refused: the rules the wallet
 * creates have no delegated signers.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { utf8ToBytes } from '@noble/hashes/utils.js';
import {
  type ContractExecutable,
  type ScAddress,
  type ScVal,
  readContractExecutable,
  readScAddress,
  readScVal,
  writeContractExecutable,
  writeScAddress,
  writeScVal,
} from './scval.ts';
import { XdrError, type XdrReader, type XdrWriter, decodeXdr, encodeXdr } from './codec.ts';

export type Asset =
  | { readonly type: 'native' }
  | { readonly type: 'alphanum4'; readonly code: Uint8Array; readonly issuer: Uint8Array }
  | { readonly type: 'alphanum12'; readonly code: Uint8Array; readonly issuer: Uint8Array };

export type ContractIdPreimage =
  | { readonly type: 'fromAddress'; readonly address: ScAddress; readonly salt: Uint8Array }
  | { readonly type: 'fromAsset'; readonly asset: Asset };

export type AuthorizedFunction =
  | {
      readonly type: 'contractFn';
      readonly contract: ScAddress;
      readonly functionName: string;
      readonly args: readonly ScVal[];
    }
  | {
      readonly type: 'createContract';
      readonly preimage: ContractIdPreimage;
      readonly executable: ContractExecutable;
    }
  | {
      readonly type: 'createContractV2';
      readonly preimage: ContractIdPreimage;
      readonly executable: ContractExecutable;
      readonly constructorArgs: readonly ScVal[];
    };

export interface AuthorizedInvocation {
  readonly function: AuthorizedFunction;
  readonly subInvocations: readonly AuthorizedInvocation[];
}

export interface AddressCredentials {
  readonly address: ScAddress;
  readonly nonce: bigint;
  readonly signatureExpirationLedger: number;
  readonly signature: ScVal;
}

export type AuthCredentials =
  | { readonly type: 'sourceAccount' }
  /** `SOROBAN_CREDENTIALS_ADDRESS` (1): the payload does not name the address. */
  | ({ readonly type: 'address' } & AddressCredentials)
  /** `SOROBAN_CREDENTIALS_ADDRESS_V2` (2): the payload names the address. */
  | ({ readonly type: 'addressV2' } & AddressCredentials);

export type AddressCredentialType = 'address' | 'addressV2';

export interface AuthEntry {
  readonly credentials: AuthCredentials;
  readonly rootInvocation: AuthorizedInvocation;
}

const ENVELOPE_TYPE_SOROBAN_AUTHORIZATION = 9;
const ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS = 10;
const SYMBOL_RE = /^[A-Za-z0-9_]{0,32}$/;

// ------------------------------------------------------------------ writers

function writeAsset(w: XdrWriter, a: Asset): void {
  switch (a.type) {
    case 'native':
      w.u32(0);
      return;
    case 'alphanum4':
      w.u32(1).fixed(a.code, 4).u32(0).fixed(a.issuer, 32);
      return;
    case 'alphanum12':
      w.u32(2).fixed(a.code, 12).u32(0).fixed(a.issuer, 32);
      return;
  }
}

function writePreimage(w: XdrWriter, p: ContractIdPreimage): void {
  if (p.type === 'fromAddress') {
    w.u32(0);
    writeScAddress(w, p.address);
    w.fixed(p.salt, 32);
  } else {
    w.u32(1);
    writeAsset(w, p.asset);
  }
}

function writeArgs(w: XdrWriter, args: readonly ScVal[]): void {
  w.u32(args.length);
  for (const a of args) writeScVal(w, a);
}

function writeFunction(w: XdrWriter, f: AuthorizedFunction): void {
  switch (f.type) {
    case 'contractFn':
      if (!SYMBOL_RE.test(f.functionName)) throw new XdrError('invalid function name');
      w.u32(0);
      writeScAddress(w, f.contract);
      w.var(utf8ToBytes(f.functionName), 32);
      writeArgs(w, f.args);
      return;
    case 'createContract':
      w.u32(1);
      writePreimage(w, f.preimage);
      writeContractExecutable(w, f.executable);
      return;
    case 'createContractV2':
      w.u32(2);
      writePreimage(w, f.preimage);
      writeContractExecutable(w, f.executable);
      writeArgs(w, f.constructorArgs);
      return;
  }
}

export function writeInvocation(w: XdrWriter, inv: AuthorizedInvocation): void {
  writeFunction(w, inv.function);
  w.u32(inv.subInvocations.length);
  for (const sub of inv.subInvocations) writeInvocation(w, sub);
}

export function writeAuthEntry(w: XdrWriter, e: AuthEntry): void {
  const c = e.credentials;
  if (c.type === 'sourceAccount') {
    w.u32(0);
  } else {
    w.u32(c.type === 'address' ? 1 : 2);
    writeScAddress(w, c.address);
    w.i64(c.nonce).u32(c.signatureExpirationLedger);
    writeScVal(w, c.signature);
  }
  writeInvocation(w, e.rootInvocation);
}

// ------------------------------------------------------------------ readers

function readAsset(r: XdrReader): Asset {
  const t = r.u32();
  const issuer = (): Uint8Array => {
    const keyType = r.u32();
    if (keyType !== 0) throw new XdrError(`unknown public key type ${keyType}`);
    return r.fixed(32);
  };
  if (t === 0) return { type: 'native' };
  if (t === 1) {
    const code = r.fixed(4);
    return { type: 'alphanum4', code, issuer: issuer() };
  }
  if (t === 2) {
    const code = r.fixed(12);
    return { type: 'alphanum12', code, issuer: issuer() };
  }
  throw new XdrError(`unknown asset type ${t}`);
}

function readPreimage(r: XdrReader): ContractIdPreimage {
  const t = r.u32();
  if (t === 0) {
    const address = readScAddress(r);
    return { type: 'fromAddress', address, salt: r.fixed(32) };
  }
  if (t === 1) return { type: 'fromAsset', asset: readAsset(r) };
  throw new XdrError(`unknown contract id preimage type ${t}`);
}

function readArgs(r: XdrReader): ScVal[] {
  const n = r.arrayLength();
  const out: ScVal[] = [];
  for (let i = 0; i < n; i++) out.push(readScVal(r));
  return out;
}

function readFunction(r: XdrReader): AuthorizedFunction {
  const t = r.u32();
  if (t === 0) {
    const contract = readScAddress(r);
    const functionName = String.fromCharCode(...r.var(32));
    if (!SYMBOL_RE.test(functionName)) throw new XdrError('invalid function name');
    return { type: 'contractFn', contract, functionName, args: readArgs(r) };
  }
  if (t === 1 || t === 2) {
    const preimage = readPreimage(r);
    const executable = readContractExecutable(r);
    if (t === 1) return { type: 'createContract', preimage, executable };
    return { type: 'createContractV2', preimage, executable, constructorArgs: readArgs(r) };
  }
  throw new XdrError(`unknown authorized function type ${t}`);
}

export function readInvocation(r: XdrReader, depth = 0): AuthorizedInvocation {
  if (depth > 100) throw new XdrError('invocation tree nested too deeply');
  const fn = readFunction(r);
  const n = r.arrayLength();
  const subInvocations: AuthorizedInvocation[] = [];
  for (let i = 0; i < n; i++) subInvocations.push(readInvocation(r, depth + 1));
  return { function: fn, subInvocations };
}

export function readAuthEntry(r: XdrReader): AuthEntry {
  const t = r.u32();
  let credentials: AuthCredentials;
  if (t === 0) {
    credentials = { type: 'sourceAccount' };
  } else if (t === 1 || t === 2) {
    const address = readScAddress(r);
    const nonce = r.i64();
    const signatureExpirationLedger = r.u32();
    const type = t === 1 ? 'address' : 'addressV2';
    credentials = { type, address, nonce, signatureExpirationLedger, signature: readScVal(r) };
  } else if (t === 3) {
    throw new XdrError('credentials type 3 (ADDRESS_WITH_DELEGATES) is not supported');
  } else {
    throw new XdrError(`unknown credentials type ${t}`);
  }
  return { credentials, rootInvocation: readInvocation(r) };
}

export function encodeAuthEntry(entry: AuthEntry): Uint8Array {
  return encodeXdr((w) => writeAuthEntry(w, entry));
}

export function decodeAuthEntry(bytes: Uint8Array): AuthEntry {
  return decodeXdr(bytes, readAuthEntry);
}

export function encodeInvocation(inv: AuthorizedInvocation): Uint8Array {
  return encodeXdr((w) => writeInvocation(w, inv));
}

// ------------------------------------------------------------------ payload

/** The invocations of a tree in pre-order: the root, then each sub-invocation with its own. */
export function invocationsInPreOrder(root: AuthorizedInvocation): AuthorizedInvocation[] {
  const out: AuthorizedInvocation[] = [];
  const visit = (inv: AuthorizedInvocation): void => {
    out.push(inv);
    for (const sub of inv.subInvocations) visit(sub);
  };
  visit(root);
  return out;
}

/** How many invocations a tree has: the length `context_rule_ids` must have. */
export function countInvocations(root: AuthorizedInvocation): number {
  return invocationsInPreOrder(root).length;
}

/**
 * The payload the host passes to `__check_auth`: `SHA-256(XDR(HashIdPreimage))`.
 *
 * - Without `withAddress` (credentials `ADDRESS`, 1):
 *   `ENVELOPE_TYPE_SOROBAN_AUTHORIZATION` (9) with
 *   `network_id, nonce, signature_expiration_ledger, invocation`.
 * - With `withAddress` (credentials `ADDRESS_V2`, 2):
 *   `ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS` (10) with
 *   `network_id, nonce, signature_expiration_ledger, address, invocation`.
 */
export function signaturePayload(params: {
  readonly networkId: Uint8Array;
  readonly nonce: bigint;
  readonly signatureExpirationLedger: number;
  readonly invocation: AuthorizedInvocation;
  readonly withAddress?: ScAddress;
}): Uint8Array {
  return sha256(
    encodeXdr((w) => {
      const address = params.withAddress;
      w.u32(
        address === undefined
          ? ENVELOPE_TYPE_SOROBAN_AUTHORIZATION
          : ENVELOPE_TYPE_SOROBAN_AUTHORIZATION_WITH_ADDRESS,
      )
        .fixed(params.networkId, 32)
        .i64(params.nonce)
        .u32(params.signatureExpirationLedger);
      if (address !== undefined) writeScAddress(w, address);
      writeInvocation(w, params.invocation);
    }),
  );
}

/** The payload of an entry with address credentials, chosen by its credential type. */
export function entrySignaturePayload(networkId: Uint8Array, entry: AuthEntry): Uint8Array {
  const c = entry.credentials;
  if (c.type === 'sourceAccount') throw new XdrError('the entry does not have address credentials');
  return signaturePayload({
    networkId,
    nonce: c.nonce,
    signatureExpirationLedger: c.signatureExpirationLedger,
    invocation: entry.rootInvocation,
    ...(c.type === 'addressV2' ? { withAddress: c.address } : {}),
  });
}
