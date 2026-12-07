import { afterEach, beforeAll } from 'vitest';
import { cleanup } from '@testing-library/react';

beforeAll(() => {
  // jsdom does not scroll; the screens scroll to the top on each step.
  window.scrollTo = () => undefined;
});

afterEach(() => {
  cleanup();
});
