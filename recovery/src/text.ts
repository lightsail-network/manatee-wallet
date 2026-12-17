/**
 * Interface text, English and Chinese. The project's rule: a title, at most
 * one short sentence, the controls; warnings only where money or access is at
 * risk, one sentence each. Terms, as the wallet says them: recovery code
 * (恢复码), passkey (通行密钥), wallet address (钱包地址), Relay account
 * (中转账户).
 */
const en = {
  /** This language's name, in itself, and its tag for `<html lang>`. */
  languageName: 'English',
  locale: 'en',
  language: 'Language',
  pageTitle: 'Manatee Wallet · Recovery',
  brand: 'Manatee Wallet',
  tool: 'Recovery',
  testnet: 'Testnet',
  otherNetwork: 'Other',

  // The intro.
  introTitle: 'Recovery tool',
  introLead: 'Lost every passkey? Your 24-word recovery code still opens your wallet.',
  canMove: ['Move your assets', ' to another Stellar wallet.'],
  canAdd: ['Add a passkey', ' on a new device and keep using the wallet.'],
  checkTitle: 'Check the address bar',
  host: 'recovery.manateewallet.com',
  checkLine: 'If it shows anything else, close this page. Manatee Wallet will never ask for your words.',
  fileTitle: 'You opened a downloaded copy',
  fileLine: 'Use it only if you downloaded it from recovery.manateewallet.com. Manatee Wallet will never ask for your words.',
  haveCard: 'I have my recovery code',
  keepTitle: 'Your words stay here',
  keepLine: 'Not saved, and not sent anywhere.',
  downloadTitle: 'Download this page',
  downloadLine: 'Even if this site is gone one day, this file still gets your assets back.',

  // The words.
  wordsTitle: 'Recover your wallet',
  wordsLead: 'Enter the 24 words of your recovery code.',
  network: 'Network',
  mainnet: 'Mainnet',
  word: (n: number) => `Word ${n}`,
  unknownWords: (positions: readonly number[]) =>
    positions.length === 1
      ? `Word ${positions[0]} is not in the word list. Check its spelling.`
      : `Words ${list(positions.map(String))} are not in the word list. Check their spelling.`,
  wordsCount: 'Enter all 24 words.',
  wordsChecksum: 'These words are not a recovery code. Check the spelling and order.',
  rpcServer: 'RPC server',
  rpcUrl: 'RPC URL',
  networkFile: ['For another network, ', 'load a network file', '.'],
  networkFileLoaded: 'Using the network file.',
  badRpcUrl: 'Use an https:// address, or http://localhost.',
  badFile: 'This is not a network file.',
  rpcOtherNetwork: 'This RPC server is on another network.',
  notAvailable: 'Not available on this network yet.',
  looking: 'Looking for your wallet',
  addressTitle: 'Wallet address',
  addressLead: 'Could not find your wallet automatically. Enter your wallet address.',
  walletAddress: 'Wallet address',
  badWalletAddress: 'Enter a wallet address starting with C.',
  noAccount: 'There is no wallet at this address.',
  revoked: 'This recovery code no longer works for this wallet.',
  unsupported: 'This wallet needs a newer recovery tool.',

  // The wallet.
  leave: 'Leave',
  balance: 'Balance',
  copyAddress: 'Copy address',
  copied: 'Copied',
  moveAssets: 'Move assets',
  addPasskey: 'Add a passkey',
  otherAssets: 'Other assets',
  more: (n: number) => `${n} more`,
  showLess: 'Show less',
  unknownCode: 'This wallet runs code this tool does not recognize.',
  updateRelay: 'Update the Relay account',
  updateRelayAdd: 'Until then, the new passkey cannot pay fees.',
  updateRelayRemove: 'Until then, a removed passkey can still use the Relay account.',
  update: 'Update',
  /** Everything in the Relay account in one line (`250.00 USDC`, …): up to three named; past three, the first two and how many more. */
  inRelay: (items: readonly string[]) =>
    `${list(items.length <= 3 ? items : [...items.slice(0, 2), `${items.length - 2} more`])} ${items.length === 1 ? 'is' : 'are'} in the Relay account`,
  moveIntoWallet: 'Move into the wallet',
  passkeysAndSettings: 'Passkeys and settings',

  // Settings.
  wallet: 'Wallet',
  settings: 'Settings',
  passkeys: 'Passkeys',
  remove: 'Remove',
  standard: 'Standard',
  postQuantum: 'Post-quantum',
  relayAccount: 'Relay account',
  general: 'General',
  relayLead: 'It pays the wallet’s fees.',
  feeBalance: 'Fee balance',
  inIt: 'Other assets',
  address: 'Address',
  relayUnreachable: 'This recovery code cannot use the Relay account.',
  save: 'Save',
  removeTitle: (name: string) => `Remove ${name}?`,
  removeLead: 'It stops working for this wallet at once.',
  keepIt: 'Keep it',
  step: (n: number) => `${n} of 2`,
  addTitle: 'Show this to your new device',
  addLead: 'On the new device, choose Add this device to a wallet and scan or paste this code.',
  copyPairing: 'Copy pairing code',
  qrLabel: 'QR code',
  next: 'Next',
  requestTitle: 'Paste the new device’s request',
  requestWarn: 'If someone sent you this request, do not add it: it would let them open your wallet.',
  request: 'Request',
  checkRequest: 'Check request',
  noSite: 'This network has no wallet site set.',
  badRequest: 'This request is not valid.',
  noMlDsa: 'This network does not support this kind of passkey.',
  usedPairing: 'This pairing code was used or is too old. Start again.',
  updateLead: 'Lets only your current passkeys and recovery code use the Relay account.',
  review: 'Review',

  // Moving assets.
  to: 'To',
  toPlaceholder: 'Address starting with G, M, C or W',
  asset: 'Asset',
  otherToken: 'Other token',
  cannotReceive: (code: string) => `This account cannot receive ${code}.`,
  tokenContract: 'Token contract',
  notToken: 'This is not a token contract.',
  unverified: 'Unverified',
  amount: 'Amount',
  max: 'Max',
  available: 'Available',
  continue: 'Continue',
  badDestination: 'Enter a G, M, C or W address.',
  toSelf: 'This is the wallet itself.',
  badAmount: 'Enter an amount.',
  tooMuch: 'More than the balance.',
  newAccountMinimum: 'A new account needs at least 1 XLM.',
  contractWarning: 'Make sure this contract can handle this token, or it may be lost.',
  contractMissing: 'There is no contract at this address. Anything sent there is lost.',

  // Confirming.
  youAreMoving: 'You are moving',
  youAreRemoving: 'You are removing',
  youAreAdding: 'You are adding',
  youAreUpdating: 'You are updating',
  from: 'From',
  intoWallet: 'The Relay account, into the wallet',
  feeFrom: 'Fee from',
  networkFee: 'Network fee',
  about: (amount: string) => `about ${amount} XLM`,
  aboutEach: (amount: string) => `about ${amount} XLM each`,
  confirm: 'Confirm',
  cancel: 'Cancel',
  back: 'Back',

  // Paying the fees.
  topUpTitle: 'Top up the Relay account',
  topUpLead: 'It pays the fees. Send XLM to this address.',
  waitingXlm: 'Waiting for XLM',
  sendAbout: 'Send about',
  sendAboutAmount: '2 XLM',

  // Running.
  working: 'Working',
  steps: {
    move: (amount: string, code: string) => `Move ${amount} ${code}`,
    into: (amount: string, code: string) => `Move ${amount} ${code} into the wallet`,
    remove: (name: string) => `Remove ${name}`,
    add: (name: string) => `Add ${name}`,
    relay: 'Update the Relay account',
  },
  done: 'Done',
  transaction: (hash: string) => `Transaction ${hash}`,
  explorer: 'StellarExpert',
  toWallet: 'Back to the wallet',
  failedTitle: 'It did not go through',
  noAnswerTitle: 'No answer yet',
  retry: 'Try again',
  unreachable: 'Could not reach the network.',
  expired: 'It took too long. Try again.',
  noAnswer: 'It may still go through. Trying again cannot send twice.',
  nothingToMove: 'Nothing is left to move after the fee.',
  untrustedRpc: 'This RPC server asked to sign something else. Nothing was signed. Use another RPC server.',
  oldRpc: 'This RPC server is too old. Use another RPC server.',
  codeArchived: 'Code that every wallet shares is archived on the network. Try again later.',
  feeHighTitle: 'Higher fee',
  feeHighLead: (amount: string) => `This costs ${amount} XLM in fees, more than usual.`,
  payFee: (amount: string) => `Pay ${amount} XLM`,

  // Leaving.
  clearedTitle: 'Cleared',
  clearedLead: 'The words are gone from this page. Close it, or start again.',
  startAgain: 'Start again',
} as const;

