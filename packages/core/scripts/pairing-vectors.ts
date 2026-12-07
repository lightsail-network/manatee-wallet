/**
 * spec/vectors/pairing.json: section 14, one valid exchange made with the
 * software authenticator and invalid requests that each fail one check.
 */
import { base64urlnopad } from '@scure/base';
import {
  NETWORK_PASSPHRASE,
  WALLET_SITE,
  P256_ORDER,
  type PairingCode,
  addRequestChallenge,
  buildAddRequest,
  bytesToHex,
  deriveFeeKeyPair,
  ed25519KeyPairFromSeed,
  encodeAddRequest,
  hexToBytes,
  makePairingCode,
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
  const passkey = {
    publicKey: authenticator.key,
    feePublicKey: deriveFeeKeyPair(prf, contractId).publicKey,
    credentialId: authenticator.credentialId,
  };
  const challenge = addRequestChallenge(pairing, passkey);
  const valid = buildAddRequest(passkey, authenticator.assert(challenge));

  const requestBytes = (text: string) => base64urlnopad.decode(text.slice('MANATEE-ADD-1.'.length));
  const toText = (bytes: Uint8Array) => 'MANATEE-ADD-1.' + base64urlnopad.encode(bytes);
  const edit = (f: (r: ReturnType<typeof parseAddRequest>) => Parameters<typeof encodeAddRequest>[0]) =>
    toText(encodeAddRequest(f(parseAddRequest(valid))));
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
      comment: 'Empty credential id (length byte 0, the id removed).',
      request: toText(
        new Uint8Array([...raw.subarray(0, 98), 0, ...raw.subarray(99 + passkey.credentialId.length)]),
      ),
      problems: ['credential-id-length'],
    },
    {
      comment: 'Public key not on the curve (last byte of y changed).',
      request: toText(new Uint8Array([...raw.subarray(0, 65), raw[65]! ^ 1, ...raw.subarray(66)])),
      problems: ['public-key'],
    },
    {
      comment: 'Fee key not an Ed25519 public key (y = 2 has no point).',
      request: toText(
        new Uint8Array([...raw.subarray(0, 66), 2, ...new Uint8Array(31), ...raw.subarray(98)]),
      ),
      problems: ['fee-key'],
    },
    {
      comment: 'Wrong prefix.',
      request: 'MANATEE-ADD-3.' + valid.slice('MANATEE-ADD-1.'.length),
      problems: ['format'],
    },
    {
      comment: 'A version 1 request under the version 2 prefix (ML-DSA passkeys).',
      request: 'MANATEE-ADD-2.' + valid.slice('MANATEE-ADD-1.'.length),
      problems: ['version'],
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

  const parsed = parseAddRequest(valid);
  return {
    ...common,
    description:
      'Section 14: a pairing code and an add request made with the software authenticator (deterministic ECDSA, RFC 6979), and invalid requests that each fail exactly one check. Check every request against pairing.text with the origin and rp_id given. problems lists what the reference implementation reports (packages/core verifyAddRequest).',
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
