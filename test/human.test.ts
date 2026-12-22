import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker/index';
import { isHuman } from '../worker/human';

const locked: Env = { ...env, TURNSTILE_SITE_KEY: 'site', TURNSTILE_SECRET: 's3cret', SMOKE_KEY: 'smoke' };
const request = (headers = {}) => new Request('https://castle.test/api/rooms', { headers });
const answers = (reply: unknown) => vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
  if (reply instanceof Error) throw reply;
  return Response.json(reply);
});
afterEach(() => void vi.restoreAllMocks());

describe('the human check', () => {
  it('is off until a secret is set', async () => {
    expect(await isHuman(request(), env, undefined, 'host')).toBe(true);
    expect(await isHuman(request(), { ...locked, TURNSTILE_SITE_KEY: '' }, undefined, 'host')).toBe(true);
  });
  it('accepts a good token for this site and this action only', async () => {
    const asked = answers({ success: true, hostname: 'castle.test', action: 'host' });
    expect(await isHuman(request(), locked, 'tok', 'host')).toBe(true);
    expect(JSON.parse(asked.mock.calls[0]![1]!.body as string)).toEqual({ secret: 's3cret', response: 'tok' });
    expect(await isHuman(request(), locked, 'tok', 'join')).toBe(false);
    answers({ success: true, hostname: 'elsewhere.test', action: 'host' });
    expect(await isHuman(request(), locked, 'tok', 'host')).toBe(false);
  });
  it('refuses missing, oversized, fake and reused tokens', async () => {
    const asked = answers({ success: false, 'error-codes': ['timeout-or-duplicate'] });
    for (const t of [undefined, null, '', 5, {}, 'x'.repeat(2049)]) expect(await isHuman(request(), locked, t, 'host')).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    expect(await isHuman(request(), locked, 'used', 'host')).toBe(false);
  });
  it('lets people in when Turnstile is broken', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const reply of [new Error('down'), { success: false, 'error-codes': ['internal-error'] }, { success: false, 'error-codes': ['invalid-input-secret'] }]) {
      answers(reply);
      expect(await isHuman(request(), locked, 'tok', 'host')).toBe(true);
    }
  });
  it('lets the deploy check through with its key only', async () => {
    expect(await isHuman(request({ 'x-smoke-key': 'smoke' }), locked, undefined, 'host')).toBe(true);
    expect(await isHuman(request({ 'x-smoke-key': 'wrong' }), locked, undefined, 'host')).toBe(false);
    expect(await isHuman(request({ 'x-smoke-key': '' }), { ...locked, SMOKE_KEY: '' }, undefined, 'host')).toBe(false);
  });
  it('guards both hosting and joining', async () => {
    for (const path of ['/api/rooms', '/api/rooms/ABC234/join']) {
      const req = new Request(`https://castle.test${path}`, { method: 'POST', body: '{"name":"Ann"}', headers: { 'cf-connecting-ip': '192.0.2.77' } });
      const res = await worker.fetch(req as never, locked);
      expect([res.status, (await res.json<{ error: string }>()).error]).toEqual([403, 'not_human']);
    }
  });
});
