// A new passkey's public key, from the SubjectPublicKeyInfo the browser
// returns (AuthenticatorAttestationResponse.getPublicKey()).

/** DER of SubjectPublicKeyInfo for id-ecPublicKey on prime256v1, up to the BIT STRING contents. */
const P256_SPKI_PREFIX = Uint8Array.from([
  0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03,
  0x01, 0x07, 0x03, 0x42, 0x00,
]);

/** The 65-byte uncompressed point of a P-256 SPKI, or null for anything else (other curves, compressed points). */
export function p256PointFromSpki(spki: Uint8Array): Uint8Array | null {
  if (spki.length !== P256_SPKI_PREFIX.length + 65) return null;
  for (let i = 0; i < P256_SPKI_PREFIX.length; i += 1) if (spki[i] !== P256_SPKI_PREFIX[i]) return null;
  const point = spki.slice(P256_SPKI_PREFIX.length);
  return point[0] === 0x04 ? point : null;
}

/** True when the point is on the P-256 curve: WebCrypto refuses to import one that is not. */
export async function isOnP256(point: Uint8Array): Promise<boolean> {
  if (point.length !== 65 || point[0] !== 0x04) return false;
  try {
    const raw = new ArrayBuffer(65);
    new Uint8Array(raw).set(point);
    await crypto.subtle.importKey('raw', raw, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return true;
  } catch {
    return false;
  }
}

/** Wraps a point back into SPKI, for tests that stand in for a browser. */
export function p256SpkiFromPoint(point: Uint8Array): Uint8Array {
  const out = new Uint8Array(P256_SPKI_PREFIX.length + point.length);
  out.set(P256_SPKI_PREFIX);
  out.set(point, P256_SPKI_PREFIX.length);
  return out;
}
