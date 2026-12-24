/** Conversions between @manatee/core values and @stellar/stellar-sdk XDR objects, through XDR bytes. */
import { type ScVal, decodeScVal, encodeScVal } from '@manatee/core';
import { xdr } from '@stellar/stellar-sdk/base';

export const toSdkScVal = (v: ScVal): xdr.ScVal => xdr.ScVal.fromXDR(encodeScVal(v));
export const fromSdkScVal = (v: xdr.ScVal): ScVal => decodeScVal(v.toXDR());
