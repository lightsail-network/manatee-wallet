import { afterEach, beforeAll } from 'vitest';
import { cleanup } from '@testing-library/react';

beforeAll(() => {
  // jsdom does not scroll; the screens scroll to the top on each step. (A test without a page has no window.)
  if (typeof window !== 'undefined') window.scrollTo = () => undefined;
});

afterEach(() => {
  cleanup();
});
