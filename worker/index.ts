import {
  CODE_ALPHABET, CODE_LENGTH,
  type ApiError, type CreateRoomRequest, type CreateRoomResponse, type ErrorCode, type JoinRequest,
} from '../shared/protocol';

import { isHuman } from './human';
import { stats } from './stats';
import { browserOf, deviceOf, isBrowser } from './visitor';

export { Room } from './room';
export { Stats } from './stats';

const STATUS: Partial<Record<ErrorCode, number>> = {
  bad_name: 400, bad_request: 400, rate_limited: 429, not_human: 403, room_not_found: 404,
  name_taken: 409, room_full: 409, game_started: 409,
};

const json = (body: unknown, status = 200) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
const error = (code: ErrorCode, message: string, status = STATUS[code] ?? 500) =>
  json({ error: code, message } satisfies ApiError, status);

function newCode(): string {
  // The alphabet has exactly 32 characters, so masking 5 bits is unbiased.
  const bytes = crypto.getRandomValues(new Uint8Array(CODE_LENGTH));
  return [...bytes].map((b) => CODE_ALPHABET[b & 31]).join('');
}

/** One IPv6 household usually owns a whole /64, so limit by that prefix. */
export function clientKey(request: Request): string {
  const ip = request.headers.get('cf-connecting-ip') ?? 'local';
  if (!ip.includes(':')) return ip;
  const [head = '', tail] = ip.split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail === undefined ? [] : tail.split(':').filter(Boolean);
  const full = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return full.slice(0, 4).map((h) => h.toLowerCase().replace(/^0+(?=.)/, '')).join(':');
}

/** Reads a small JSON body. Stops at the limit instead of loading whatever is sent. Null if it is no JSON object. */
async function readBody<T>(request: Request, limit = 8192): Promise<Partial<T> | null> {
  if (!request.body) return null;
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of request.body as ReadableStream<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  try {
    const value: unknown = JSON.parse(text + decoder.decode());
    return typeof value === 'object' ? (value as Partial<T> | null) : null;
  } catch {
    return null;
  }
}

const notHuman = () => error('not_human', 'The human check did not go through. Try again, or reload the page if you cannot see it.');
const tooFast = () => error('rate_limited', 'Too many attempts. Wait a minute and try again.');

/**
 * Paths that match no file. Screens like /j/ABC234 all get the one page. A missing file must be a
 * real 404: right after a deploy a script can be briefly unavailable, and browsers would keep the
 * page's HTML in its place for a year.
 */
function page(request: Request, env: Env, url: URL): Promise<Response> | Response {
  if (/\.\w+$/.test(url.pathname)) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return env.ASSETS.fetch(new Request(new URL('/', url), { method: request.method, headers: request.headers }));
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const key = clientKey(request);
    const ua = request.headers.get('user-agent') ?? '';

    if (url.pathname === '/api/rooms') {
      if (request.method !== 'POST') return error('bad_request', 'Use POST.', 405);
      if (!(await env.CREATE_LIMITER.limit({ key })).success) return tooFast();
      const body = await readBody<CreateRoomRequest>(request);
      if (!(await isHuman(request, env, body?.human, 'host'))) return notHuman();
      for (let attempt = 0; attempt < 5; attempt++) {
        const code = newCode();
        const hostToken = await env.ROOMS.get(env.ROOMS.idFromName(code)).create(code, isBrowser(ua));
        if (hostToken) return json({ code, hostToken } satisfies CreateRoomResponse, 201);
      }
      return error('server_error', 'Could not open a room. Try again.', 503);
    }

    if (url.pathname === '/api/visit' && request.method === 'POST') {
      // Always the same answer: a page has no use for the outcome.
      if (isBrowser(ua) && (await env.STATS_LIMITER.limit({ key })).success) {
        const { country = null, city = null } = (request.cf ?? {}) as { country?: string | null; city?: string | null };
        const touch = url.searchParams.get('touch') === '1';
        await stats(env).visit({ ip: key, ua, country, city, device: deviceOf(ua, touch), browser: browserOf(ua) });
      }
      return new Response(null, { status: 204 });
    }
    if (url.pathname === '/api/stats' && request.method === 'GET') {
      if (!(await env.STATS_LIMITER.limit({ key })).success) return tooFast();
      return json(await stats(env).read());
    }

    const match = /^\/api\/rooms\/([^/]+)\/(join|ws)$/.exec(url.pathname);
    if (!match) return url.pathname.startsWith('/api/') ? error('bad_request', 'Not found.', 404) : page(request, env, url);
    const code = match[1]!.toUpperCase();
    const known = code.length === CODE_LENGTH && [...code].every((c) => CODE_ALPHABET.includes(c));

    if (match[2] === 'join') {
      if (request.method !== 'POST') return error('bad_request', 'Use POST.', 405);
      if (!(await env.JOIN_LIMITER.limit({ key })).success) return tooFast();
      if (!known) return error('room_not_found', 'No game has that code. Check it with your host.');
      const body = await readBody<JoinRequest>(request);
      if (!body) return error('bad_request', 'That request could not be read.');
      if (!(await isHuman(request, env, body.human, 'join'))) return notHuman();
      const result = await env.ROOMS.get(env.ROOMS.idFromName(code)).join(body.name);
      return result.ok ? json(result.value, 201) : error(result.code, result.message);
    }

    if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') {
      return error('bad_request', 'Expected a WebSocket.', 426);
    }
    if (!(await env.CONNECT_LIMITER.limit({ key })).success) return tooFast();
    if (!known) return error('room_not_found', 'No game has that code.');
    return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
  },
} satisfies ExportedHandler<Env>;
