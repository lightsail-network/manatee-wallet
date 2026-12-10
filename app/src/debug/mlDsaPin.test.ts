import { afterEach, describe, expect, it } from 'vitest';
import { PASSKEY_ALGORITHMS_OFFERED } from '@manatee/core';
import { initMlDsaPinFromUrl, mlDsaAlgorithmsOffered, mlDsaParamOf, mlDsaPin, setMlDsaPin } from './mlDsaPin';

afterEach(() => {
  setMlDsaPin(null);
  window.history.replaceState(null, '', '/');
});

describe('?mldsa', () => {
  it('reads 44, 65 and 87, and nothing else', () => {
    expect(mlDsaParamOf('44')).toBe('ML-DSA-44');
    expect(mlDsaParamOf('65')).toBe('ML-DSA-65');
    expect(mlDsaParamOf('87')).toBe('ML-DSA-87');
    for (const other of ['0', '', '1', '44 ', 'ML-DSA-44', null]) expect(mlDsaParamOf(other)).toBeNull();
  });

  it('pins the parameter set for the session, and leaves the address', () => {
    window.history.replaceState(null, '', '/settings?mldsa=44&x=2#top');
    initMlDsaPinFromUrl();
    expect(mlDsaPin()).toBe('ML-DSA-44');
    expect(window.location.search).toBe('?x=2');
    expect(window.location.hash).toBe('#top');
    expect(sessionStorage.getItem('manatee-mldsa')).toBe('44');
    // A later page in the same tab, without the parameter: still pinned.
    window.history.replaceState(null, '', '/');
    initMlDsaPinFromUrl();
    expect(mlDsaPin()).toBe('ML-DSA-44');
  });

  it('is replaced by another set, and cleared by any other value', () => {
    window.history.replaceState(null, '', '/?mldsa=65');
    initMlDsaPinFromUrl();
    expect(mlDsaPin()).toBe('ML-DSA-65');
    window.history.replaceState(null, '', '/?mldsa=0');
    initMlDsaPinFromUrl();
    expect(mlDsaPin()).toBeNull();
    expect(window.location.search).toBe('');
    expect(sessionStorage.getItem('manatee-mldsa')).toBeNull();
    window.history.replaceState(null, '', '/?mldsa=87');
    initMlDsaPinFromUrl();
    window.history.replaceState(null, '', '/?mldsa');
    initMlDsaPinFromUrl();
    expect(mlDsaPin()).toBeNull();
  });

  it('asks for the pinned algorithm alone, else the whole list', () => {
    expect(mlDsaAlgorithmsOffered()).toEqual(PASSKEY_ALGORITHMS_OFFERED.withMlDsa);
    setMlDsaPin('ML-DSA-44');
    expect(mlDsaAlgorithmsOffered()).toEqual([-48]);
    setMlDsaPin('ML-DSA-65');
    expect(mlDsaAlgorithmsOffered()).toEqual([-49]);
    setMlDsaPin('ML-DSA-87');
    expect(mlDsaAlgorithmsOffered()).toEqual([-50]);
  });
});
