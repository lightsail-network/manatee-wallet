// What the screens need to know of an add request's text, without the wallet
// libraries (the mock build has none).

/** The start of a version 2 add request: an ML-DSA passkey's (core's PAIRING.requestPrefixMlDsa). */
export const ML_DSA_REQUEST_PREFIX = 'MANATEE-ADD-2.';

/** A version 1 request (a P-256 passkey) fits in a QR code; a version 2 one (ML-DSA, about 10,000 characters) does not. */
export function requestFitsQr(request: string): boolean {
  return !request.startsWith(ML_DSA_REQUEST_PREFIX);
}
