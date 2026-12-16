/**
 * spec/vectors/pairing.json: section 14, one valid exchange made with the
 * software authenticator and invalid requests that each fail one check.
 */
import { sha256 } from '@noble/hashes/sha2.js';
import { base64urlnopad } from '@scure/base';
import {
  NETWORK_PASSPHRASE,
  WALLET_SITE,
  P256_ORDER,
  type PairingCode,
  addRequestChallenge,
  buildAddRequest,
  ascii,
  bytesToHex,
  concatBytes,
  derSignatureToCompact,
  deriveFeeKeyPair,
  deriveHardeningKeyPair,
  ed25519KeyPairFromSeed,
  encodeAddRequest,
  hexToBytes,
  makePairingCode,
  mlDsaPublicKeyHash,
  parseAddRequest,
  verifyAddRequest,
  walletAddress,
  scAddressFromStrKey,
} from '../src/index.ts';
import { SoftAuthenticator } from '../testing/soft-authenticator.ts';
import { WORLD } from './contracts-vectors.ts';

const hex = bytesToHex;
const fill = (byte: number, n = 32): Uint8Array => new Uint8Array(n).fill(byte);
const range = (start: number, n: number): Uint8Array =>
  Uint8Array.from({ length: n }, (_, i) => (start + i) & 0xff);

