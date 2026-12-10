import { describe, it, expect } from 'vitest';

import { generateApiKey, hashApiKey } from './gatewayApiKey.util';

describe('gateway API key', () => {
  it('is random, and long enough not to be guessed', () => {
    const key = generateApiKey();

    expect(key).toMatch(/^ctgw_[\w-]{43}$/);
    expect(generateApiKey()).not.toBe(key);
  });

  it('is stored as its sha256, in hex', () => {
    expect(hashApiKey('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
