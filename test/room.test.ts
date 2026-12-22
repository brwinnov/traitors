import { evictDurableObject, runDurableObjectAlarm, runInDurableObject, SELF } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { CLOSE, CLOSE_FLOODING, CODE_ALPHABET, type ClientState, type Intent, type ServerEvent } from '../shared/protocol';
import type { GameState } from '../worker/engine';
import { clientKey } from '../worker/index';

let ipSeq = 0;
const freshIp = () => `10.0.${++ipSeq >> 8}.${ipSeq & 255}`;

const post = (path: string, body?: unknown, ip = freshIp()) =>
  SELF.fetch(`https://x${path}`, {
    method: 'POST', headers: { 'cf-connecting-ip': ip }, body: body === undefined ? undefined : JSON.stringify(body),
  });

class Client {
  state!: ClientState;
  states = 0;
  closed: number | null = null;
  private seq = 0;
  private replies = new Map<number, ServerEvent>();
  private constructor(readonly ws: WebSocket) {}

  static async open(code: string, token: string | null) {
    const res = await SELF.fetch(`https://x/api/rooms/${code}/ws?${token === null ? 'tv=1' : `token=${token}`}`, {
      headers: { upgrade: 'websocket', 'cf-connecting-ip': freshIp() },
    });
    const c = new Client(res.webSocket!);
    c.ws.addEventListener('message', (e) => {
      const event = JSON.parse(e.data as string) as ServerEvent;
      if (event.t === 'state') {
        c.state = event.state;
        c.states++;
      } else if (event.id !== null) c.replies.set(event.id, event);
    });
    c.ws.addEventListener('close', (e) => void (c.closed = e.code));
    c.ws.accept();
    await until(() => c.state !== undefined || c.closed !== null);
    return c;
  }
  async send(intent: Intent) {
    const id = ++this.seq;
    this.ws.send(JSON.stringify({ id, intent }));
    await until(() => this.replies.has(id));
    return this.replies.get(id)!;
  }
}

async function until(ok: () => boolean) {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error('timed out');
}

async function room(players = 0) {
  const { code, hostToken } = await (await post('/api/rooms')).json<{ code: string; hostToken: string }>();
  const seats: { playerId: string; playerToken: string }[] = [];
  for (let i = 1; i <= players; i++) {
    seats.push(await (await post(`/api/rooms/${code}/join`, { name: `P${i}` })).json());
  }
  const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
  return { code, hostToken, seats, stub };
}

describe('HTTP', () => {
  it('creates rooms with well-formed codes and tokens', async () => {
    const { code, hostToken } = await room();
    expect(code).toHaveLength(6);
    expect([...code].every((c) => CODE_ALPHABET.includes(c))).toBe(true);
    expect(hostToken).toMatch(/^[0-9a-f]{32}$/);
  });
  it('explains why a join failed', async () => {
    const { code } = await room(1);
    const attempt = async (c: string, body: unknown) => {
      const r = await post(`/api/rooms/${c}/join`, body);
      return [r.status, (await r.json<{ error?: string }>()).error];
    };
    expect(await attempt(code.toLowerCase(), { name: 'Casey' })).toEqual([201, undefined]);
    expect(await attempt(code, { name: 'p1' })).toEqual([409, 'name_taken']);
    expect(await attempt(code, { name: '<img>' })).toEqual([400, 'bad_name']);
    expect(await attempt(code, null)).toEqual([400, 'bad_request']);
    expect(await attempt('ZZZZZZ', { name: 'Dana' })).toEqual([404, 'room_not_found']);
    expect(await attempt('nope', { name: 'Dana' })).toEqual([404, 'room_not_found']);
  });
  it('limits room creation per address', async () => {
    const ip = freshIp();
    const codes = [];
    for (let i = 0; i < 7; i++) codes.push((await post('/api/rooms', undefined, ip)).status);
    expect(codes).toContain(429);
    expect((await post('/api/rooms')).status).toBe(201);
  });
  it('groups IPv6 addresses by /64', () => {
    const key = (ip: string) => clientKey(new Request('https://x', { headers: { 'cf-connecting-ip': ip } }));
    expect(key('2001:db8:1:2:aaaa::1')).toBe(key('2001:0db8:1:2:bbbb:cccc:dddd:eeee'));
    expect(key('2001:db8::1')).toBe('2001:db8:0:0');
    expect(key('2001:db8:1:3::1')).not.toBe(key('2001:db8:1:2::1'));
  });
});