export function pairingVectors(common: Record<string, unknown>) {
  const account = walletAddress(
    WORLD.networkPassphrase,
    WORLD.contracts.deployer,
    ed25519KeyPairFromSeed(WORLD.ephemeralSeed).publicKey,
  );
  const sc = scAddressFromStrKey(account);
  if (sc.type !== 'contract') throw new Error('unreachable');
  const contractId = sc.contractId;
  const nonce = range(0x50, 16);
  const pairing = makePairingCode({ networkPassphrase: WORLD.networkPassphrase, contractId, nonce });
  const prf = range(0x20, 32);
  const secret = fill(0x08);
  const site = WALLET_SITE.testnet;
  const authenticator = new SoftAuthenticator({
    secretKey: secret,
    credentialId: fill(0xd2, 16),
    rpId: site.rpId,
    origin: site.origin,
  });
  const hardeningPublicKey = deriveHardeningKeyPair(prf, contractId).publicKey;
  const passkey = {
    publicKey: authenticator.key,
    hardeningKeyHash: mlDsaPublicKeyHash(hardeningPublicKey),
    feePublicKey: deriveFeeKeyPair(prf, contractId).publicKey,
    credentialId: authenticator.credentialId,
  };
  const challenge = addRequestChallenge(pairing, passkey);
  const valid = buildAddRequest(passkey, authenticator.assert(challenge));

  const requestBytes = (text: string) => base64urlnopad.decode(text.slice('MANATEE-ADD-1.'.length));
  const toText = (bytes: Uint8Array) => 'MANATEE-ADD-1.' + base64urlnopad.encode(bytes);
  const parsedAny = parseAddRequest(valid);
  if (parsedAny.hardeningKeyHash === undefined) throw new Error('unreachable');
  const parsedValid = parsedAny;
  const edit = (f: (r: typeof parsedValid) => Parameters<typeof encodeAddRequest>[0]) => toText(encodeAddRequest(f(parsedValid)));
  const forPairing = (p: PairingCode) =>
    buildAddRequest(passkey, authenticator.assert(addRequestChallenge(p, passkey)));
  const withAuthenticator = (a: SoftAuthenticator, type?: string) =>
    buildAddRequest(passkey, a.assert(challenge, type === undefined ? {} : { type }));
  const other = (o: Partial<ConstructorParameters<typeof SoftAuthenticator>[0]>) =>
    new SoftAuthenticator({
      rpId: site.rpId,
      origin: site.origin,
      ...o,
      secretKey: o.secretKey ?? secret,
      credentialId: o.credentialId ?? passkey.credentialId,
    });
  const raw = requestBytes(valid);
  // Offsets in the request: version 0, alg 1, public key 2..66, hardening hash 67..98, fee key 99..130, id length 131.
  const at = { publicKey: 2, hardeningHash: 67, feeKey: 99, idLength: 131 };

  // The layout before the algorithm byte and the hardening hash, signed over its own challenge: no longer read.
  const oldChallenge = sha256(
    concatBytes(ascii('manatee-wallet/add-request/v1'), pairing.bytes, passkey.publicKey.bytes, passkey.feePublicKey, passkey.credentialId),
  );
  const oldAssertion = authenticator.assert(oldChallenge);
  const u16 = (n: number) => [n >> 8, n & 0xff];
  const oldLayout = new Uint8Array([
    1,
    ...passkey.publicKey.bytes,
    ...passkey.feePublicKey,
    passkey.credentialId.length,
    ...passkey.credentialId,
    ...u16(oldAssertion.authenticatorData.length),
    ...oldAssertion.authenticatorData,
    ...u16(oldAssertion.clientDataJSON.length),
    ...oldAssertion.clientDataJSON,
    ...derSignatureToCompact(oldAssertion.signature),
  ]);

  const invalid: { comment: string; request: string; problems: string[] }[] = [
    {
      comment: 'Made for a pairing code with another nonce.',
      request: forPairing(
        makePairingCode({ networkPassphrase: WORLD.networkPassphrase, contractId, nonce: range(0x60, 16) }),
      ),
      problems: ['challenge'],
    },
    {
      comment: 'Made for a pairing code of another network (mainnet).',
      request: forPairing(
        makePairingCode({ networkPassphrase: NETWORK_PASSPHRASE.mainnet, contractId, nonce }),
      ),
      problems: ['challenge'],
    },
    {
      comment: 'Assertion made on another origin.',
      request: withAuthenticator(other({ origin: 'https://manatee.example' })),
      problems: ['origin'],
    },
    {
      comment: 'Passkey of another RP ID.',
      request: withAuthenticator(other({ rpId: 'manatee.example' })),
      problems: ['rp-id-hash'],
    },
    {
      comment: 'User-verified flag missing (flags UP|BE|BS).',
      request: withAuthenticator(other({ flags: 0x19 })),
      problems: ['user-verified'],
    },
    {
      comment: 'client_data type is webauthn.create.',
      request: withAuthenticator(authenticator, 'webauthn.create'),
      problems: ['type'],
    },
    {
      comment: 'Hardening hash changed after signing (to 0b x32).',
      request: edit((r) => ({ ...r, hardeningKeyHash: fill(0x0b) })),
      problems: ['challenge'],
    },
    {
      comment: 'Fee key changed after signing (to the fee key with index 1).',
      request: edit((r) => ({ ...r, feePublicKey: deriveFeeKeyPair(prf, contractId, 1).publicKey })),
      problems: ['challenge'],
    },
    {
      comment: 'Credential id changed after signing (last byte).',
      request: edit((r) => ({
        ...r,
        credentialId: new Uint8Array([...r.credentialId.subarray(0, 15), 0xd3]),
      })),
      problems: ['challenge'],
    },
    {
      comment: 'Signed by another key (P-256 scalar 09 x32) over the right challenge.',
      request: edit((r) => {
        const b = parseAddRequest(withAuthenticatorKey(fill(0x09)));
        return { ...r, signature: b.signature };
      }),
      problems: ['signature'],
    },
    {
      comment: 'The same signature with s replaced by n - s (high s).',
      request: edit((r) => {
        const s = BigInt('0x' + hex(r.signature.subarray(32)));
        return {
          ...r,
          signature: new Uint8Array([
            ...r.signature.subarray(0, 32),
            ...hexToBytes((P256_ORDER - s).toString(16).padStart(64, '0')),
          ]),
        };
      }),
      problems: ['high-s'],
    },
    {
      comment: 'One byte appended.',
      request: toText(new Uint8Array([...raw, 0])),
      problems: ['trailing-bytes'],
    },
    {
      comment: 'Layout version 0x02.',
      request: toText(new Uint8Array([2, ...raw.subarray(1)])),
      problems: ['version'],
    },
    {
      comment: 'Last byte of the signature missing.',
      request: toText(raw.subarray(0, raw.length - 1)),
      problems: ['truncated'],
    },
    {
      comment: 'Unknown alg 0x02.',
      request: toText(new Uint8Array([1, 2, ...raw.subarray(2)])),
      problems: ['algorithm'],
    },
    {
      comment: 'Empty credential id (length byte 0, the id removed).',
      request: toText(
        new Uint8Array([...raw.subarray(0, at.idLength), 0, ...raw.subarray(at.idLength + 1 + passkey.credentialId.length)]),
      ),
      problems: ['credential-id-length'],
    },
    {
      comment: 'Public key not on the curve (last byte of y changed).',
      request: toText(new Uint8Array([...raw.subarray(0, at.hardeningHash - 1), raw[at.hardeningHash - 1]! ^ 1, ...raw.subarray(at.hardeningHash)])),
      problems: ['public-key'],
    },
    {
      comment: 'Fee key not an Ed25519 public key (y = 2 has no point).',
      request: toText(
        new Uint8Array([...raw.subarray(0, at.feeKey), 2, ...new Uint8Array(31), ...raw.subarray(at.feeKey + 32)]),
      ),
      problems: ['fee-key'],
    },
    {
      comment: 'Wrong prefix.',
      request: 'MANATEE-ADD-3.' + valid.slice('MANATEE-ADD-1.'.length),
      problems: ['format'],
    },
    {
      comment: 'Under MANATEE-ADD-2., the prefix of an older layout for ML-DSA passkeys.',
      request: 'MANATEE-ADD-2.' + valid.slice('MANATEE-ADD-1.'.length),
      problems: ['format'],
    },
    {
      comment: 'The older layout without alg and hardening hash (0x01 || public_key || fee_pk || ...), signed over that layout\'s challenge: its first key byte 0x04 is read as alg.',
      request: toText(oldLayout),
      problems: ['algorithm'],
    },
  ];

  function withAuthenticatorKey(key: Uint8Array): string {
    return buildAddRequest(passkey, other({ secretKey: key }).assert(challenge));
  }

  const check = (request: string) =>
    verifyAddRequest({ request, pairing, origin: site.origin, rpId: site.rpId });
  const ok = check(valid);
  if (!ok.ok) throw new Error(`valid request refused: ${ok.problems.join(', ')}`);
  for (const c of invalid) {
    const r = check(c.request);
    const got = r.ok ? [] : r.problems;
    if (JSON.stringify(got) !== JSON.stringify(c.problems))
      throw new Error(`${c.comment}: got ${got.join(', ')}`);
  }

  const parsed = parsedValid;
  return {
    ...common,
    description:
      'Section 14: a pairing code and a P-256 passkey\'s add request made with the software authenticator (deterministic ECDSA, RFC 6979), and invalid requests that each fail exactly one check. Check every request against pairing.text with the origin and rp_id given. problems lists what the reference implementation reports (packages/core verifyAddRequest). An ML-DSA passkey\'s request is in ml-dsa-passkey.json (add_request).',
    network_passphrase: WORLD.networkPassphrase,
    origin: site.origin,
    rp_id: site.rpId,
    pairing: {
      account,
      contract_id_hex: hex(contractId),
      nonce_hex: hex(nonce),
      network_id_hex: hex(pairing.networkId),
      bytes_hex: hex(pairing.bytes),
      text: pairing.text,
    },
    new_passkey: {
      p256_secret_scalar_hex: hex(secret),
      public_key_hex: hex(passkey.publicKey.bytes),
      prf_hex: hex(prf),
      hardening_public_key_sha256_hex: hex(passkey.hardeningKeyHash),
      fee_public_key_hex: hex(passkey.feePublicKey),
      credential_id_hex: hex(passkey.credentialId),
      flags: authenticator.flags,
    },
    valid: {
      challenge_hex: hex(challenge),
      authenticator_data_hex: hex(parsed.authenticatorData),
      client_data_json: new TextDecoder().decode(parsed.clientDataJSON),
      signature_hex: hex(parsed.signature),
      request_hex: hex(raw),
      request: valid,
    },
    invalid: invalid.map((c) => ({ comment: c.comment, request: c.request, problems: c.problems })),
  };
}
