import { describe, expect, it } from 'vitest';
import { type Lang, LANGS, T, TEXT, defaultLang, lang, setLang } from '../src/text.ts';

/** Every key path of a table, with what is there: a string, a function of n arguments, or a list of n. */
function shape(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return [`${path}: string`];
  if (typeof value === 'function') return [`${path}: function/${value.length}`];
  if (Array.isArray(value)) return [`${path}: list/${value.length}`, ...value.flatMap((v, i) => shape(v, `${path}[${i}]`))];
  return Object.entries(value as object).flatMap(([k, v]) => shape(v, path ? `${path}.${k}` : k));
}

/** Every string in a table, with its key path. */
function strings(value: unknown, path = ''): [string, string][] {
  if (typeof value === 'string') return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => strings(v, `${path}[${i}]`));
  if (typeof value === 'object' && value !== null) return Object.entries(value).flatMap(([k, v]) => strings(v, path ? `${path}.${k}` : k));
  return [];
}

describe('languages', () => {
  it('opens in the browser’s first language when there is a table for it, else English', () => {
    expect(defaultLang(['zh-CN', 'en'])).toBe('zh');
    expect(defaultLang(['zh-Hans-CN'])).toBe('zh');
    expect(defaultLang(['ZH'])).toBe('zh');
    expect(defaultLang(['en-US', 'zh-CN'])).toBe('en');
    expect(defaultLang(['de-DE'])).toBe('en');
    expect(defaultLang(['zu'])).toBe('en');
    expect(defaultLang([''])).toBe('en');
    expect(defaultLang([])).toBe('en');
  });

  it('maps a browser language tag to a table', () => {
    const wanted: Record<string, string> = {
      'zh-CN': 'zh',
      zh: 'zh',
      'zh-Hans-TW': 'zh',
      'zh-SG': 'zh',
      'zh-TW': 'zhHant',
      'zh-HK': 'zhHant',
      'zh-MO': 'zhHant',
      'zh-Hant': 'zhHant',
      'ZH-hant-CN': 'zhHant',
      pt: 'ptBR',
      'pt-BR': 'ptBR',
      'pt-PT': 'ptBR',
      es: 'es',
      'es-419': 'es',
      fr: 'fr',
      'fr-CA': 'fr',
      'en-GB': 'en',
      ja: 'en',
      zhx: 'en',
      esperanto: 'en',
    };
    for (const [tag, l] of Object.entries(wanted)) {
      // A language without a table yet falls back: Traditional to Simplified, the rest to English.
      const shipped = Object.hasOwn(TEXT, l) ? l : l === 'zhHant' ? 'zh' : 'en';
      expect(defaultLang([tag]), tag).toBe(shipped);
    }
  });

  it('has every key in every language, in the same shape, none empty', () => {
    expect(LANGS).toEqual(['en', 'es', 'ptBR', 'fr', 'zh', 'zhHant']);
    for (const l of LANGS) {
      expect(shape(TEXT[l])).toEqual(shape(TEXT.en));
      for (const [path, text] of strings(TEXT[l])) expect(text.trim(), `${l} ${path}`).not.toBe('');
    }
  });

  it('names each language in itself, with its own tag', () => {
    expect(LANGS.map((l) => [TEXT[l].languageName, TEXT[l].locale])).toEqual([
      ['English', 'en'],
      ['Español', 'es'],
      ['Português', 'pt-BR'],
      ['Français', 'fr'],
      ['简体中文', 'zh-CN'],
      ['繁體中文', 'zh-TW'],
    ]);
  });

  it('switches the text in use, English first', () => {
    expect(lang).toBe('en');
    expect(T.haveCard).toBe('I have my recovery code');
    setLang('zh');
    expect(T.haveCard).toBe('输入恢复码');
    setLang('en');
    expect(T.haveCard).toBe('I have my recovery code');
  });

  it('says lists in Chinese the Chinese way', () => {
    const zh = TEXT.zh;
    expect(zh.unknownWords([7])).toBe('第 7 个单词不在词表里，请检查拼写。');
    expect(zh.unknownWords([3, 7])).toBe('第 3、7 个单词不在词表里，请检查拼写。');
    expect(zh.inRelay(['250.00 USDC'])).toBe('中转账户里有 250.00 USDC');
    expect(zh.inRelay(['250.00 USDC', '3.00 XLM'])).toBe('中转账户里有 250.00 USDC 和 3.00 XLM');
    expect(zh.inRelay(['250.00 USDC', '18.00 AQUA', '3.00 XLM'])).toBe('中转账户里有 250.00 USDC、18.00 AQUA 和 3.00 XLM');
    expect(zh.inRelay(['250.00 USDC', '18.00 AQUA', '40.00 EURC', '3.00 XLM'])).toBe('中转账户里有 250.00 USDC、18.00 AQUA 和另外 2 种');
  });

  it('says lists in Spanish the Spanish way', () => {
    const es = TEXT.es;
    expect(es.unknownWords([7])).toBe('La palabra 7 no está en la lista de palabras. Revisa la ortografía.');
    expect(es.unknownWords([3, 7, 9])).toBe('Las palabras 3, 7 y 9 no están en la lista de palabras. Revisa la ortografía.');
    expect(es.inRelay(['250.00 USDC', '3.00 XLM'])).toBe('La cuenta intermediaria tiene 250.00 USDC y 3.00 XLM');
    expect(es.inRelay(['250.00 USDC', '18.00 AQUA', '3.00 XLM'])).toBe('La cuenta intermediaria tiene 250.00 USDC, 18.00 AQUA y 3.00 XLM');
    expect(es.inRelay(['250.00 USDC', '18.00 AQUA', '40.00 EURC', '3.00 XLM'])).toBe('La cuenta intermediaria tiene 250.00 USDC, 18.00 AQUA y 2 más');
  });

  it('says lists in Portuguese the Portuguese way', () => {
    const ptBR = TEXT.ptBR;
    expect(ptBR.unknownWords([7])).toBe('A palavra 7 não está na lista de palavras. Confira a grafia.');
    expect(ptBR.unknownWords([3, 7, 9])).toBe('As palavras 3, 7 e 9 não estão na lista de palavras. Confira a grafia.');
    expect(ptBR.inRelay(['250.00 USDC', '3.00 XLM'])).toBe('A conta intermediária tem 250.00 USDC e 3.00 XLM');
    expect(ptBR.inRelay(['250.00 USDC', '18.00 AQUA', '3.00 XLM'])).toBe('A conta intermediária tem 250.00 USDC, 18.00 AQUA e 3.00 XLM');
    expect(ptBR.inRelay(['250.00 USDC', '18.00 AQUA', '40.00 EURC', '3.00 XLM'])).toBe('A conta intermediária tem 250.00 USDC, 18.00 AQUA e mais 2');
  });

  it('says lists in French the French way', () => {
    const fr = TEXT.fr;
    expect(fr.unknownWords([7])).toBe('Le mot 7 n’est pas dans la liste de mots. Vérifiez son orthographe.');
    expect(fr.unknownWords([3, 7, 9])).toBe('Les mots 3, 7 et 9 ne sont pas dans la liste de mots. Vérifiez leur orthographe.');
    expect(fr.inRelay(['250.00 USDC', '3.00 XLM'])).toBe('Le compte relais contient 250.00 USDC et 3.00 XLM');
    expect(fr.inRelay(['250.00 USDC', '18.00 AQUA', '3.00 XLM'])).toBe('Le compte relais contient 250.00 USDC, 18.00 AQUA et 3.00 XLM');
    expect(fr.inRelay(['250.00 USDC', '18.00 AQUA', '40.00 EURC', '3.00 XLM'])).toBe('Le compte relais contient 250.00 USDC, 18.00 AQUA et 2 autres');
  });

  it('says lists in Traditional Chinese the Chinese way', () => {
    const zhHant = TEXT.zhHant;
    expect(zhHant.unknownWords([7])).toBe('第 7 個單字不在單字表中，請檢查拼字。');
    expect(zhHant.unknownWords([3, 7, 9])).toBe('第 3、7、9 個單字不在單字表中，請檢查拼字。');
    expect(zhHant.inRelay(['250.00 USDC', '3.00 XLM'])).toBe('中繼帳戶裡有 250.00 USDC 和 3.00 XLM');
    expect(zhHant.inRelay(['250.00 USDC', '18.00 AQUA', '3.00 XLM'])).toBe('中繼帳戶裡有 250.00 USDC、18.00 AQUA 和 3.00 XLM');
    expect(zhHant.inRelay(['250.00 USDC', '18.00 AQUA', '40.00 EURC', '3.00 XLM'])).toBe('中繼帳戶裡有 250.00 USDC、18.00 AQUA 和另外 2 種');
  });

  it('translates everything but names, addresses and amounts', () => {
    const same = (l: Lang) =>
      strings(TEXT[l])
        .filter(([path, text]) => text === strings(TEXT.en).find(([p]) => p === path)?.[1])
        .map(([path]) => path);
    expect(same('zh')).toEqual(['brand', 'host', 'sendAboutAmount', 'explorer']);
    // Mainnet and Testnet stay network names; "General" and the closing full stop are the same in Spanish.
    expect(same('es')).toEqual(['brand', 'testnet', 'host', 'mainnet', 'networkFile[2]', 'general', 'sendAboutAmount', 'explorer']);
    // Mainnet and Testnet stay network names; the closing full stop is the same.
    expect(same('ptBR')).toEqual(['brand', 'testnet', 'host', 'mainnet', 'networkFile[2]', 'sendAboutAmount', 'explorer']);
    // Mainnet and Testnet stay network names; "Standard", "Max" and the closing full stop are the same in French.
    expect(same('fr')).toEqual(['brand', 'testnet', 'host', 'mainnet', 'networkFile[2]', 'standard', 'max', 'sendAboutAmount', 'explorer']);
    // Only names, the address and the amount, as in Simplified Chinese.
    expect(same('zhHant')).toEqual(['brand', 'host', 'sendAboutAmount', 'explorer']);
  });
});