describe('sockets', () => {
  it('refuses oversized and malformed bodies', async () => {
    const { code } = await (await post('/api/rooms')).json<{ code: string }>();
    for (const body of [{ name: 'Ann', pad: 'x'.repeat(10_000) }, 'text', null, 7]) {
      expect((await post(`/api/rooms/${code}/join`, body)).status, JSON.stringify(body)?.slice(0, 20)).toBe(400);
    }
    expect((await post(`/api/rooms/${code}/join`, { name: 'Zoé 🦊' })).status).toBe(201);
  });

  it('hangs up on a connection that floods', async () => {
    const { code, hostToken } = await (await post('/api/rooms')).json<{ code: string; hostToken: string }>();
    const host = await Client.open(code, hostToken);
    for (let i = 0; i < 220; i++) host.ws.send('{}');
    await until(() => host.closed !== null);
    expect(host.closed).toBe(CLOSE_FLOODING);
    expect((await Client.open(code, hostToken)).state.code).toBe(code);
  });

  it('stops logging announcements at some point', async () => {
    const { code, hostToken } = await (await post('/api/rooms')).json<{ code: string; hostToken: string }>();
    const host = await Client.open(code, hostToken);
    await runInDurableObject(env.ROOMS.get(env.ROOMS.idFromName(code)), (room) => {
      const { game } = room as unknown as { game: GameState };
      game.log = Array.from({ length: 600 }, (_, id) => ({ id, at: 0, round: 0, kind: 'announce', text: 'x' }));
    });
    expect(await host.send({ t: 'host.announce', text: 'one more' })).toMatchObject({ t: 'error', code: 'rate_limited' });
    expect(await host.send({ t: 'host.settings', patch: {} })).toMatchObject({ t: 'ack' });
  });

  it('lets a TV watch only while the host allows it', async () => {
    const { code, hostToken } = await (await post('/api/rooms')).json<{ code: string; hostToken: string }>();
    const host = await Client.open(code, hostToken);
    expect((await Client.open(code, null)).closed).toBe(CLOSE.TV_OFF);
    await host.send({ t: 'host.tv', on: true });
    const tv = await Client.open(code, null);
    expect(tv.state).toMatchObject({ code, tv: true, you: null, host: null });
    await until(() => host.state.host!.tvs === 1);
    expect(await tv.send({ t: 'host.start' })).toMatchObject({ t: 'error', code: 'not_allowed' });
    for (let i = 0; i < 4; i++) await Client.open(code, null);
    await until(() => host.state.host!.tvs === 3);
    expect(host.state.host!.tvs).toBe(3);
    const last = await Client.open(code, null);
    await host.send({ t: 'host.tv', on: false });
    await until(() => last.closed !== null);
    expect(last.closed).toBe(CLOSE.TV_OFF);
    expect((await Client.open('ZZZZZZ', null)).closed).toBe(CLOSE.ROOM_GONE);
  });

  it('closes the room for everyone, but only for the host', async () => {
    const { code, hostToken, seats, stub } = await room(1);
    const host = await Client.open(code, hostToken);
    await host.send({ t: 'host.tv', on: true });
    const tv = await Client.open(code, null);
    const p = await Client.open(code, seats[0]!.playerToken);
    for (const c of [p, tv]) expect(await c.send({ t: 'host.close' })).toMatchObject({ t: 'error', code: 'not_allowed' });
    expect(await host.send({ t: 'host.close' })).toMatchObject({ t: 'ack' });
    await until(() => [host, p, tv].every((c) => c.closed !== null));
    expect([host, p, tv].map((c) => c.closed)).toEqual([CLOSE.CLOSED, CLOSE.CLOSED, CLOSE.CLOSED]);
    for (const token of [hostToken, seats[0]!.playerToken, null]) expect((await Client.open(code, token)).closed).toBe(CLOSE.ROOM_GONE);
    expect((await post(`/api/rooms/${code}/join`, { name: 'Late' })).status).toBe(404);
    await runInDurableObject(stub, async (_, ctx) => {
      expect([...ctx.storage.kv.list()]).toEqual([]);
      expect(await ctx.storage.getAlarm()).toBe(null);
    });
  });

  it('turns away bad tokens and unknown rooms with a readable reason', async () => {
    const { code } = await room();
    expect((await Client.open(code, 'nope')).closed).toBe(CLOSE.BAD_TOKEN);
    expect((await Client.open(code, 'constructor')).closed).toBe(CLOSE.BAD_TOKEN);
    expect((await Client.open('ZZZZZZ', 'nope')).closed).toBe(CLOSE.ROOM_GONE);
  });
  it('gives the seat to the newest tab', async () => {
    const { code, seats } = await room(1);
    const first = await Client.open(code, seats[0]!.playerToken);
    const second = await Client.open(code, seats[0]!.playerToken);
    await until(() => first.closed !== null);
    expect(first.closed).toBe(CLOSE.REPLACED);
    expect(second.state.players[0]!.connected).toBe(true);
  });
  it('shows who is connected', async () => {
    const { code, hostToken, seats } = await room(1);
    const host = await Client.open(code, hostToken);
    expect(host.state.players[0]!.connected).toBe(false);
    const p = await Client.open(code, seats[0]!.playerToken);
    await until(() => host.state.players[0]!.connected);
    p.ws.close(1000);
    await until(() => !host.state.players[0]!.connected);
  });
  it('invalidates the token of a kicked player', async () => {
    const { code, hostToken, seats } = await room(2);
    const host = await Client.open(code, hostToken);
    const p = await Client.open(code, seats[0]!.playerToken);
    await host.send({ t: 'host.kick', playerId: seats[0]!.playerId });
    await until(() => p.closed !== null);
    expect(p.closed).toBe(CLOSE.KICKED);
    expect((await Client.open(code, seats[0]!.playerToken)).closed).toBe(CLOSE.BAD_TOKEN);
  });
  it('lets a player leave a running game for good', async () => {
    const { code, hostToken, seats } = await room(8);
    const host = await Client.open(code, hostToken);
    const p = await Client.open(code, seats[0]!.playerToken);
    await host.send({ t: 'host.start' });
    p.ws.send(JSON.stringify({ id: 1, intent: { t: 'player.leave' } }));
    await until(() => p.closed !== null && host.state.players[0]!.left);
    expect(p.closed).toBe(CLOSE.LEFT);
    expect(host.state.players[0]).toMatchObject({ alive: false, out: { how: 'left' } });
    expect((await Client.open(code, seats[0]!.playerToken)).closed).toBe(CLOSE.BAD_TOKEN);
  });
  it('survives garbage and never sends tokens', async () => {
    const { code, hostToken, seats } = await room(1);
    const host = await Client.open(code, hostToken);
    for (const junk of ['', '{', 'null', '[]', '{"id":1}', '{"id":1,"intent":{"t":5}}', 'x'.repeat(5000)]) host.ws.send(junk);
    expect(await host.send({ t: 'nope' } as never)).toMatchObject({ t: 'error', code: 'not_allowed' });
    expect(await host.send({ t: 'host.pause' })).toMatchObject({ t: 'error', code: 'wrong_phase' });
    const text = JSON.stringify(host.state);
    expect(text).not.toContain(hostToken);
    expect(text).not.toContain(seats[0]!.playerToken);
  });
});