/** `a`, `a and b`, `a, b and c`. */
export function list(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** `a`, `a 和 b`, `a、b 和 c`. */
function listZh(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join('、')} 和 ${items[items.length - 1]}`;
}

/** The English table's shape with its strings widened: every language has every key, and no other. */
type Widen<V> = V extends string
  ? string
  : V extends (...args: infer A) => infer R
    ? (...args: A) => Widen<R>
    : V extends readonly unknown[]
      ? { readonly [K in keyof V]: Widen<V[K]> }
      : { readonly [K in keyof V]: Widen<V[K]> };
export type Text = Widen<typeof en>;

const zh: Text = {
  languageName: '中文',
  locale: 'zh-CN',
  language: '语言',
  pageTitle: 'Manatee Wallet · 恢复',
  brand: 'Manatee Wallet',
  tool: '恢复',
  testnet: '测试网',
  otherNetwork: '其他',

  // The intro.
  introTitle: '恢复工具',
  introLead: '丢了所有通行密钥？你的 24 个单词恢复码照样能打开你的钱包。',
  canMove: ['把资产转走', '，转到另一个 Stellar 钱包。'],
  canAdd: ['添加通行密钥', '，在新设备上继续使用钱包。'],
  checkTitle: '核对地址栏',
  host: 'recovery.manateewallet.com',
  checkLine: '如果显示的不是这个，请关闭页面。Manatee Wallet 绝不会向你索要这些单词。',
  fileTitle: '你打开的是下载的副本',
  fileLine: '只使用从 recovery.manateewallet.com 下载的副本。Manatee Wallet 绝不会向你索要这些单词。',
  haveCard: '我有恢复码',
  keepTitle: '单词只留在这里',
  keepLine: '不保存，也不发送到任何地方。',
  downloadTitle: '下载这个页面',
  downloadLine: '即使有一天这个网站不在了，这个文件照样能取回你的资产。',

  // The words.
  wordsTitle: '恢复钱包',
  wordsLead: '输入恢复码的 24 个单词。',
  network: '网络',
  mainnet: '主网',
  word: (n: number) => `第 ${n} 个单词`,
  unknownWords: (positions: readonly number[]) => `第 ${positions.join('、')} 个单词不在词表里，请检查拼写。`,
  wordsCount: '请输入全部 24 个单词。',
  wordsChecksum: '这些单词不是恢复码。请检查拼写和顺序。',
  rpcServer: 'RPC 服务器',
  rpcUrl: 'RPC 地址',
  networkFile: ['其他网络请', '载入网络文件', '。'],
  networkFileLoaded: '正在使用网络文件。',
  badRpcUrl: '请用 https:// 地址，或 http://localhost。',
  badFile: '这不是网络文件。',
  rpcOtherNetwork: '这个 RPC 服务器属于另一个网络。',
  notAvailable: '这个网络暂时还不能用。',
  looking: '正在查找钱包',
  addressTitle: '钱包地址',
  addressLead: '没能自动找到你的钱包。请输入钱包地址。',
  walletAddress: '钱包地址',
  badWalletAddress: '请输入以 C 开头的钱包地址。',
  noAccount: '这个地址上没有钱包。',
  revoked: '这份恢复码对这个钱包已经失效。',
  unsupported: '这个钱包需要新版的恢复工具。',

  // The wallet.
  leave: '离开',
  balance: '余额',
  copyAddress: '复制地址',
  copied: '已复制',
  moveAssets: '转出资产',
  addPasskey: '添加通行密钥',
  otherAssets: '其他资产',
  more: (n: number) => `还有 ${n} 种`,
  showLess: '收起',
  unknownCode: '这个钱包运行的代码不在这个工具的已知列表里。',
  updateRelay: '更新中转账户',
  updateRelayAdd: '更新之前，新的通行密钥付不了手续费。',
  updateRelayRemove: '更新之前，已移除的通行密钥仍能动用中转账户。',
  update: '更新',
  inRelay: (items: readonly string[]) =>
    `中转账户里有 ${items.length <= 3 ? listZh(items) : `${items.slice(0, 2).join('、')} 和另外 ${items.length - 2} 种`}`,
  moveIntoWallet: '转入钱包',
  passkeysAndSettings: '通行密钥和设置',

  // Settings.
  wallet: '钱包',
  settings: '设置',
  passkeys: '通行密钥',
  remove: '移除',
  standard: '标准',
  postQuantum: '后量子',
  relayAccount: '中转账户',
  general: '通用',
  relayLead: '用来支付钱包的手续费。',
  feeBalance: '手续费余额',
  inIt: '其他资产',
  address: '地址',
  relayUnreachable: '这份恢复码动用不了中转账户。',
  save: '保存',
  removeTitle: (name: string) => `移除 ${name}？`,
  removeLead: '移除后，它立即不能再打开这个钱包。',
  keepIt: '保留',
  step: (n: number) => `第 ${n} 步，共 2 步`,
  addTitle: '在新设备上扫描这个码',
  addLead: '在新设备上选择"把这台设备加入钱包"，然后扫描或粘贴这个码。',
  copyPairing: '复制配对码',
  qrLabel: '二维码',
  next: '下一步',
  requestTitle: '粘贴新设备上的请求',
  requestWarn: '如果这个请求是别人发给你的，不要添加：添加后对方就能打开你的钱包。',
  request: '请求',
  checkRequest: '检查请求',
  noSite: '这个网络没有设置钱包网站。',
  badRequest: '这个请求无效。',
  noMlDsa: '这个网络还不支持这种通行密钥。',
  usedPairing: '这个配对码已经用过或过期了，请重新开始。',
  updateLead: '只让你现在的通行密钥和恢复码能动用中转账户。',
  review: '下一步',

  // Moving assets.
  to: '收款地址',
  toPlaceholder: 'G、M、C 或 W 开头的地址',
  asset: '资产',
  otherToken: '其他代币',
  cannotReceive: (code: string) => `这个账户无法接收 ${code}。`,
  tokenContract: '代币合约',
  notToken: '这不是代币合约。',
  unverified: '未核实',
  amount: '金额',
  max: '全部',
  available: '可用',
  continue: '继续',
  badDestination: '请输入 G、M、C 或 W 开头的地址。',
  toSelf: '这是这个钱包自己的地址。',
  badAmount: '请输入金额。',
  tooMuch: '超过了余额。',
  newAccountMinimum: '新账户至少要收到 1 XLM。',
  contractWarning: '请确认这个合约能处理这种代币，否则可能取不回来。',
  contractMissing: '这个地址上没有合约，转过去的资产会丢失。',

  // Confirming.
  youAreMoving: '你要转出',
  youAreRemoving: '你要移除',
  youAreAdding: '你要添加',
  youAreUpdating: '你要更新',
  from: '来源',
  intoWallet: '从中转账户转入钱包',
  feeFrom: '手续费来自',
  networkFee: '网络手续费',
  about: (amount: string) => `约 ${amount} XLM`,
  aboutEach: (amount: string) => `每笔约 ${amount} XLM`,
  confirm: '确认',
  cancel: '取消',
  back: '返回',

  // Paying the fees.
  topUpTitle: '给中转账户补充 XLM',
  topUpLead: '它用来付手续费。请向这个地址转入 XLM。',
  waitingXlm: '等待 XLM 到账',
  sendAbout: '转入约',
  sendAboutAmount: '2 XLM',

  // Running.
  working: '正在处理',
  steps: {
    move: (amount: string, code: string) => `转出 ${amount} ${code}`,
    into: (amount: string, code: string) => `将 ${amount} ${code} 转入钱包`,
    remove: (name: string) => `移除 ${name}`,
    add: (name: string) => `添加 ${name}`,
    relay: '更新中转账户',
  },
  done: '完成',
  transaction: (hash: string) => `交易 ${hash}`,
  explorer: 'StellarExpert',
  toWallet: '回到钱包',
  failedTitle: '没有成功',
  noAnswerTitle: '暂时没有回应',
  retry: '重试',
  unreachable: '连不上网络。',
  expired: '等待太久，请重试。',
  noAnswer: '它可能仍会成功。重试不会重复发送。',
  nothingToMove: '扣除手续费后没有可转的了。',
  untrustedRpc: '这个 RPC 服务器要求签署别的内容，什么都没有签。请换一个 RPC 服务器。',
  oldRpc: '这个 RPC 服务器版本太旧，请换一个。',
  codeArchived: '所有钱包共用的代码在网络上已归档，请稍后再试。',
  feeHighTitle: '手续费较高',
  feeHighLead: (amount: string) => `这笔要付 ${amount} XLM 手续费，比平常高。`,
  payFee: (amount: string) => `支付 ${amount} XLM`,

  // Leaving.
  clearedTitle: '已清除',
  clearedLead: '单词已从这个页面清除。可以关闭页面，或重新开始。',
  startAgain: '重新开始',
};

/**
 * Every language, in the order the language list shows them. Another
 * language is one more table of the same shape and one more entry here.
 */
export const TEXT = { en, zh } satisfies Record<string, Text>;
export type Lang = keyof typeof TEXT;
export const LANGS = Object.keys(TEXT) as Lang[];

/** The language whose tag starts as the browser's first language does (`zh-TW` is Chinese), else English. */
export function defaultLang(languages: readonly string[]): Lang {
  const primary = (tag: string) => tag.toLowerCase().split('-')[0];
  const first = primary(languages[0] ?? '');
  return LANGS.find((l) => primary(TEXT[l].locale) === first) ?? 'en';
}

/** The language in use, and its text. Never stored: the page opens in the browser's language each time. */
export let lang: Lang = 'en';
export let T: Text = en;

export function setLang(next: Lang): void {
  lang = next;
  T = TEXT[next];
}
