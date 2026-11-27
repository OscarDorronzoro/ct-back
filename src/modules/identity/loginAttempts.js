// Limit of failed logins, against brute force on the passwords. Stricter than Nginx's limit for
// the whole API, and counting only failures: a user who logs in right is never held back.
//
// Two counters, each over a fixed window:
// - per IP and username: few tries at one account. Keyed with the IP so that someone else can't
//   lock a user out by failing on purpose with their name;
// - per IP: a higher limit, for one address trying many usernames.
//
// Kept in memory: the backend runs as a single process. A restart clears the counters.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_PER_USER = 5;
const MAX_PER_IP = 20;
const PRUNE_EVERY_MS = 5 * 60 * 1000;

function createLoginAttempts({
  windowMs = WINDOW_MS,
  maxPerUser = MAX_PER_USER,
  maxPerIp = MAX_PER_IP,
  now = Date.now,
} = {}) {
  // key -> { count, resetAt }
  const counters = new Map();

  const ipKey = (ip) => `ip:${ip ?? 'unknown'}`;
  const userKey = (ip, username) => `user:${ip ?? 'unknown'}:${username.toLowerCase()}`;

  function current(key) {
    const counter = counters.get(key);

    if (counter && counter.resetAt <= now()) {
      counters.delete(key);
      return null;
    }

    return counter ?? null;
  }

  function increment(key) {
    const counter = current(key);

    if (counter) {
      counter.count += 1;
    } else {
      counters.set(key, { count: 1, resetAt: now() + windowMs });
    }
  }

  return {
    // Seconds until it can try again, or 0 if it isn't blocked
    retryAfter(ip, username) {
      const blocked = [
        [current(userKey(ip, username)), maxPerUser],
        [current(ipKey(ip)), maxPerIp],
      ]
        .filter(([counter, max]) => counter && counter.count >= max)
        .map(([counter]) => counter.resetAt - now());

      return blocked.length ? Math.ceil(Math.max(...blocked) / 1000) : 0;
    },

    fail(ip, username) {
      increment(userKey(ip, username));
      increment(ipKey(ip));
    },

    // Right password: that account starts over from this IP. The IP counter stays, so that guessing
    // right once in a while doesn't reset the limit of an address trying many usernames.
    succeed(ip, username) {
      counters.delete(userKey(ip, username));
    },

    // Drops the expired counters, so the map doesn't grow with addresses that never come back
    prune() {
      [...counters.keys()].forEach(current);
    },

    get size() {
      return counters.size;
    },
  };
}

const loginAttempts = createLoginAttempts();

setInterval(() => loginAttempts.prune(), PRUNE_EVERY_MS).unref();

export { createLoginAttempts };
export default loginAttempts;