describe('durability', () => {
  it('keeps the game, the seats and the open sockets through hibernation', async () => {
    const { code, hostToken, seats, stub } = await room(6);
    const host = await Client.open(code, hostToken);
    const p1 = await Client.open(code, seats[0]!.playerToken);
    expect(await host.send({ t: 'host.start' })).toMatchObject({ t: 'ack' });
    const role = p1.state.you!.role;

    await evictDurableObject(stub);

    expect(await p1.send({ t: 'player.seen' })).toMatchObject({ t: 'ack' });
    await until(() => host.state.host!.seen.length === 1);
    expect(p1.state.you).toMatchObject({ role, seen: true });
    // And a full reconnect gets the same seat back.
    const again = await Client.open(code, seats[0]!.playerToken);
    expect(again.state.you).toMatchObject({ id: seats[0]!.playerId, role, seen: true });
  });

  const rewind = (stub: DurableObjectStub<import('../worker/room').Room>, edit: (s: GameState) => void) =>
    runInDurableObject(stub, (instance) => edit((instance as unknown as { game: GameState }).game));

  it('moves the phase on from the alarm, with nobody connected', async () => {
    const { code, hostToken, stub } = await room(6);
    const host = await Client.open(code, hostToken);
    await host.send({ t: 'host.start' });
    host.ws.close(1000);
    await rewind(stub, (s) => (s.timer!.endsAt = Date.now() - 1));
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    await runInDurableObject(stub, async (_, ctx) => {
      const game = ctx.storage.kv.get<GameState>('game')!;
      expect(game.phase).toBe('DAY_DISCUSSION');
      expect(await ctx.storage.getAlarm()).toBe(game.timer!.endsAt);
    });
  });
  it('refuses a vote that arrives after the deadline but before the alarm', async () => {
    const { code, hostToken, seats, stub } = await room(6);
    const host = await Client.open(code, hostToken);
    await host.send({ t: 'host.start' });
    await host.send({ t: 'host.advance', from: 'ROLE_REVEAL' });
    await host.send({ t: 'host.advance', from: 'DAY_DISCUSSION' });
    const p1 = await Client.open(code, seats[0]!.playerToken);
    await rewind(stub, (s) => (s.timer!.endsAt = Date.now() - 1));
    expect(await p1.send({ t: 'vote.cast', targetId: seats[1]!.playerId })).toMatchObject({ t: 'error', code: 'wrong_phase' });
    expect(p1.state.phase).toBe('BANISH_REVEAL');
  });
  it('deletes a room after 24 idle hours, and not before', async () => {
    const { code, seats, stub } = await room(1);
    await runDurableObjectAlarm(stub);
    const p = await Client.open(code, seats[0]!.playerToken);
    expect(p.closed).toBe(null);
    await runInDurableObject(stub, (_, ctx) => ctx.storage.kv.put('active', Date.now() - 24 * 3_600_000 - 1));
    await runDurableObjectAlarm(stub);
    await until(() => p.closed !== null);
    expect(p.closed).toBe(CLOSE.ROOM_GONE);
    expect((await post(`/api/rooms/${code}/join`, { name: 'Late' })).status).toBe(404);
    await runInDurableObject(stub, async (_, ctx) => {
      expect([...ctx.storage.kv.list()]).toEqual([]);
      expect(await ctx.storage.getAlarm()).toBe(null);
    });
  });
  it('does not wake Faithful clients when a Traitor acts', async () => {
    const { code, hostToken, seats } = await room(6);
    const host = await Client.open(code, hostToken);
    const players = await Promise.all(seats.map((s) => Client.open(code, s.playerToken)));
    await host.send({ t: 'host.start' });
    for (const from of ['ROLE_REVEAL', 'DAY_DISCUSSION', 'VOTE', 'BANISH_REVEAL'] as const) await host.send({ t: 'host.advance', from });
    await until(() => players.every((p) => p.state.phase === 'NIGHT'));
    const traitor = players.find((p) => p.state.you!.traitor)!;
    const faithful = players.filter((p) => !p.state.you!.traitor);
    const before = faithful.map((p) => p.states);
    await traitor.send({ t: 'night.choose', targetId: traitor.state.you!.traitor!.night!.eligible[0]! });
    await until(() => Object.keys(host.state.host!.night!.choices).length === 1);
    expect(faithful.map((p) => p.states)).toEqual(before);
  });
});
