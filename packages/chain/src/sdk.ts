/** Conversions between @manatee/core values and @stellar/stellar-sdk XDR objects, through XDR bytes. */
import { type AuthEntry, type ScVal, decodeAuthEntry, decodeScVal, encodeAuthEntry, encodeScVal } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';

export const toSdkScVal = (v: ScVal): xdr.ScVal => xdr.ScVal.fromXDR(encodeScVal(v));
export const fromSdkScVal = (v: xdr.ScVal): ScVal => decodeScVal(v.toXDR());
export const toSdkAuthEntry = (e: AuthEntry): xdr.SorobanAuthorizationEntry =>
  xdr.SorobanAuthorizationEntry.fromXDR(encodeAuthEntry(e));
export const fromSdkAuthEntry = (e: xdr.SorobanAuthorizationEntry): AuthEntry => decodeAuthEntry(e.toXDR());

