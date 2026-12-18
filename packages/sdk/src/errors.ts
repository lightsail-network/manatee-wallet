import type { ErrorReason, WalletError } from './types.js';

/** The errors the SDK gives itself, without asking the wallet. */
export function sdkError(code: number, reason: ErrorReason | undefined, message: string): WalletError {
  return reason === undefined ? { code, message } : { code, message, reason };
}

export const errors = {
  busy: () => sdkError(-3, 'busy', 'Another request to the wallet is still open.'),
  aborted: () => sdkError(-1, 'aborted', 'The site cancelled the request.'),
  popupBlocked: () => sdkError(-1, 'popup-blocked', 'The browser blocked the wallet window. Ask again from a click.'),
  popupClosed: () => sdkError(-4, 'popup-closed', 'The wallet window was closed.'),
  unreachable: (why: string) => sdkError(-1, 'wallet-unreachable', why),
  noAnswer: () =>
    sdkError(
      -1,
      'wallet-unreachable',
      'The wallet window did not answer. If this page sends Cross-Origin-Opener-Policy: same-origin, use same-origin-allow-popups.',
    ),
  noWindow: () => sdkError(-1, 'wallet-unreachable', 'There is no browser window to open the wallet from.'),
  violation: (what: string) => sdkError(-1, 'wallet-violation', what),
  invalidXdr: (what: string) => sdkError(-3, 'invalid-xdr', what),
  invalidOption: (what: string) => sdkError(-3, undefined, what),
  unsupportedMethod: (what: string) => sdkError(-5, 'unsupported-method', what),
  duplicateRequestId: () => sdkError(-3, 'duplicate-request-id', 'This requestId was already used on this site.'),
  unknownRequestId: () => sdkError(-6, 'unknown-request-id', 'This requestId is not known on this site.'),
  rpcUnavailable: (why: string) => sdkError(-2, 'rpc-unavailable', why),
  statusUnknown: () =>
    sdkError(-6, 'outcome-unknown', 'The RPC can no longer tell whether the operations took effect: it no longer keeps the ledgers that would show it.'),
};
