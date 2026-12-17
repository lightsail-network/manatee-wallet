import { describe, expect, it } from 'vitest';
import { LANGS, T, TEXT, defaultLang, lang, setLang } from '../src/text.ts';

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
    expect(defaultLang(['zh-TW'])).toBe('zh');
    expect(defaultLang(['zh-Hans-CN'])).toBe('zh');
    expect(defaultLang(['ZH'])).toBe('zh');
    expect(defaultLang(['en-US', 'zh-CN'])).toBe('en');
    expect(defaultLang(['fr-FR'])).toBe('en');
    expect(defaultLang(['zu'])).toBe('en');
    expect(defaultLang([''])).toBe('en');
    expect(defaultLang([])).toBe('en');
  });

  it('has every key in every language, in the same shape, none empty', () => {
    expect(LANGS).toEqual(['en', 'zh']);
    for (const l of LANGS) {
      expect(shape(TEXT[l])).toEqual(shape(TEXT.en));
      for (const [path, text] of strings(TEXT[l])) expect(text.trim(), `${l} ${path}`).not.toBe('');
    }
  });

  it('names each language in itself, with its own tag', () => {
    expect(LANGS.map((l) => [TEXT[l].languageName, TEXT[l].locale])).toEqual([
      ['English', 'en'],
      ['中文', 'zh-CN'],
    ]);
  });

  it('switches the text in use, English first', () => {
    expect(lang).toBe('en');
    expect(T.haveCard).toBe('I have my recovery code');
    setLang('zh');
    expect(T.haveCard).toBe('我有恢复码');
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

  it('translates everything but names, addresses and amounts', () => {
    const same = strings(TEXT.zh)
      .filter(([path, text]) => text === strings(TEXT.en).find(([p]) => p === path)?.[1])
      .map(([path]) => path);
    expect(same).toEqual(['brand', 'host', 'sendAboutAmount', 'explorer']);
  });
});
