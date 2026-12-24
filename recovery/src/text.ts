/**
 * Interface text, one table per language. The project's rule: a title, at
 * most one short sentence, the controls; warnings only where money or access
 * is at risk, one sentence each. Terms, as the wallet says them: recovery code
 * (恢复码), passkey (通行密钥), wallet address (钱包地址), Relay account
 * (中转账户); each other language names its own above its table.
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
  checkLine: 'If it shows anything else, close this page. Manatee Wallet will never contact you to ask for your words.',
  fileTitle: 'You opened a downloaded copy',
  fileLine: 'Use it only if you downloaded it from recovery.manateewallet.com. Manatee Wallet will never contact you to ask for your words.',
  haveCard: 'I have my recovery code',
  keepTitle: 'Your words stay here',
  keepLine: 'Not saved, and not sent anywhere.',
  downloadTitle: 'Download this page',
  downloadLine: 'Even if this site is gone one day, this file still gets your assets back.',
  /** The link to the Terms of Use on manateewallet.com, which are in English only. */
  termsOfUse: 'Terms of Use',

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
  addLead: 'On the new device, choose “I have a wallet on another device” and scan or paste this code.',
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
function listZhHans(items: readonly string[]): string {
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

const zhHans: Text = {
  languageName: '简体中文',
  locale: 'zh-Hans',
  language: '语言',
  pageTitle: 'Manatee Wallet · 恢复',
  brand: 'Manatee Wallet',
  tool: '恢复',
  testnet: '测试网',
  otherNetwork: '其他',

  // The intro.
  introTitle: '恢复工具',
  introLead: '即使丢失所有通行密钥，也能用恢复码打开钱包。',
  canMove: ['转出资产', '到另一个 Stellar 钱包。'],
  canAdd: ['添加通行密钥', '到新设备，继续使用钱包。'],
  checkTitle: '核对地址栏',
  host: 'recovery.manateewallet.com',
  checkLine: '如果显示的不是这个，请关闭页面。Manatee Wallet 不会通过邮件、消息或电话向你索要恢复码。',
  fileTitle: '你打开的是下载的副本',
  fileLine: '只使用从 recovery.manateewallet.com 下载的副本。Manatee Wallet 不会通过邮件、消息或电话向你索要恢复码。',
  haveCard: '输入恢复码',
  keepTitle: '仅在本页处理',
  keepLine: '不会保存或发送你的恢复码。',
  downloadTitle: '下载这个页面',
  downloadLine: '即使网站停运，你仍可用此文件取回资产。',
  termsOfUse: '用户协议',

  // The words.
  wordsTitle: '恢复钱包',
  wordsLead: '输入恢复码的 24 个单词。',
  network: '网络',
  mainnet: '主网',
  word: (n: number) => `第 ${n} 个单词`,
  unknownWords: (positions: readonly number[]) => `第 ${positions.join('、')} 个单词不在词表里，请检查拼写。`,
  wordsCount: '请输入全部 24 个单词。',
  wordsChecksum: '恢复码无效，请检查单词的拼写和顺序。',
  rpcServer: 'RPC 服务器',
  rpcUrl: 'RPC 地址',
  networkFile: ['其他网络请', '加载网络文件', '。'],
  networkFileLoaded: '正在使用网络文件。',
  badRpcUrl: '请用 https:// 地址，或 http://localhost。',
  badFile: '这不是网络文件。',
  rpcOtherNetwork: '这个 RPC 服务器属于另一个网络。',
  notAvailable: '暂不支持此网络。',
  looking: '正在查找钱包',
  addressTitle: '钱包地址',
  addressLead: '未能自动找到你的钱包，请输入钱包地址。',
  walletAddress: '钱包地址',
  badWalletAddress: '请输入以 C 开头的钱包地址。',
  noAccount: '这个地址上没有钱包。',
  revoked: '这份恢复码对这个钱包已经失效。',
  unsupported: '此钱包需要更新版本的恢复工具。',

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
  unknownCode: '恢复工具无法识别该钱包运行的代码。',
  updateRelay: '更新中转账户',
  updateRelayAdd: '更新前，新通行密钥无法支付手续费。',
  updateRelayRemove: '更新前，已移除的通行密钥仍可使用中转账户。',
  update: '更新',
  inRelay: (items: readonly string[]) =>
    `中转账户里有 ${items.length <= 3 ? listZhHans(items) : `${items.slice(0, 2).join('、')} 和另外 ${items.length - 2} 种`}`,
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
  relayUnreachable: '此恢复码无法使用中转账户。',
  save: '保存',
  removeTitle: (name: string) => `移除 ${name}？`,
  removeLead: '移除后将立即在本钱包失效。',
  keepIt: '保留',
  step: (n: number) => `第 ${n} 步，共 2 步`,
  addTitle: '用新设备扫描配对码',
  addLead: '在新设备上选择“我在另一台设备上有钱包”，再扫描或粘贴配对码。',
  copyPairing: '复制配对码',
  qrLabel: '二维码',
  next: '下一步',
  requestTitle: '粘贴新设备上的请求',
  requestWarn: '切勿接受他人发来的请求，否则对方就能打开你的钱包。',
  request: '请求',
  checkRequest: '检查请求',
  noSite: '这个网络没有设置钱包网站。',
  badRequest: '这个请求无效。',
  noMlDsa: '这个网络还不支持这种通行密钥。',
  usedPairing: '这个配对码已经用过或过期了，请重新开始。',
  updateLead: '仅允许当前通行密钥和恢复码使用中转账户。',
  review: '下一步',

  // Moving assets.
  to: '收款地址',
  toPlaceholder: 'G、M、C 或 W 开头的地址',
  asset: '资产',
  otherToken: '其他代币',
  cannotReceive: (code: string) => `这个账户无法接收 ${code}。`,
  tokenContract: '代币合约',
  notToken: '这不是代币合约。',
  unverified: '未验证',
  amount: '金额',
  max: '全部',
  available: '可用',
  continue: '继续',
  badDestination: '请输入 G、M、C 或 W 开头的地址。',
  toSelf: '这是你自己的钱包地址。',
  badAmount: '请输入金额。',
  tooMuch: '超过了余额。',
  newAccountMinimum: '新账户至少要收到 1 XLM。',
  contractWarning: '请确认合约支持这种代币，否则代币可能丢失。',
  contractMissing: '这个地址上没有合约，转过去的资产会丢失。',

  // Confirming.
  youAreMoving: '确认转账',
  youAreRemoving: '确认移除',
  youAreAdding: '确认添加',
  youAreUpdating: '确认更新',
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
  toWallet: '返回钱包',
  failedTitle: '未能完成',
  noAnswerTitle: '暂未收到响应',
  retry: '重试',
  unreachable: '无法连接网络。',
  expired: '等待太久，请重试。',
  noAnswer: '交易仍可能成功，重试不会重复执行。',
  nothingToMove: '扣除手续费后没有可转的了。',
  untrustedRpc: 'RPC 服务器要求签名的内容与操作不符，未签名，请更换服务器。',
  oldRpc: '这个 RPC 服务器版本太旧，请换一个。',
  codeArchived: '所有钱包共用的代码在网络上已归档，请稍后再试。',
  feeHighTitle: '手续费较高',
  feeHighLead: (amount: string) => `这笔要付 ${amount} XLM 手续费，比平常高。`,
  payFee: (amount: string) => `支付 ${amount} XLM`,

  // Leaving.
  clearedTitle: '已清除',
  clearedLead: '本页输入的单词已清除，可关闭页面或重新开始。',
  startAgain: '重新开始',
};

// Spanish. Terms: código de recuperación, llave de acceso, dirección de la billetera, cuenta intermediaria.

/** `a`, `a y b`, `a, b y c`. */
function listEs(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} y ${items[items.length - 1]}`;
}

const es: Text = {
  languageName: 'Español',
  locale: 'es',
  language: 'Idioma',
  pageTitle: 'Manatee Wallet · Recuperación',
  brand: 'Manatee Wallet',
  tool: 'Recuperación',
  testnet: 'Testnet',
  otherNetwork: 'Otra',

  // The intro.
  introTitle: 'Herramienta de recuperación',
  introLead: '¿Perdiste todas tus llaves de acceso? Tu código de recuperación de 24 palabras aún abre tu billetera.',
  canMove: ['Mueve tus activos', ' a otra billetera de Stellar.'],
  canAdd: ['Agrega una llave de acceso', ' en un dispositivo nuevo y sigue usando la billetera.'],
  checkTitle: 'Revisa la barra de direcciones',
  host: 'recovery.manateewallet.com',
  checkLine: 'Si muestra otra cosa, cierra esta página. Manatee Wallet nunca se pondrá en contacto contigo para pedirte tus palabras.',
  fileTitle: 'Abriste una copia descargada',
  fileLine: 'Úsala solo si la descargaste de recovery.manateewallet.com. Manatee Wallet nunca se pondrá en contacto contigo para pedirte tus palabras.',
  haveCard: 'Ingresar código de recuperación',
  keepTitle: 'Tus palabras se quedan aquí',
  keepLine: 'No se guardan ni se envían a ningún lado.',
  downloadTitle: 'Descarga esta página',
  downloadLine: 'Aunque este sitio desaparezca algún día, con este archivo podrás recuperar tus activos.',
  termsOfUse: 'Términos de uso',

  // The words.
  wordsTitle: 'Recupera tu billetera',
  wordsLead: 'Ingresa las 24 palabras de tu código de recuperación.',
  network: 'Red',
  mainnet: 'Mainnet',
  word: (n: number) => `Palabra ${n}`,
  unknownWords: (positions: readonly number[]) =>
    positions.length === 1
      ? `La palabra ${positions[0]} no está en la lista de palabras. Revisa la ortografía.`
      : `Las palabras ${listEs(positions.map(String))} no están en la lista de palabras. Revisa la ortografía.`,
  wordsCount: 'Ingresa las 24 palabras.',
  wordsChecksum: 'Estas palabras no forman un código de recuperación. Revisa la ortografía y el orden.',
  rpcServer: 'Servidor RPC',
  rpcUrl: 'URL de RPC',
  networkFile: ['Para otra red, ', 'carga un archivo de red', '.'],
  networkFileLoaded: 'Usando el archivo de red.',
  badRpcUrl: 'Usa una dirección https:// o http://localhost.',
  badFile: 'Este no es un archivo de red.',
  rpcOtherNetwork: 'Este servidor RPC es de otra red.',
  notAvailable: 'Todavía no está disponible en esta red.',
  looking: 'Buscando tu billetera',
  addressTitle: 'Dirección de la billetera',
  addressLead: 'No se pudo encontrar tu billetera automáticamente. Ingresa la dirección de tu billetera.',
  walletAddress: 'Dirección de la billetera',
  badWalletAddress: 'Ingresa una dirección de billetera que empiece con C.',
  noAccount: 'No hay ninguna billetera en esta dirección.',
  revoked: 'Este código de recuperación ya no funciona para esta billetera.',
  unsupported: 'Esta billetera necesita una versión más reciente de la herramienta de recuperación.',

  // The wallet.
  leave: 'Salir',
  balance: 'Saldo',
  copyAddress: 'Copiar dirección',
  copied: 'Copiado',
  moveAssets: 'Mover activos',
  addPasskey: 'Agregar una llave de acceso',
  otherAssets: 'Otros activos',
  more: (n: number) => `${n} más`,
  showLess: 'Mostrar menos',
  unknownCode: 'Esta billetera ejecuta código que esta herramienta no reconoce.',
  updateRelay: 'Actualizar la cuenta intermediaria',
  updateRelayAdd: 'Hasta entonces, la nueva llave de acceso no puede pagar comisiones.',
  updateRelayRemove: 'Hasta entonces, una llave de acceso que quitaste todavía puede usar la cuenta intermediaria.',
  update: 'Actualizar',
  /** Everything in the Relay account in one line (`250.00 USDC`, …): up to three named; past three, the first two and how many more. */
  inRelay: (items: readonly string[]) =>
    `La cuenta intermediaria tiene ${listEs(items.length <= 3 ? items : [...items.slice(0, 2), `${items.length - 2} más`])}`,
  moveIntoWallet: 'Mover a la billetera',
  passkeysAndSettings: 'Llaves de acceso y configuración',

  // Settings.
  wallet: 'Billetera',
  settings: 'Configuración',
  passkeys: 'Llaves de acceso',
  remove: 'Quitar',
  standard: 'Estándar',
  postQuantum: 'Poscuántica',
  relayAccount: 'Cuenta intermediaria',
  general: 'General',
  relayLead: 'Paga las comisiones de la billetera.',
  feeBalance: 'Saldo para comisiones',
  inIt: 'Otros activos',
  address: 'Dirección',
  relayUnreachable: 'Este código de recuperación no puede usar la cuenta intermediaria.',
  save: 'Guardar',
  removeTitle: (name: string) => `¿Quitar ${name}?`,
  removeLead: 'Deja de funcionar para esta billetera de inmediato.',
  keepIt: 'Conservarla',
  step: (n: number) => `Paso ${n} de 2`,
  addTitle: 'Muestra esto a tu nuevo dispositivo',
  addLead: 'En el nuevo dispositivo, elige “Tengo una billetera en otro dispositivo” y escanea o pega este código.',
  copyPairing: 'Copiar código de vinculación',
  qrLabel: 'Código QR',
  next: 'Siguiente',
  requestTitle: 'Pega la solicitud del nuevo dispositivo',
  requestWarn: 'Si alguien te envió esta solicitud, no la agregues: le permitiría abrir tu billetera.',
  request: 'Solicitud',
  checkRequest: 'Verificar solicitud',
  noSite: 'Esta red no tiene un sitio de billetera configurado.',
  badRequest: 'Esta solicitud no es válida.',
  noMlDsa: 'Esta red no admite este tipo de llave de acceso.',
  usedPairing: 'Este código de vinculación ya se usó o venció. Empieza de nuevo.',
  updateLead: 'Solo tus llaves de acceso actuales y tu código de recuperación podrán usar la cuenta intermediaria.',
  review: 'Revisar',

  // Moving assets.
  to: 'Para',
  toPlaceholder: 'Dirección que empieza con G, M, C o W',
  asset: 'Activo',
  otherToken: 'Otro token',
  cannotReceive: (code: string) => `Esta cuenta no puede recibir ${code}.`,
  tokenContract: 'Contrato del token',
  notToken: 'Este no es un contrato de token.',
  unverified: 'Sin verificar',
  amount: 'Monto',
  max: 'Máx.',
  available: 'Disponible',
  continue: 'Continuar',
  badDestination: 'Ingresa una dirección G, M, C o W.',
  toSelf: 'Esta es la misma billetera.',
  badAmount: 'Ingresa un monto.',
  tooMuch: 'Supera el saldo.',
  newAccountMinimum: 'Una cuenta nueva necesita al menos 1 XLM.',
  contractWarning: 'Asegúrate de que este contrato pueda manejar este token; si no, podría perderse.',
  contractMissing: 'No hay ningún contrato en esta dirección. Todo lo que envíes allí se perderá.',

  // Confirming.
  youAreMoving: 'Vas a mover',
  youAreRemoving: 'Vas a quitar',
  youAreAdding: 'Vas a agregar',
  youAreUpdating: 'Vas a actualizar',
  from: 'De',
  intoWallet: 'De la cuenta intermediaria a la billetera',
  feeFrom: 'Comisión a cargo de',
  networkFee: 'Comisión de red',
  about: (amount: string) => `aprox. ${amount} XLM`,
  aboutEach: (amount: string) => `aprox. ${amount} XLM por transacción`,
  confirm: 'Confirmar',
  cancel: 'Cancelar',
  back: 'Atrás',

  // Paying the fees.
  topUpTitle: 'Recarga la cuenta intermediaria',
  topUpLead: 'Paga las comisiones. Envía XLM a esta dirección.',
  waitingXlm: 'Esperando XLM',
  sendAbout: 'Envía unos',

  // Running.
  working: 'Procesando',
  steps: {
    move: (amount: string, code: string) => `Mover ${amount} ${code}`,
    into: (amount: string, code: string) => `Mover ${amount} ${code} a la billetera`,
    remove: (name: string) => `Quitar ${name}`,
    add: (name: string) => `Agregar ${name}`,
    relay: 'Actualizar la cuenta intermediaria',
  },
  done: 'Listo',
  transaction: (hash: string) => `Transacción ${hash}`,
  explorer: 'StellarExpert',
  toWallet: 'Volver a la billetera',
  failedTitle: 'No se completó',
  noAnswerTitle: 'Aún sin respuesta',
  retry: 'Reintentar',
  unreachable: 'No se pudo conectar con la red.',
  expired: 'Tardó demasiado. Vuelve a intentarlo.',
  noAnswer: 'Todavía podría completarse. Reintentar no lo enviará dos veces.',
  nothingToMove: 'Después de la comisión no queda nada para mover.',
  untrustedRpc: 'Este servidor RPC pidió firmar otra cosa. No se firmó nada. Usa otro servidor RPC.',
  oldRpc: 'Este servidor RPC es demasiado antiguo. Usa otro servidor RPC.',
  codeArchived: 'El código que comparten todas las billeteras está archivado en la red. Vuelve a intentarlo más tarde.',
  feeHighTitle: 'Comisión más alta',
  feeHighLead: (amount: string) => `Esto cuesta ${amount} XLM en comisiones, más de lo habitual.`,
  payFee: (amount: string) => `Pagar ${amount} XLM`,

  // Leaving.
  clearedTitle: 'Borrado',
  clearedLead: 'Las palabras ya no están en esta página. Ciérrala o empieza de nuevo.',
  startAgain: 'Empezar de nuevo',
};

// Brazilian Portuguese. Terms: código de recuperação, chave de acesso, endereço da carteira, conta intermediária.

/** `a`, `a e b`, `a, b e c`. */
function listPtBR(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} e ${items[items.length - 1]}`;
}

