import { afterEach, describe, expect, it } from 'vitest';
import { fireEvent, screen } from '@testing-library/react';
import { en } from '../src/i18n/en';
import { zh } from '../src/i18n/zh';
import { initialLocale } from '../src/i18n';
import { heading, renderApp } from './renderApp';

function shape(value: unknown): unknown {
  if (typeof value === 'function') return `fn/${value.length}`;
  if (Array.isArray(value)) return `array/${value.length}`;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, shape(v)]).sort(([a], [b]) => String(a).localeCompare(String(b))));
  }
  return typeof value;
}

function setBrowserLanguage(language: string) {
  Object.defineProperty(window.navigator, 'language', { value: language, configurable: true });
}

afterEach(() => {
  localStorage.clear();
  setBrowserLanguage('en-US');
});

describe('message catalogues', () => {
  it('have the same keys and the same parameters', () => {
    expect(shape(zh)).toEqual(shape(en));
  });

  it('use the agreed Chinese terms and never 助记词', () => {
    const text = JSON.stringify(zh);
    expect(text).not.toContain('助记词');
    for (const term of ['通行密钥', '恢复码', '手续费账户', '手续费余额', '网络手续费', '后量子保护']) expect(text).toContain(term);
  });
});

describe('choosing the language', () => {
  it('follows a Chinese browser, and English otherwise', () => {
    setBrowserLanguage('zh-CN');
    expect(initialLocale()).toBe('zh');
    setBrowserLanguage('zh-TW');
    expect(initialLocale()).toBe('zh');
    setBrowserLanguage('fr-FR');
    expect(initialLocale()).toBe('en');
  });

  it('remembers a choice made in settings', async () => {
    renderApp('/settings', { signedIn: true }, undefined);
    await heading('Settings');
    fireEvent.click(screen.getByRole('button', { name: /Language/ }));
    await screen.findByRole('dialog', { name: 'Language' });
    fireEvent.click(screen.getByRole('radio', { name: '中文' }));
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
