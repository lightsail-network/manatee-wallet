import { unmuxAddress } from '@manatee/core';
import type { NetworkId } from '../config/networks';

/** Mainnet deposit accounts that require a memo when addressed directly. */
const mainnetDeposits = new Map<string, string>([
  // https://support.kraken.com/articles/360000184543-memo-for-stellar-lumens-xlm-deposits
  ['GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM', 'Kraken'],
  ['GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6', 'Binance'],
  ['GABRNO3RCFT5VS3JZ5K6A5PBVI47BKKNO6SH3XFQQHIPCW5AWIU3F4SL', 'Bitpanda'],
  ['GB5CLRWUCBQ6DFK2LR5ZMWJ7QCVEB3XKMPTQUYCDIYB4DRZJBEW6M26D', 'Coinbase'],
  ['GBOYDKMW7MKSXV3UAPTEWVF3IX2EIJ4YOCEH6MOO5XTYOJKIH73YESVB', 'Coinbase'],
  ['GC23BCI644P66PPNRGRMKFFVQZZXE3CSCGMFIYFV5OW4WCPM2XICKWQZ', 'Coinbase'],
  ['GC5PFAXPL3BYIRHLMUFD3E353DINA6A52DXJIXLKQEVO2GA7WFWGWCFS', 'Coinbase'],
  ['GC7IYMZAKIPQSS7XX5DADZLZ3NZBRPTYA3ZADOFYOX3SGR5LVGDQTOSF', 'Bybit'],
  ['GCDBX7GTQWJFTAJCJUGV4KXJZE6Q527YRLW75GYDJ2ODSVBOXCS4W7VS', 'MEXC'],
  ['GCFN6RGQLZXK4XTIL524EXXAFHTAQMNEEI5P5VBWDME5JEXPNSVTIH3V', 'Coinbase'],
  ['GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC', 'Coinbase'],
  ['GCVLELPP5ZIDS6B4VFVZDNUEIGAYSRH3QHFJUO75XSCK3RSBY5FEXJ5N', 'Coinbase'],
  ['GCZLCMUM4Q4H324CTT3753P6656CYR4KPLHYFPGYPGE6JVHONGLNRDI5', 'Upbit'],
  ['GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37', 'Coinbase'],
  ['GDS2WFLIJID6BDM64FGUD7MNOVZUEWHJ5VJPO2GQ32KOZCYIYIRIQTG6', 'Coinbase'],
  ['GDT7ARDYZRBXXYOCSQ3MUMISTITSSRWZI6KR2A5L5Q3KB4QIZHGYMTIH', 'Bybit'],
  ['GDZHDOITT5W2S35LVJZRLUAUXLU7UEDEAN4R7O4VA5FFGKG7RHC4NPSC', 'Coinbase'],
]);

const deposits: Record<NetworkId, ReadonlyMap<string, string>> = {
  mainnet: mainnetDeposits,
  testnet: new Map([
    ['GATESTEXCHANGEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAEWLZ', 'Test'],
  ]),
  local: new Map(),
};

/** Look up a checked address. An M address carries its own ID and stays intact for payment. */
export function exchangeDeposit(network: NetworkId, address: string) {
  const muxed = address.startsWith('M');
  const name = deposits[network].get(muxed ? unmuxAddress(address).address : address);
  return name ? { name, memoRequired: !muxed } : null;
}
