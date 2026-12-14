import crypto from 'node:crypto';
import request from 'supertest';

import createApp from '../../../src/app';

const app = createApp();

type Method = 'get' | 'post' | 'put' | 'delete';

// A client of the API, like a browser: keeps the cookies of the session. The app sets them
// `secure`, so supertest's jar wouldn't send them back over http: they're kept here.
// `ip` is the address Nginx would forward (X-Forwarded-For): the login limit counts per IP.
export function apiClient({ ip }: { ip?: string } = {}) {
  const cookies = new Map<string, string>();

  const keepCookies = (res: request.Response) => {
    const setCookie = res.headers['set-cookie'] as unknown as string[] | undefined;

    (setCookie ?? []).forEach((cookie) => {
      const [pair] = cookie.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index);
      const value = pair.slice(index + 1);

      // res.clearCookie: empty, expired in 1970
      if (!value || cookie.includes('Expires=Thu, 01 Jan 1970')) {
        cookies.delete(name);
      } else {
        cookies.set(name, value);
      }
    });

    return res;
  };

  const send = async (method: Method, url: string, body?: object) => {
    let req = request(app)[method](url);

    if (ip) {
      req = req.set('X-Forwarded-For', ip);
    }

    if (cookies.size > 0) {
      req = req.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }

    return keepCookies(await (body === undefined ? req : req.send(body)));
  };

  // A multipart form, like the browser sends one with a file: the fields as strings, and the file
  const upload = async (
    method: 'post' | 'put',
    url: string,
    fields: Record<string, string | number>,
    file?: { field?: string; name: string; buffer: Buffer },
  ) => {
    let req = request(app)[method](url);

    if (cookies.size > 0) {
      req = req.set('Cookie', [...cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }

    Object.entries(fields).forEach(([name, value]) => {
      req = req.field(name, String(value));
    });

    if (file) {
      req = req.attach(file.field ?? 'file', file.buffer, file.name);
    }

    return keepCookies(await req);
  };

  return {
    cookies,
    upload,
    get: (url: string) => send('get', url),
    post: (url: string, body?: object) => send('post', url, body),
    put: (url: string, body?: object) => send('put', url, body),
    delete: (url: string, body?: object) => send('delete', url, body),
    login: (username: string, password: string) => send('post', '/api/auth/login', { username, password }),
  };
}

export type ApiClient = ReturnType<typeof apiClient>;

// The gateway: posts the messages of the collars with its API key
export function gatewayClient(apiKey: string) {
  return {
    send: (message: object) => request(app)
      .post('/api/rf')
      .set('X-API-Key', apiKey)
      .send(message),
    get: (url: string) => request(app)
      .get(url)
      .set('X-API-Key', apiKey),
    poll: (queueFree: number) => request(app)
      .post('/api/rf/commands/poll')
      .set('X-API-Key', apiKey)
      .send({ queueFree }),
    results: (results: { id: number; result: string }[]) => request(app)
      .post('/api/rf/commands/results')
      .set('X-API-Key', apiKey)
      .send({ results }),
  };
}

export const sha256 = (text: string) => crypto.createHash('sha256').update(text).digest('hex');
