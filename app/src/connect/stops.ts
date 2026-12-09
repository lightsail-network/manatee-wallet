// Why a request stops: from what the chain layer throws, and to what the
// site hears.

import {
  AuthorizationExpiredError,
  AuthorizationMismatchError,
  ContractCallError,
  FeeAccountMissingError,
  FeeTooHighError,
  ForeignAuthorizationError,
  SharedCodeArchivedError,
  SiteRequestError,
} from '@manatee/chain';
import { TooLargeToShow } from './describe';
import { type ProtocolError, protocolError } from './protocol';
import type { Stop } from './service';

/** What a chain error means for the request; null for anything that is a bug. */
export function stopOf(error: unknown): Stop | null {
  if (error instanceof SiteRequestError) {
    if (error.reason === 'forbidden-invocation') return { kind: 'refused' };
    return { kind: 'invalid', code: error.reason === 'unsupported-source' || error.reason === 'unsupported-option' ? -5 : -3, reason: error.reason, detail: error.message };
  }
  if (error instanceof TooLargeToShow) return { kind: 'invalid', code: -5, reason: 'unsupported-option', detail: error.message };
  if (error instanceof ContractCallError) return { kind: 'would-fail', detail: failureOf(error) };
  if (error instanceof FeeTooHighError) return { kind: 'invalid', code: -3, reason: 'fee-limit', detail: error.message };
  if (error instanceof ForeignAuthorizationError) return { kind: 'invalid', code: -3, reason: 'foreign-authorization', detail: error.message };
  if (error instanceof AuthorizationMismatchError) {
    return error.reason === 'count' ? { kind: 'invalid', code: -5, reason: 'unsupported-option', detail: error.message } : { kind: 'would-fail', detail: error.message };
  }
  if (error instanceof AuthorizationExpiredError) return { kind: 'invalid', code: -3, reason: 'expired', detail: error.message };
  if (error instanceof SharedCodeArchivedError || error instanceof FeeAccountMissingError) return { kind: 'not-ready' };
  return null;
}

const ERROR_TYPES = ['Contract', 'WasmVm', 'Context', 'Storage', 'Object', 'Crypto', 'Events', 'Budget', 'Value', 'Auth'];

/** Why a call would fail, in a line: the first error raised (the root cause), as the host writes it. */
function failureOf(error: ContractCallError): string | null {
  const first = error.errors[0];
  if (first) return `Error(${ERROR_TYPES[first.errorType] ?? first.errorType}, ${first.errorType === 0 ? `#${first.code}` : first.code})`;
  return /Error\([^)]*\)/.exec(error.detail)?.[0] ?? error.detail.split('\n')[0]?.slice(0, 200) ?? null;
}

/** What the site hears when a request stops. */
export function stopError(stop: Stop): ProtocolError {
  switch (stop.kind) {
    case 'would-fail':
      return protocolError('simulation-failed', stop.detail ? [stop.detail] : undefined);
    case 'fee-low':
      return protocolError('insufficient-fee-balance');
    case 'refused':
      return protocolError('forbidden-invocation');
    case 'network':
      return protocolError('network-mismatch');
    case 'other-wallet':
      return protocolError('address-mismatch');
    case 'timeout':
      return protocolError('timeout');
    case 'not-ready':
      return protocolError('account-not-ready');
    case 'invalid':
      return { ...protocolError(stop.reason, stop.detail ? [stop.detail] : undefined), code: stop.code };
  }
}
