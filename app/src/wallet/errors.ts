/**
 * The one error a read may reject with: the network (Stellar RPC) could not
 * be reached. Screens show "Could not reach the network." and "Try again".
 * Anything else thrown is a bug.
 */
export class NetworkUnavailable extends Error {
  override readonly name = 'NetworkUnavailable';
  constructor(message = 'Could not reach the network') {
    super(message);
  }
}

export function isNetworkUnavailable(error: unknown): error is NetworkUnavailable {
  return error instanceof NetworkUnavailable;
}
