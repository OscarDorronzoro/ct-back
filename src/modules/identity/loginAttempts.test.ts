import { describe, it, expect } from 'vitest';

import { createLoginAttempts } from './loginAttempts';

function limiter() {
  let time = 0;
  const attempts = createLoginAttempts({
    windowMs: 60_000, maxPerUser: 3, maxPerIp: 5, now: () => time,
  });

  return {
    attempts,
    advance: (ms: number) => { time += ms; },
    failTimes: (n: number, ip: string, username: string) => {
      Array.from({ length: n }).forEach(() => attempts.fail(ip, username));
    },
  };
}

describe('loginAttempts', () => {
  it('blocks a username from an IP after the failures allowed, until the window ends', () => {
    const { attempts, advance, failTimes } = limiter();

    failTimes(2, '1.1.1.1', 'ana');
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(0);

    attempts.fail('1.1.1.1', 'ana');
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(60);

    advance(45_000);
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(15);

    advance(15_000);
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(0);
  });

  it('does not block the same username from another IP', () => {
    const { attempts, failTimes } = limiter();

    failTimes(3, '1.1.1.1', 'ana');

    expect(attempts.retryAfter('2.2.2.2', 'ana')).toBe(0);
  });

  it('ignores the case of the username', () => {
    const { attempts, failTimes } = limiter();

    failTimes(3, '1.1.1.1', 'Ana');

    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(60);
  });

  it('blocks an IP that tries many usernames', () => {
    const { attempts } = limiter();

    ['ana', 'juan', 'pedro', 'luis', 'maria'].forEach((username) => attempts.fail('1.1.1.1', username));

    expect(attempts.retryAfter('1.1.1.1', 'carla')).toBe(60);
    expect(attempts.retryAfter('2.2.2.2', 'carla')).toBe(0);
  });

  it('starts the username over after a right password, but not the IP', () => {
    const { attempts, failTimes } = limiter();

    failTimes(2, '1.1.1.1', 'ana');
    attempts.succeed('1.1.1.1', 'ana');

    failTimes(2, '1.1.1.1', 'ana');
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(0);

    attempts.fail('1.1.1.1', 'ana');
    expect(attempts.retryAfter('1.1.1.1', 'ana')).toBe(60);
    expect(attempts.retryAfter('1.1.1.1', 'pedro')).toBe(60);
  });

  it('counts the clients without an IP together', () => {
    const { attempts, failTimes } = limiter();

    failTimes(3, null as unknown as string, 'ana');

    expect(attempts.retryAfter(null as unknown as string, 'ana')).toBe(60);
  });

  it('drops the expired counters', () => {
    const { attempts, advance, failTimes } = limiter();

    failTimes(1, '1.1.1.1', 'ana');
    advance(30_000);
    failTimes(1, '2.2.2.2', 'juan');
    advance(30_000);
    attempts.prune();

    expect(attempts.size).toBe(2);
  });
});
