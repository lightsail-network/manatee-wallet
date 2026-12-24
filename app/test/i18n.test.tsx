import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { en } from '../src/i18n/en';
import { zhHans } from '../src/i18n/zh-Hans';
import { LOCALES, initialLocale, localeForTag } from '../src/i18n';
import { TEXT as RECOVERY_TEXT } from '../../recovery/src/text';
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
    expect(Object.keys(LOCALES)).toEqual(['en', 'es', 'ptBR', 'fr', 'zhHans', 'zhHant']);
    for (const [id, messages] of Object.entries(LOCALES)) expect(shape(messages), id).toEqual(shape(en));
  });

  it('put an unlimited allowance’s asset code where each language does', () => {
    expect(Object.fromEntries(Object.entries(LOCALES).map(([id, m]) => [id, m.connect.unlimited('USDC')]))).toEqual({
      en: 'Unlimited USDC',
      zhHans: '不限额 USDC',
      es: 'USDC ilimitado',
      ptBR: 'USDC ilimitado',
      fr: 'USDC illimité',
      zhHant: '不限額 USDC',
    });
  });

  it('put an allowance’s limit where each language does', () => {
    expect(Object.fromEntries(Object.entries(LOCALES).map(([id, m]) => [id, m.connect.upTo('500.00', 'USDC')]))).toEqual({
      en: 'Up to 500.00 USDC',
      zhHans: '上限 500.00 USDC',
      es: 'Hasta 500.00 USDC',
      ptBR: 'Até 500.00 USDC',
      fr: 'Jusqu’à 500.00 USDC',
      zhHant: '上限 500.00 USDC',
    });
  });

  it('name the way in from another device as the welcome screen does, where they tell a person to choose it', () => {
    for (const [id, m] of Object.entries(LOCALES)) {
      expect(m.pair.codeLead, id).toContain(m.welcome.join);
      // The recovery tool has texts of its own, and sends people to the same link.
      expect(RECOVERY_TEXT[id as keyof typeof LOCALES].addLead, id).toContain(m.welcome.join);
    }
  });

  it('use the agreed Chinese terms and never 助记词', () => {
    const text = JSON.stringify(zhHans);
    expect(text).not.toContain('助记词');
    for (const term of ['通行密钥', '恢复码', '中转账户', '手续费余额', '网络手续费', '后量子保护']) expect(text).toContain(term);
  });
});

describe('choosing the language', () => {
  it('follows the browser’s first language when the app has it, and English otherwise', () => {
    setBrowserLanguage('zh-CN');
    expect(initialLocale()).toBe('zhHans');
    setBrowserLanguage('de-DE');
    expect(initialLocale()).toBe('en');
    // The first of navigator.languages decides; navigator.language only without them.
    setBrowserLanguage('en-US', ['zh-CN', 'en-US']);
    expect(initialLocale()).toBe('zhHans');
    setBrowserLanguage('zh-CN', ['en-US', 'zh-CN']);
    expect(initialLocale()).toBe('en');
    setBrowserLanguage('zh-CN', []);
    expect(initialLocale()).toBe('zhHans');
  });

  it('maps a browser language tag to a language the app ships', () => {
    const wanted: Record<string, string> = {
      'zh-CN': 'zhHans',
      zh: 'zhHans',
      'ZH-hans-CN': 'zhHans',
      'zh-Hans-TW': 'zhHans',
      'zh-SG': 'zhHans',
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
    for (const [tag, locale] of Object.entries(wanted)) expect(localeForTag(tag), tag).toBe(locale);
  });

  it('remembers a choice made in settings', async () => {
    renderApp('/settings', { signedIn: true }, undefined);
    await heading('Settings');
    fireEvent.click(screen.getByRole('button', { name: /Language/ }));
    await screen.findByRole('dialog', { name: 'Language' });
    fireEvent.click(screen.getByRole('radio', { name: '简体中文' }));
    await heading('设置');
    expect(localStorage.getItem('manatee.locale')).toBe('zhHans');
    expect(document.documentElement.lang).toBe('zh-Hans');
    setBrowserLanguage('en-US');
    expect(initialLocale()).toBe('zhHans');
  });

  it('shows Chinese amounts and steps the same way', async () => {
    renderApp('/home', { signedIn: true }, 'zhHans');
    await heading('余额');
    expect(await screen.findByText('1,284.50')).toBeTruthy();
    expect(screen.getByRole('link', { name: '转账' })).toBeTruthy();
  });
});