const ptBR: Text = {
  languageName: 'Português',
  locale: 'pt-BR',
  language: 'Idioma',
  pageTitle: 'Manatee Wallet · Recuperação',
  brand: 'Manatee Wallet',
  tool: 'Recuperar',
  testnet: 'Testnet',
  otherNetwork: 'Outra',

  // The intro.
  introTitle: 'Ferramenta de recuperação',
  introLead: 'Perdeu todas as chaves de acesso? Seu código de recuperação de 24 palavras ainda abre sua carteira.',
  canMove: ['Transfira seus ativos', ' para outra carteira Stellar.'],
  canAdd: ['Adicione uma chave de acesso', ' em um novo dispositivo e continue usando a carteira.'],
  checkTitle: 'Confira a barra de endereços',
  host: 'recovery.manateewallet.com',
  checkLine: 'Se aparecer qualquer outra coisa, feche esta página. O Manatee Wallet nunca vai entrar em contato para pedir suas palavras.',
  fileTitle: 'Você abriu uma cópia baixada',
  fileLine: 'Use-a só se você a baixou de recovery.manateewallet.com. O Manatee Wallet nunca vai entrar em contato para pedir suas palavras.',
  haveCard: 'Inserir código de recuperação',
  keepTitle: 'Suas palavras ficam aqui',
  keepLine: 'Não são salvas nem enviadas para lugar nenhum.',
  downloadTitle: 'Baixar esta página',
  downloadLine: 'Mesmo que este site saia do ar um dia, este arquivo ainda recupera seus ativos.',
  termsOfUse: 'Termos de uso',

  // The words.
  wordsTitle: 'Recupere sua carteira',
  wordsLead: 'Digite as 24 palavras do seu código de recuperação.',
  network: 'Rede',
  mainnet: 'Mainnet',
  word: (n: number) => `Palavra ${n}`,
  unknownWords: (positions: readonly number[]) =>
    positions.length === 1
      ? `A palavra ${positions[0]} não está na lista de palavras. Confira a grafia.`
      : `As palavras ${listPtBR(positions.map(String))} não estão na lista de palavras. Confira a grafia.`,
  wordsCount: 'Digite todas as 24 palavras.',
  wordsChecksum: 'Estas palavras não formam um código de recuperação. Confira a grafia e a ordem.',
  rpcServer: 'Servidor RPC',
  rpcUrl: 'URL do RPC',
  networkFile: ['Para outra rede, ', 'carregue um arquivo de rede', '.'],
  networkFileLoaded: 'Usando o arquivo de rede.',
  badRpcUrl: 'Use um endereço https:// ou http://localhost.',
  badFile: 'Este não é um arquivo de rede.',
  rpcOtherNetwork: 'Este servidor RPC é de outra rede.',
  notAvailable: 'Ainda não disponível nesta rede.',
  looking: 'Procurando sua carteira',
  addressTitle: 'Endereço da carteira',
  addressLead: 'Não foi possível encontrar sua carteira automaticamente. Digite o endereço da sua carteira.',
  walletAddress: 'Endereço da carteira',
  badWalletAddress: 'Digite um endereço de carteira que comece com C.',
  noAccount: 'Não há carteira neste endereço.',
  revoked: 'Este código de recuperação não funciona mais para esta carteira.',
  unsupported: 'Esta carteira precisa de uma versão mais nova da ferramenta de recuperação.',

  // The wallet.
  leave: 'Sair',
  balance: 'Saldo',
  copyAddress: 'Copiar endereço',
  copied: 'Copiado',
  moveAssets: 'Transferir ativos',
  addPasskey: 'Adicionar chave de acesso',
  otherAssets: 'Outros ativos',
  more: (n: number) => `Mais ${n}`,
  showLess: 'Mostrar menos',
  unknownCode: 'Esta carteira executa um código que esta ferramenta não reconhece.',
  updateRelay: 'Atualizar a conta intermediária',
  updateRelayAdd: 'Até lá, a nova chave de acesso não pode pagar taxas.',
  updateRelayRemove: 'Até lá, uma chave de acesso removida ainda pode usar a conta intermediária.',
  update: 'Atualizar',
  inRelay: (items: readonly string[]) =>
    `A conta intermediária tem ${listPtBR(items.length <= 3 ? items : [...items.slice(0, 2), `mais ${items.length - 2}`])}`,
  moveIntoWallet: 'Transferir para a carteira',
  passkeysAndSettings: 'Chaves de acesso e configurações',

  // Settings.
  wallet: 'Carteira',
  settings: 'Configurações',
  passkeys: 'Chaves de acesso',
  remove: 'Remover',
  standard: 'Padrão',
  postQuantum: 'Pós-quântica',
  relayAccount: 'Conta intermediária',
  general: 'Geral',
  relayLead: 'Ela paga as taxas da carteira.',
  feeBalance: 'Saldo para taxas',
  inIt: 'Outros ativos',
  address: 'Endereço',
  relayUnreachable: 'Este código de recuperação não pode usar a conta intermediária.',
  save: 'Salvar',
  removeTitle: (name: string) => `Remover ${name}?`,
  removeLead: 'Ela deixa de funcionar nesta carteira imediatamente.',
  keepIt: 'Manter',
  step: (n: number) => `${n} de 2`,
  addTitle: 'Mostre este código ao novo dispositivo',
  addLead: 'No novo dispositivo, escolha “Tenho uma carteira em outro dispositivo” e escaneie ou cole este código.',
  copyPairing: 'Copiar código de pareamento',
  qrLabel: 'Código QR',
  next: 'Avançar',
  requestTitle: 'Cole a solicitação do novo dispositivo',
  requestWarn: 'Se alguém enviou esta solicitação para você, não a adicione: ela permitiria que essa pessoa abrisse sua carteira.',
  request: 'Solicitação',
  checkRequest: 'Verificar solicitação',
  noSite: 'Esta rede não tem um site de carteira definido.',
  badRequest: 'Esta solicitação não é válida.',
  noMlDsa: 'Esta rede não aceita este tipo de chave de acesso.',
  usedPairing: 'Este código de pareamento já foi usado ou é antigo demais. Comece de novo.',
  updateLead: 'Permite que só suas chaves de acesso atuais e seu código de recuperação usem a conta intermediária.',
  review: 'Revisar',

  // Moving assets.
  to: 'Para',
  toPlaceholder: 'Endereço que começa com G, M, C ou W',
  asset: 'Ativo',
  otherToken: 'Outro token',
  cannotReceive: (code: string) => `Esta conta não pode receber ${code}.`,
  tokenContract: 'Contrato do token',
  notToken: 'Este não é um contrato de token.',
  unverified: 'Não verificado',
  amount: 'Valor',
  max: 'Máx.',
  available: 'Disponível',
  continue: 'Continuar',
  badDestination: 'Digite um endereço G, M, C ou W.',
  toSelf: 'Esta é a própria carteira.',
  badAmount: 'Digite um valor.',
  tooMuch: 'Mais do que o saldo.',
  newAccountMinimum: 'Uma conta nova precisa de pelo menos 1 XLM.',
  contractWarning: 'Confira se este contrato aceita este token; caso contrário, o token pode ser perdido.',
  contractMissing: 'Não há contrato neste endereço. Tudo o que for enviado para lá será perdido.',

  // Confirming.
  youAreMoving: 'Você está transferindo',
  youAreRemoving: 'Você está removendo',
  youAreAdding: 'Você está adicionando',
  youAreUpdating: 'Você está atualizando',
  from: 'De',
  intoWallet: 'Da conta intermediária para a carteira',
  feeFrom: 'Taxa paga por',
  networkFee: 'Taxa de rede',
  about: (amount: string) => `cerca de ${amount} XLM`,
  aboutEach: (amount: string) => `cerca de ${amount} XLM cada`,
  confirm: 'Confirmar',
  cancel: 'Cancelar',
  back: 'Voltar',

  // Paying the fees.
  topUpTitle: 'Recarregar a conta intermediária',
  topUpLead: 'Ela paga as taxas. Envie XLM para este endereço.',
  waitingXlm: 'Aguardando XLM',
  sendAbout: 'Envie cerca de',

  // Running.
  working: 'Processando',
  steps: {
    move: (amount: string, code: string) => `Transferir ${amount} ${code}`,
    into: (amount: string, code: string) => `Transferir ${amount} ${code} para a carteira`,
    remove: (name: string) => `Remover ${name}`,
    add: (name: string) => `Adicionar ${name}`,
    relay: 'Atualizar a conta intermediária',
  },
  done: 'Concluído',
  transaction: (hash: string) => `Transação ${hash}`,
  explorer: 'StellarExpert',
  toWallet: 'Voltar à carteira',
  failedTitle: 'A transação não foi concluída',
  noAnswerTitle: 'Ainda sem resposta',
  retry: 'Tentar de novo',
  unreachable: 'Não foi possível conectar à rede.',
  expired: 'Demorou demais. Tente de novo.',
  noAnswer: 'A transação ainda pode ser concluída. Tentar de novo não envia duas vezes.',
  nothingToMove: 'Não sobra nada para transferir depois da taxa.',
  untrustedRpc: 'Este servidor RPC pediu para assinar outra coisa. Nada foi assinado. Use outro servidor RPC.',
  oldRpc: 'Este servidor RPC é antigo demais. Use outro servidor RPC.',
  codeArchived: 'O código compartilhado por todas as carteiras está arquivado na rede. Tente de novo mais tarde.',
  feeHighTitle: 'Taxa mais alta',
  feeHighLead: (amount: string) => `Isto custa ${amount} XLM em taxas, mais do que o normal.`,
  payFee: (amount: string) => `Pagar ${amount} XLM`,

  // Leaving.
  clearedTitle: 'Palavras apagadas',
  clearedLead: 'As palavras foram apagadas desta página. Feche-a ou comece de novo.',
  startAgain: 'Começar de novo',
};

