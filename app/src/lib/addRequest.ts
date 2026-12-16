// What the screens need to know of an add request's text, without the wallet
// libraries (the mock build has none).

/** The most characters one QR code holds at level M in byte mode (version 40), as QrCode draws it. */
export const QR_MAX_CHARACTERS = 2331;

/** A P-256 passkey's request (about 550 characters) fits in a QR code; an ML-DSA passkey's (about 5,300 to 10,000) does not. */
export function requestFitsQr(request: string): boolean {
  return request.length <= QR_MAX_CHARACTERS;
}
