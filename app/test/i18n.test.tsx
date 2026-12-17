import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { en } from '../src/i18n/en';
import { zh } from '../src/i18n/zh';
import { LOCALES, initialLocale, localeForTag } from '../src/i18n';
import { heading, renderApp } from './renderApp';

function shape(value: unknown): unknown {
  if (typeof value === 'function') return `fn/${value.length}`;
  if (Array.isArray(value)) return `array/${value.length}`;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]).sort(([a], [b]) => String(a).localeCompare(String(b))));
  }
  return typeof value;
}

function setBrowserLanguage(language: string, languages: readonly string[] = [language]) {
  Object.defineProperty(window.navigator, 'language', { value: language, configurable: true });
  Object.defineProperty(window.navigator, 'languages', { value: languages, configurable: true });
}

afterEach(() => {
  localStorage.clear();
  setBrowserLanguage('en-US');
});

describe('message catalogues', () => {
  it('have the same keys and the same parameters', () => {
    expect(Object.keys(LOCALES)).toEqual(['en', 'es', 'ptBR', 'fr', 'zh', 'zhHant']);
    for (const [id, messages] of Object.entries(LOCALES)) expect(shape(messages), id).toEqual(shape(en));
  });

  it('put an unlimited allowance’s asset code where each language does', () => {
    expect(Object.fromEntries(Object.entries(LOCALES).map(([id, m]) => [id, m.connect.unlimited('USDC')]))).toEqual({
      en: 'Unlimited USDC',
      zh: '不限额 USDC',
      es: 'USDC ilimitado',
      ptBR: 'USDC ilimitado',
      fr: 'USDC illimité',
      zhHant: '不限額 USDC',
    });
  });

  it('use the agreed Chinese terms and never 助记词', () => {
    const text = JSON.stringify(zh);
    expect(text).not.toContain('助记词');
    for (const term of ['通行密钥', '恢复码', '中转账户', '手续费余额', '网络手续费', '后量子保护']) expect(text).toContain(term);
  });
});

describe('choosing the language', () => {
  it('follows the browser’s first language when the app has it, and English otherwise', () => {
    setBrowserLanguage('zh-CN');
    expect(initialLocale()).toBe('zh');
    setBrowserLanguage('de-DE');
    expect(initialLocale()).toBe('en');
    // The first of navigator.languages decides; navigator.language only without them.
    setBrowserLanguage('en-US', ['zh-CN', 'en-US']);
    expect(initialLocale()).toBe('zh');
    setBrowserLanguage('zh-CN', ['en-US', 'zh-CN']);
    expect(initialLocale()).toBe('en');
    setBrowserLanguage('zh-CN', []);
    expect(initialLocale()).toBe('zh');
  });

  it('maps a browser language tag to a language the app ships', () => {
    const wanted: Record<string, string> = {
      'zh-CN': 'zh',
      zh: 'zh',
      'ZH-hans-CN': 'zh',
      'zh-Hans-TW': 'zh',
      'zh-SG': 'zh',
      'zh-TW': 'zhHant',
      'zh-HK': 'zhHant',
      'zh-MO': 'zhHant',
      'zh-Hant': 'zhHant',
      'zh-Hant-CN': 'zhHant',
      pt: 'ptBR',
      'pt-BR': 'ptBR',
      'pt-PT': 'ptBR',
      es: 'es',
      'es-419': 'es',
      'es-MX': 'es',
      fr: 'fr',
      'fr-CA': 'fr',
      en: 'en',
      'en-GB': 'en',
      de: 'en',
      ja: 'en',
      zu: 'en',
      zhx: 'en',
      esperanto: 'en',
      '': 'en',
    };
    for (const [tag, locale] of Object.entries(wanted)) {
      // A language the app does not ship yet falls back: Traditional to Simplified, the rest to English.
      const shipped = Object.hasOwn(LOCALES, locale) ? locale : locale === 'zhHant' ? 'zh' : 'en';
      expect(localeForTag(tag), tag).toBe(shipped);
    }
  });

  it('remembers a choice made in settings', async () => {
    renderApp('/settings', { signedIn: true }, undefined);
    await heading('Settings');
    fireEvent.click(screen.getByRole('button', { name: /Language/ }));
    await screen.findByRole('dialog', { name: 'Language' });
    fireEvent.click(screen.getByRole('radio', { name: '简体中文' }));
    await heading('设置');
    expect(localStorage.getItem('manatee.locale')).toBe('zh');
    expect(document.documentElement.lang).toBe('zh-CN');
    setBrowserLanguage('en-US');
    expect(initialLocale()).toBe('zh');
  });

  it('shows Chinese amounts and steps the same way', async () => {
    renderApp('/home', { signedIn: true }, 'zh');
    await heading('余额');
    expect(await screen.findByText('1,284.50')).toBeTruthy();
    expect(screen.getByRole('link', { name: '转账' })).toBeTruthy();
  });
});
