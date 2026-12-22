import { runDurableObjectAlarm, runInDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { StatsView } from '../shared/stats';
import { browserOf, deviceOf, isBrowser } from '../worker/visitor';

const UA = {
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
  iphoneInApp: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  android: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/27.0 Chrome/125.0.0.0 Mobile Safari/537.36',
  tablet: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  windowsEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  mac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
  firefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
};

const visit = (ip: string, ua: string, cf?: object, touch = 0) =>
  SELF.fetch(`https://x/api/visit?touch=${touch}`, { method: 'POST', headers: { 'cf-connecting-ip': ip, 'user-agent': ua }, cf } as RequestInit);
const read = async () => (await SELF.fetch('https://x/api/stats')).json<StatsView>();

describe('labels', () => {
  it('names devices and browsers', () => {
    const label = (ua: string, touch = false) => [deviceOf(ua, touch), browserOf(ua)];
    expect(label(UA.iphone)).toEqual(['iPhone', 'Safari']);
    expect(label(UA.iphoneChrome)).toEqual(['iPhone', 'Chrome']);
    expect(label(UA.iphoneInApp)).toEqual(['iPhone', 'Inside another app']);
    expect(label(UA.android)).toEqual(['Android phone', 'Chrome']);
    expect(label(UA.samsung)).toEqual(['Android phone', 'Samsung Internet']);
    expect(label(UA.tablet)).toEqual(['Android tablet', 'Chrome']);
    expect(label(UA.windowsEdge)).toEqual(['Windows PC', 'Edge']);
    expect(label(UA.mac)).toEqual(['Mac', 'Safari']);
    expect(label(UA.mac, true)).toEqual(['iPad', 'Safari']);
    expect(label(UA.firefox)).toEqual(['Linux PC', 'Firefox']);
  });
  it('ignores bots, link previews and scripts', () => {
    for (const ua of ['', 'node', 'curl/8', 'WhatsApp/2.24 A', 'Mozilla/5.0 (compatible; Discordbot/2.0; +https://discordapp.com)', 'Mozilla/5.0 (compatible; Googlebot/2.1)']) {
      expect(isBrowser(ua), ua).toBe(false);
    }
    expect(Object.values(UA).every(isBrowser)).toBe(true);
  });
});

describe('counting', () => {
  it('counts each visitor once a day, keeps totals only, and forgets the hashes at night', async () => {
    const cork = { country: 'IE', city: 'Cork' };
    await visit('198.51.100.7', UA.iphone, cork);
    await visit('198.51.100.7', UA.iphone, cork);
    await visit('198.51.100.7', UA.mac, cork); // same home, another device
    await visit('203.0.113.9', UA.android, { country: 'US', city: 'Cork' });
    await visit('203.0.113.10', 'curl/8', cork);
    await visit('203.0.113.11', UA.windowsEdge, {}); // location unknown

    const s = await read();
    expect(s).toMatchObject({ visitors: 4, today: 4 });
    expect(s.days).toHaveLength(14);
    expect(s.days.at(-1)!.count).toBe(4);
    expect(s.countries).toEqual([{ key: 'IE', count: 2 }, { key: '', count: 1 }, { key: 'US', count: 1 }]);
    expect(s.cities).toEqual([{ key: 'Cork', country: 'IE', count: 2 }, { key: 'Cork', country: 'US', count: 1 }]);
    expect(s.devices.map((d) => d.key).sort()).toEqual(['Android phone', 'Mac', 'Windows PC', 'iPhone']);

    const stub = env.STATS.get(env.STATS.idFromName('site'));
    const dump = () => runInDurableObject(stub, (_, ctx) => JSON.stringify([
      ctx.storage.sql.exec('SELECT * FROM counts').toArray(), ctx.storage.sql.exec('SELECT * FROM seen').toArray(), ctx.storage.kv.get('salt') ?? null,
    ]));
    expect(await dump()).not.toContain('198.51.100');
    expect(await dump()).not.toContain('Mozilla');
    await runDurableObjectAlarm(stub);
    expect(await dump()).toMatch(/,\[\],null\]$/);
    expect((await read()).visitors).toBe(4);
  });

  it('counts games started from a browser, but not scripted ones', async () => {
    const before = await read();
    for (const [ua, ip] of [[UA.mac, '192.0.2.1'], ['node', '192.0.2.2']] as const) {
      const headers = { 'cf-connecting-ip': ip, 'user-agent': ua };
      const { code, hostToken } = await (await SELF.fetch('https://x/api/rooms', { method: 'POST', headers })).json<{ code: string; hostToken: string }>();
      for (const name of ['Ann', 'Bob', 'Cat', 'Dan']) {
        await SELF.fetch(`https://x/api/rooms/${code}/join`, { method: 'POST', headers, body: JSON.stringify({ name }) });
      }
      const ws = (await SELF.fetch(`https://x/api/rooms/${code}/ws?token=${hostToken}`, { headers: { ...headers, upgrade: 'websocket' } })).webSocket!;
      const acked = new Promise<void>((done) => ws.addEventListener('message', (e) => void (String(e.data).includes('"ack"') && done())));
      ws.accept();
      ws.send(JSON.stringify({ id: 1, intent: { t: 'host.start', allowSmall: true } }));
      await acked;
    }
    await new Promise((r) => setTimeout(r, 100));
    const after = await read();
    expect([after.games - before.games, after.players - before.players]).toEqual([1, 4]);
  });
});
