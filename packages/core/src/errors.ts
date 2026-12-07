export type ManateeErrorCode =
  /** A byte string has the wrong length. */
  | 'invalid-length'
  /** A layout version byte is not one this library knows. */
  | 'unknown-version'
  /** A field holds a value outside its allowed set. */
  | 'invalid-field'
  /** A public key is not a valid point. */
  | 'invalid-public-key'
  /** A Stellar strkey (`G…`, `C…`) is malformed or of the wrong kind. */
  | 'invalid-address'
  /** A recovery code failed validation; see `RecoveryCodeError`. */
  | 'invalid-recovery-code'
  /** Malformed XDR, or XDR of an unexpected type. */
  | 'invalid-xdr'
  /** A contract value (ScVal) does not have the expected shape. */
  | 'invalid-value'
  /** A WebAuthn signature or assertion is malformed. */
  | 'invalid-signature';

/** The single error type thrown by this package. Messages never contain secrets. */
export class ManateeError extends Error {
  readonly code: ManateeErrorCode;

  constructor(code: ManateeErrorCode, message: string) {
    super(message);
    this.name = 'ManateeError';
    this.code = code;
  }
}

export function assertLength(bytes: Uint8Array, length: number, what: string): void {
  if (!(bytes instanceof Uint8Array)) {
    throw new ManateeError('invalid-length', `${what} must be a Uint8Array`);
  }
  if (bytes.length !== length) {
    throw new ManateeError('invalid-length', `${what} must be ${length} bytes, got ${bytes.length}`);
  }
}