// French. Terms: code de récupération, clé d’accès, adresse du portefeuille, compte relais.

/** `a`, `a et b`, `a, b et c`. */
function listFr(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join(', ')} et ${items[items.length - 1]}`;
}

const fr: Text = {
  languageName: 'Français',
  locale: 'fr',
  language: 'Langue',
  pageTitle: 'Manatee Wallet · Récupération',
  brand: 'Manatee Wallet',
  tool: 'Récupération',
  testnet: 'Testnet',
  otherNetwork: 'Autre',

  // The intro.
  introTitle: 'Outil de récupération',
  introLead: 'Vous avez perdu toutes vos clés d’accès ? Votre code de récupération de 24 mots ouvre toujours votre portefeuille.',
  canMove: ['Transférez vos actifs', ' vers un autre portefeuille Stellar.'],
  canAdd: ['Ajoutez une clé d’accès', ' sur un nouvel appareil et continuez à utiliser le portefeuille.'],
  checkTitle: 'Vérifiez la barre d’adresse',
  host: 'recovery.manateewallet.com',
  checkLine: 'Si elle affiche autre chose, fermez cette page. Manatee Wallet ne vous contactera jamais pour vous demander vos mots.',
  fileTitle: 'Vous avez ouvert une copie téléchargée',
  fileLine: 'Utilisez-la seulement si vous l’avez téléchargée depuis recovery.manateewallet.com. Manatee Wallet ne vous contactera jamais pour vous demander vos mots.',
  haveCard: 'Saisir mon code de récupération',
  keepTitle: 'Vos mots restent ici',
  keepLine: 'Ils ne sont ni enregistrés ni envoyés.',
  downloadTitle: 'Télécharger cette page',
  downloadLine: 'Même si ce site disparaît un jour, ce fichier vous permettra toujours de récupérer vos actifs.',
  termsOfUse: 'Conditions d’utilisation',

  // The words.
  wordsTitle: 'Récupérer votre portefeuille',
  wordsLead: 'Saisissez les 24 mots de votre code de récupération.',
  network: 'Réseau',
  mainnet: 'Mainnet',
  word: (n: number) => `Mot ${n}`,
  unknownWords: (positions: readonly number[]) =>
    positions.length === 1
      ? `Le mot ${positions[0]} n’est pas dans la liste de mots. Vérifiez son orthographe.`
      : `Les mots ${listFr(positions.map(String))} ne sont pas dans la liste de mots. Vérifiez leur orthographe.`,
  wordsCount: 'Saisissez les 24 mots.',
  wordsChecksum: 'Ces mots ne forment pas un code de récupération. Vérifiez l’orthographe et l’ordre.',
  rpcServer: 'Serveur RPC',
  rpcUrl: 'URL RPC',
  networkFile: ['Pour un autre réseau, ', 'chargez un fichier réseau', '.'],
  networkFileLoaded: 'Fichier réseau chargé.',
  badRpcUrl: 'Utilisez une adresse https:// ou http://localhost.',
  badFile: 'Ce n’est pas un fichier réseau.',
  rpcOtherNetwork: 'Ce serveur RPC est sur un autre réseau.',
  notAvailable: 'Pas encore disponible sur ce réseau.',
  looking: 'Recherche de votre portefeuille',
  addressTitle: 'Adresse du portefeuille',
  addressLead: 'Impossible de trouver votre portefeuille automatiquement. Saisissez l’adresse de votre portefeuille.',
  walletAddress: 'Adresse du portefeuille',
  badWalletAddress: 'Saisissez une adresse de portefeuille commençant par C.',
  noAccount: 'Il n’y a aucun portefeuille à cette adresse.',
  revoked: 'Ce code de récupération ne fonctionne plus pour ce portefeuille.',
  unsupported: 'Ce portefeuille nécessite une version plus récente de l’outil de récupération.',

  // The wallet.
  leave: 'Quitter',
  balance: 'Solde',
  copyAddress: 'Copier l’adresse',
  copied: 'Copié',
  moveAssets: 'Transférer les actifs',
  addPasskey: 'Ajouter une clé d’accès',
  otherAssets: 'Autres actifs',
  more: (n: number) => `${n} de plus`,
  showLess: 'Afficher moins',
  unknownCode: 'Ce portefeuille exécute du code que cet outil ne reconnaît pas.',
  updateRelay: 'Mettre à jour le compte relais',
  updateRelayAdd: 'D’ici là, la nouvelle clé d’accès ne peut pas payer de frais.',
  updateRelayRemove: 'D’ici là, une clé d’accès retirée peut encore utiliser le compte relais.',
  update: 'Mettre à jour',
  inRelay: (items: readonly string[]) =>
    `Le compte relais contient ${listFr(items.length <= 3 ? items : [...items.slice(0, 2), `${items.length - 2} autres`])}`,
  moveIntoWallet: 'Transférer vers le portefeuille',
  passkeysAndSettings: 'Clés d’accès et paramètres',

  // Settings.
  wallet: 'Portefeuille',
  settings: 'Paramètres',
  passkeys: 'Clés d’accès',
  remove: 'Retirer',
  standard: 'Standard',
  postQuantum: 'Post-quantique',
  relayAccount: 'Compte relais',
  general: 'Général',
  relayLead: 'Il paie les frais du portefeuille.',
  feeBalance: 'Solde des frais',
  inIt: 'Autres actifs',
  address: 'Adresse',
  relayUnreachable: 'Ce code de récupération ne peut pas utiliser le compte relais.',
  save: 'Enregistrer',
  removeTitle: (name: string) => `Retirer ${name} ?`,
  removeLead: 'Elle cesse immédiatement de fonctionner pour ce portefeuille.',
  keepIt: 'La garder',
  step: (n: number) => `Étape ${n} sur 2`,
  addTitle: 'Montrez ceci à votre nouvel appareil',
  addLead: 'Sur le nouvel appareil, choisissez « J’ai un portefeuille sur un autre appareil », puis scannez ou collez ce code.',
  copyPairing: 'Copier le code d’association',
  qrLabel: 'Code QR',
  next: 'Suivant',
  requestTitle: 'Collez la demande du nouvel appareil',
  requestWarn: 'Si quelqu’un vous a envoyé cette demande, ne l’ajoutez pas : elle lui permettrait d’ouvrir votre portefeuille.',
  request: 'Demande',
  checkRequest: 'Vérifier la demande',
  noSite: 'Aucun site de portefeuille n’est défini pour ce réseau.',
  badRequest: 'Cette demande n’est pas valide.',
  noMlDsa: 'Ce réseau ne prend pas en charge ce type de clé d’accès.',
  usedPairing: 'Ce code d’association a déjà servi ou est trop ancien. Recommencez.',
  updateLead: 'Seules vos clés d’accès actuelles et votre code de récupération pourront utiliser le compte relais.',
  review: 'Vérifier',

  // Moving assets.
  to: 'Destinataire',
  toPlaceholder: 'Adresse commençant par G, M, C ou W',
  asset: 'Actif',
  otherToken: 'Autre jeton',
  cannotReceive: (code: string) => `Ce compte ne peut pas recevoir ${code}.`,
  tokenContract: 'Contrat du jeton',
  notToken: 'Ce n’est pas un contrat de jeton.',
  unverified: 'Non vérifié',
  amount: 'Montant',
  max: 'Max',
  available: 'Disponible',
  continue: 'Continuer',
  badDestination: 'Saisissez une adresse G, M, C ou W.',
  toSelf: 'C’est le portefeuille lui-même.',
  badAmount: 'Saisissez un montant.',
  tooMuch: 'Dépasse le solde.',
  newAccountMinimum: 'Un nouveau compte a besoin d’au moins 1 XLM.',
  contractWarning: 'Assurez-vous que ce contrat peut gérer ce jeton, sinon il risque d’être perdu.',
  contractMissing: 'Il n’y a aucun contrat à cette adresse. Tout ce qui y est envoyé est perdu.',

  // Confirming.
  youAreMoving: 'Vous transférez',
  youAreRemoving: 'Vous retirez',
  youAreAdding: 'Vous ajoutez',
  youAreUpdating: 'Vous mettez à jour',
  from: 'De',
  intoWallet: 'Du compte relais vers le portefeuille',
  feeFrom: 'Frais payés par',
  networkFee: 'Frais de réseau',
  about: (amount: string) => `environ ${amount} XLM`,
  aboutEach: (amount: string) => `environ ${amount} XLM par transaction`,
  confirm: 'Confirmer',
  cancel: 'Annuler',
  back: 'Retour',

  // Paying the fees.
  topUpTitle: 'Recharger le compte relais',
  topUpLead: 'Il paie les frais. Envoyez des XLM à cette adresse.',
  waitingXlm: 'En attente des XLM',
  sendAbout: 'Envoyez environ',

  // Running.
  working: 'Traitement en cours',
  steps: {
    move: (amount: string, code: string) => `Transférer ${amount} ${code}`,
    into: (amount: string, code: string) => `Transférer ${amount} ${code} vers le portefeuille`,
    remove: (name: string) => `Retirer ${name}`,
    add: (name: string) => `Ajouter ${name}`,
    relay: 'Mettre à jour le compte relais',
  },
  done: 'Terminé',
  transaction: (hash: string) => `Transaction ${hash}`,
  explorer: 'StellarExpert',
  toWallet: 'Retour au portefeuille',
  failedTitle: 'L’opération n’a pas abouti',
  noAnswerTitle: 'Pas encore de réponse',
  retry: 'Réessayer',
  unreachable: 'Impossible de joindre le réseau.',
  expired: 'Le délai a expiré. Réessayez.',
  noAnswer: 'L’opération peut encore aboutir. Réessayer ne l’enverra pas deux fois.',
  nothingToMove: 'Il ne reste rien à transférer après les frais.',
  untrustedRpc: 'Ce serveur RPC a demandé de signer autre chose. Rien n’a été signé. Utilisez un autre serveur RPC.',
  oldRpc: 'Ce serveur RPC est trop ancien. Utilisez un autre serveur RPC.',
  codeArchived: 'Le code commun à tous les portefeuilles est archivé sur le réseau. Réessayez plus tard.',
  feeHighTitle: 'Frais plus élevés',
  feeHighLead: (amount: string) => `Cela coûte ${amount} XLM de frais, plus que d’habitude.`,
  payFee: (amount: string) => `Payer ${amount} XLM`,

  // Leaving.
  clearedTitle: 'Effacé',
  clearedLead: 'Les mots ont été effacés de cette page. Fermez-la ou recommencez.',
  startAgain: 'Recommencer',
};

// Traditional Chinese (Taiwan). Terms: 復原碼, 通行密鑰, 錢包地址, 中繼帳戶.

/** `a`, `a 和 b`, `a、b 和 c`. */
function listZhHant(items: readonly string[]): string {
  if (items.length < 2) return items.join('');
  return `${items.slice(0, -1).join('、')} 和 ${items[items.length - 1]}`;
}

const zhHant: Text = {
  languageName: '繁體中文',
  locale: 'zh-Hant',
  language: '語言',
  pageTitle: 'Manatee Wallet · 復原',
  brand: 'Manatee Wallet',
  tool: '復原',
  testnet: '測試網',
  otherNetwork: '其他',

  // The intro.
  introTitle: '復原工具',
  introLead: '即使遺失所有通行密鑰，也能用復原碼開啟錢包。',
  canMove: ['轉出資產', '到另一個 Stellar 錢包。'],
  canAdd: ['新增通行密鑰', '到新裝置，繼續使用錢包。'],
  checkTitle: '核對網址列',
  host: 'recovery.manateewallet.com',
  checkLine: '如果顯示的不是這個網址，請關閉頁面。Manatee Wallet 不會透過電子郵件、訊息或電話向你索取復原碼。',
  fileTitle: '你開啟的是下載的副本',
  fileLine: '只使用從 recovery.manateewallet.com 下載的副本。Manatee Wallet 不會透過電子郵件、訊息或電話向你索取復原碼。',
  haveCard: '輸入復原碼',
  keepTitle: '只在本頁處理',
  keepLine: '不會儲存或傳送你的復原碼。',
  downloadTitle: '下載這個頁面',
  downloadLine: '即使網站停止運作，你仍可用這個檔案取回資產。',
  termsOfUse: '使用條款',

  // The words.
  wordsTitle: '復原錢包',
  wordsLead: '輸入復原碼的 24 個單字。',
  network: '網路',
  mainnet: '主網',
  word: (n: number) => `第 ${n} 個單字`,
  unknownWords: (positions: readonly number[]) => `第 ${positions.join('、')} 個單字不在單字表中，請檢查拼字。`,
  wordsCount: '請輸入全部 24 個單字。',
  wordsChecksum: '復原碼無效，請檢查單字的拼字和順序。',
  rpcServer: 'RPC 伺服器',
  rpcUrl: 'RPC 網址',
  networkFile: ['其他網路請', '載入網路檔案', '。'],
  networkFileLoaded: '正在使用網路檔案。',
  badRpcUrl: '請使用 https:// 網址，或 http://localhost。',
  badFile: '這不是網路檔案。',
  rpcOtherNetwork: '這個 RPC 伺服器屬於另一個網路。',
  notAvailable: '尚不支援這個網路。',
  looking: '正在尋找錢包',
  addressTitle: '錢包地址',
  addressLead: '無法自動找到你的錢包，請輸入錢包地址。',
  walletAddress: '錢包地址',
  badWalletAddress: '請輸入以 C 開頭的錢包地址。',
  noAccount: '這個地址上沒有錢包。',
  revoked: '這組復原碼對這個錢包已經失效。',
  unsupported: '這個錢包需要較新版本的復原工具。',

  // The wallet.
  leave: '離開',
  balance: '餘額',
  copyAddress: '複製地址',
  copied: '已複製',
  moveAssets: '轉出資產',
  addPasskey: '新增通行密鑰',
  otherAssets: '其他資產',
  more: (n: number) => `還有 ${n} 種`,
  showLess: '收合',
  unknownCode: '復原工具無法辨識這個錢包執行的程式碼。',
  updateRelay: '更新中繼帳戶',
  updateRelayAdd: '更新前，新的通行密鑰無法支付手續費。',
  updateRelayRemove: '更新前，已移除的通行密鑰仍可使用中繼帳戶。',
  update: '更新',
  inRelay: (items: readonly string[]) =>
    `中繼帳戶裡有 ${items.length <= 3 ? listZhHant(items) : `${items.slice(0, 2).join('、')} 和另外 ${items.length - 2} 種`}`,
  moveIntoWallet: '轉入錢包',
  passkeysAndSettings: '通行密鑰和設定',

  // Settings.
  wallet: '錢包',
  settings: '設定',
  passkeys: '通行密鑰',
  remove: '移除',
  standard: '標準',
  postQuantum: '後量子',
  relayAccount: '中繼帳戶',
  general: '一般',
  relayLead: '用來支付錢包的手續費。',
  feeBalance: '手續費餘額',
  inIt: '其他資產',
  address: '地址',
  relayUnreachable: '這組復原碼無法使用中繼帳戶。',
  save: '儲存',
  removeTitle: (name: string) => `移除 ${name}？`,
  removeLead: '移除後會立即在這個錢包失效。',
  keepIt: '保留',
  step: (n: number) => `第 ${n} 步，共 2 步`,
  addTitle: '用新裝置掃描配對碼',
  addLead: '在新裝置上選擇「我在另一台裝置上有錢包」，再掃描或貼上配對碼。',
  copyPairing: '複製配對碼',
  qrLabel: 'QR 碼',
  next: '下一步',
  requestTitle: '貼上新裝置上的請求',
  requestWarn: '切勿接受他人傳來的請求，否則對方就能開啟你的錢包。',
  request: '請求',
  checkRequest: '檢查請求',
  noSite: '這個網路沒有設定錢包網站。',
  badRequest: '這個請求無效。',
  noMlDsa: '這個網路還不支援這種通行密鑰。',
  usedPairing: '這個配對碼已經用過或已過期，請重新開始。',
  updateLead: '只允許目前的通行密鑰和復原碼使用中繼帳戶。',
  review: '下一步',

  // Moving assets.
  to: '收款地址',
  toPlaceholder: 'G、M、C 或 W 開頭的地址',
  asset: '資產',
  otherToken: '其他代幣',
  cannotReceive: (code: string) => `這個帳戶無法接收 ${code}。`,
  tokenContract: '代幣合約',
  notToken: '這不是代幣合約。',
  unverified: '未驗證',
  amount: '金額',
  max: '全部',
  available: '可用',
  continue: '繼續',
  badDestination: '請輸入 G、M、C 或 W 開頭的地址。',
  toSelf: '這是你自己的錢包地址。',
  badAmount: '請輸入金額。',
  tooMuch: '超過餘額。',
  newAccountMinimum: '新帳戶至少要收到 1 XLM。',
  contractWarning: '請確認合約支援這種代幣，否則代幣可能遺失。',
  contractMissing: '這個地址上沒有合約，轉過去的資產會遺失。',

  // Confirming.
  youAreMoving: '確認轉帳',
  youAreRemoving: '確認移除',
  youAreAdding: '確認新增',
  youAreUpdating: '確認更新',
  from: '來源',
  intoWallet: '從中繼帳戶轉入錢包',
  feeFrom: '手續費來自',
  networkFee: '網路手續費',
  about: (amount: string) => `約 ${amount} XLM`,
  aboutEach: (amount: string) => `每筆約 ${amount} XLM`,
  confirm: '確認',
  cancel: '取消',
  back: '返回',

  // Paying the fees.
  topUpTitle: '為中繼帳戶補充 XLM',
  topUpLead: '它用來支付手續費。請將 XLM 轉入這個地址。',
  waitingXlm: '等待 XLM 入帳',
  sendAbout: '轉入約',

  // Running.
  working: '正在處理',
  steps: {
    move: (amount: string, code: string) => `轉出 ${amount} ${code}`,
    into: (amount: string, code: string) => `將 ${amount} ${code} 轉入錢包`,
    remove: (name: string) => `移除 ${name}`,
    add: (name: string) => `新增 ${name}`,
    relay: '更新中繼帳戶',
  },
  done: '完成',
  transaction: (hash: string) => `交易 ${hash}`,
  explorer: 'StellarExpert',
  toWallet: '返回錢包',
  failedTitle: '未能完成',
  noAnswerTitle: '尚未收到回應',
  retry: '重試',
  unreachable: '無法連線到網路。',
  expired: '等待太久，請重試。',
  noAnswer: '交易仍可能成功，重試不會重複執行。',
  nothingToMove: '扣除手續費後已無可轉出的資產。',
  untrustedRpc: 'RPC 伺服器要求簽署的內容與操作不符，未進行簽署，請更換伺服器。',
  oldRpc: '這個 RPC 伺服器版本太舊，請換一個。',
  codeArchived: '所有錢包共用的程式碼已在網路上封存，請稍後再試。',
  feeHighTitle: '手續費較高',
  feeHighLead: (amount: string) => `這筆要支付 ${amount} XLM 手續費，比平常高。`,
  payFee: (amount: string) => `支付 ${amount} XLM`,

  // Leaving.
  clearedTitle: '已清除',
  clearedLead: '本頁輸入的單字已清除，可以關閉頁面或重新開始。',
  startAgain: '重新開始',
};

/**
 * Every language, in the order the language list shows them. Another
 * language is one more table of the same shape and one more entry here.
 */
export const TEXT = { en, es, ptBR, fr, zhHans, zhHant } satisfies Record<string, Text>;
export type Lang = keyof typeof TEXT;
export const LANGS = Object.keys(TEXT) as Lang[];

/**
 * Which table a browser language tag asks for, by its leading subtags:
 * Taiwan, Hong Kong, Macau and Traditional script read Traditional Chinese,
 * other Chinese Simplified, any Portuguese the Brazilian one.
 */
const BROWSER_TAGS: readonly (readonly [RegExp, Lang])[] = [
  [/^zh-(tw|hk|mo|hant)(-|$)/, 'zhHant'],
  [/^zh(-|$)/, 'zhHans'],
  [/^pt(-|$)/, 'ptBR'],
  [/^es(-|$)/, 'es'],
  [/^fr(-|$)/, 'fr'],
];

/** The language for the browser's first language (`zh-TW` and `zh-Hant` are Traditional Chinese), else English. */
export function defaultLang(languages: readonly string[]): Lang {
  const first = (languages[0] ?? '').trim().toLowerCase();
  return BROWSER_TAGS.find(([pattern]) => pattern.test(first))?.[1] ?? 'en';
}

/** The language in use, and its text. Never stored: the page opens in the browser's language each time. */
export let lang: Lang = 'en';
export let T: Text = en;

export function setLang(next: Lang): void {
  lang = next;
  T = TEXT[next];
}
