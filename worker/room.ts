import { DurableObject } from 'cloudflare:workers';
import {
  CLOSE, CLOSE_FLOODING, PING, PONG,
  type ClientMessage, type ClientState, type ErrorCode, type JoinResponse, type ServerEvent,
} from '../shared/protocol';
import {
  GameError, addPlayer, createGame, reduce, tick, timerDue, type Actor, type Ctx, type GameState,
} from './engine';
import { project, type Presence } from './projection';
import { stats } from './stats';

const ROOM_TTL_MS = 24 * 60 * 60_000;
const MAX_MESSAGE_CHARS = 4096;
const MAX_MESSAGES_PER_10S = 60;
/** Past this, a connection is not a hasty player but a script. */
const FLOOD_PER_10S = 200;
const MAX_TVS = 3;

/** Kept apart from GameState so that no projection bug can ever reach a token. */
interface Auth {
  hostToken: string;
  /** token -> player id */
  players: Record<string, string>;
}

interface Attachment {
  actor: Actor;
}

export type JoinResult = { ok: true; value: JoinResponse } | { ok: false; code: ErrorCode; message: string };

export function randomToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function context(): Ctx {
  return {
    now: Date.now(),
    rng: () => crypto.getRandomValues(new Uint32Array(1))[0]! / 2 ** 32,
    newId: () => randomToken().slice(0, 12),
  };
}

const tagOf = (actor: Actor) => (actor.kind === 'player' ? `player:${actor.id}` : actor.kind);
const isOpen = (ws: WebSocket) => ws.readyState === WebSocket.OPEN;

/**
 * One room, one Durable Object. Memory is only a cache: after hibernation the
 * constructor reloads the game, and sockets carry their identity as an attachment.
 */
export class Room extends DurableObject<Env> {
  private game: GameState | null;
  private auth: Auth | null;
  /** Last payload per socket, so unchanged views are not resent (traffic at night would hint at Traitor activity). */
  private lastSent = new WeakMap<WebSocket, string>();
  private traffic = new WeakMap<WebSocket, { since: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.game = ctx.storage.kv.get<GameState>('game') ?? null;
    this.auth = ctx.storage.kv.get<Auth>('auth') ?? null;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair(PING, PONG));
  }

  /* ------------------------------------------------- called by the Worker */

  /** Returns the host token, or null if this code is already in use. `counted` games show up in the site stats. */
  async create(code: string, counted = false): Promise<string | null> {
    if (this.game) return null;
    this.auth = { hostToken: randomToken(), players: {} };
    this.ctx.storage.kv.put('auth', this.auth);
    this.ctx.storage.kv.put('counted', counted);
    await this.commit(createGame(code));
    return this.auth.hostToken;
  }

  async join(name: unknown): Promise<JoinResult> {
    if (!this.game || !this.auth) {
      return { ok: false, code: 'room_not_found', message: 'No game has that code. Check it with your host.' };
    }
    try {
      const { state, playerId } = addPlayer(this.game, name, context());
      const playerToken = randomToken();
      this.auth.players[playerToken] = playerId;
      this.ctx.storage.kv.put('auth', this.auth);
      await this.commit(state);
      return { ok: true, value: { playerId, playerToken } };
    } catch (e) {
      if (e instanceof GameError) return { ok: false, code: e.code, message: e.message };
      throw e;
    }
  }

  /** WebSocket upgrades only. */
  override async fetch(request: Request): Promise<Response> {
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    const params = new URL(request.url).searchParams;
    const wantsTv = params.has('tv');
    const actor: Actor | null = wantsTv ? (this.game?.tv ? { kind: 'tv' } : null) : this.authenticate(params.get('token'));

    // Browsers cannot read the status of a refused upgrade, so accept and close with a reason instead.
    if (!actor) {
      server.accept();
      if (this.game && wantsTv) server.close(CLOSE.TV_OFF, 'the TV screen is off');
      else if (this.game) server.close(CLOSE.BAD_TOKEN, 'bad token');
      else server.close(CLOSE.ROOM_GONE, 'room not found');
      return new Response(null, { status: 101, webSocket: client });
    }

    const tag = tagOf(actor);
    const others = this.ctx.getWebSockets(tag);
    for (const old of actor.kind === 'tv' ? others.slice(MAX_TVS - 1) : others) old.close(CLOSE.REPLACED, 'opened elsewhere');
    this.ctx.acceptWebSocket(server, [tag]);
    server.serializeAttachment({ actor } satisfies Attachment);

    this.catchUp();
    await this.commit(this.game!);
    return new Response(null, { status: 101, webSocket: client });
  }

  /* ------------------------------------------------------ socket handlers */

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    if (!isOpen(ws) || !this.game) return;
    let id: number | null = null;
    try {
      const recent = this.countMessage(ws);
      if (recent > FLOOD_PER_10S) return ws.close(CLOSE_FLOODING, 'too many messages');
      if (recent > MAX_MESSAGES_PER_10S) throw new GameError('rate_limited', 'Slow down a little.');
      const message = parseMessage(data);
      id = message.id;
      const { actor } = ws.deserializeAttachment() as Attachment;
      if (message.intent.t === 'host.close') {
        if (actor.kind !== 'host') throw new GameError('not_allowed', 'Only the host can do that.');
        this.send(ws, { t: 'ack', id });
        return await this.destroy(CLOSE.CLOSED, 'closed by the host');
      }
      // The clock goes first: a vote that arrives after the deadline is too late, even if the alarm is not in yet.
      const advanced = this.catchUp();
      let next: GameState;
      try {
        next = reduce(this.game, actor, message.intent, context());
      } catch (e) {
        if (advanced) await this.commit(this.game);
        throw e;
      }
      this.dropRemovedPlayers(next, message.intent.t === 'player.leave' ? CLOSE.LEFT : CLOSE.KICKED);
      if (!next.tv) for (const tv of this.ctx.getWebSockets('tv')) tv.close(CLOSE.TV_OFF, 'the TV screen is off');
      await this.commit(next);
      this.send(ws, { t: 'ack', id });
      if (message.intent.t === 'host.start' && this.ctx.storage.kv.get('counted')) {
        this.ctx.waitUntil(stats(this.env).gameStarted(next.players.length).catch((e) => console.error('stats failed', e)));
      }
    } catch (e) {
      if (!(e instanceof GameError)) console.error('intent failed', e);
      const known = e instanceof GameError ? e : new GameError('server_error', 'Something went wrong. Try again.');
      this.send(ws, { t: 'error', id, code: known.code, message: known.message });
    }
  }

  override async webSocketClose(ws: WebSocket, code: number): Promise<void> {
    // 1005 and 1006 only describe a close; they cannot be sent back.
    if (ws.readyState !== WebSocket.CLOSED) ws.close(code === 1005 || code === 1006 ? 1000 : code);
    this.broadcast(ws);
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    this.broadcast(ws);
  }

  /* -------------------------------------------------------------- alarms */

  /** One alarm serves two purposes: the phase timer, and clearing out abandoned rooms. */
  override async alarm(): Promise<void> {
    if (!this.game) return;
    if (this.catchUp()) return this.commit(this.game, false);
    if (Date.now() >= this.lastActive() + ROOM_TTL_MS) return this.destroy(CLOSE.ROOM_GONE, 'room expired');
    await this.schedule();
  }

  /** Sends everyone away and forgets the game. */
  private async destroy(code: number, reason: string): Promise<void> {
    for (const ws of this.ctx.getWebSockets()) ws.close(code, reason);
    this.game = null;
    this.auth = null;
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
  }

  private lastActive(): number {
    return this.ctx.storage.kv.get<number>('active') ?? 0;
  }

  private async schedule(): Promise<void> {
    const timer = this.game?.timer;
    const expiry = this.lastActive() + ROOM_TTL_MS;
    const next = timer && timer.pausedMs === null ? Math.min(timer.endsAt, expiry) : expiry;
    await this.ctx.storage.setAlarm(next);
  }

  /* ------------------------------------------------------------ internals */

  /** Applies any phase change the clock already owes us. */
  private catchUp(): boolean {
    let changed = false;
    while (this.game && timerDue(this.game, Date.now())) {
      this.game = tick(this.game, context());
      changed = true;
    }
    return changed;
  }

  private async commit(next: GameState, activity = true): Promise<void> {
    this.game = next;
    this.ctx.storage.kv.put('game', next);
    if (activity) this.ctx.storage.kv.put('active', Date.now());
    await this.schedule();
    this.broadcast();
  }

  private authenticate(token: string | null): Actor | null {
    if (!this.auth || !token) return null;
    if (token === this.auth.hostToken) return { kind: 'host' };
    const id = Object.hasOwn(this.auth.players, token) ? this.auth.players[token] : undefined;
    return id ? { kind: 'player', id } : null;
  }

  private dropRemovedPlayers(next: GameState, code: number) {
    const auth = this.auth!;
    for (const [token, id] of Object.entries(auth.players)) {
      if (next.players.some((p) => p.id === id && !p.left)) continue;
      delete auth.players[token];
      this.ctx.storage.kv.put('auth', auth);
      for (const ws of this.ctx.getWebSockets(`player:${id}`)) ws.close(code, 'no longer in the room');
    }
  }

  /** How many messages this connection sent in the current 10 seconds. */
  private countMessage(ws: WebSocket): number {
    const now = Date.now();
    const t = this.traffic.get(ws);
    if (!t || now - t.since > 10_000) {
      this.traffic.set(ws, { since: now, count: 1 });
      return 1;
    }
    return ++t.count;
  }

  private send(ws: WebSocket, event: ServerEvent) {
    if (!isOpen(ws)) return;
    try {
      ws.send(JSON.stringify(event));
    } catch {
      // The socket died between the check and the send. Its close event will follow.
    }
  }

  private broadcast(leaving?: WebSocket) {
    if (!this.game) return;
    const sockets = this.ctx.getWebSockets().filter((ws) => ws !== leaving && isOpen(ws));
    const actors = new Map(sockets.map((ws) => [ws, (ws.deserializeAttachment() as Attachment).actor]));
    const presence: Presence = { players: new Set(), host: false, tvs: 0 };
    for (const actor of actors.values()) {
      if (actor.kind === 'host') presence.host = true;
      else if (actor.kind === 'tv') presence.tvs++;
      else presence.players.add(actor.id);
    }
    const now = Date.now();
    for (const [ws, actor] of actors) {
      const state: ClientState = project(this.game, actor, presence, now);
      const fingerprint = JSON.stringify({ ...state, serverNow: 0 });
      if (this.lastSent.get(ws) === fingerprint) continue;
      this.lastSent.set(ws, fingerprint);
      this.send(ws, { t: 'state', state });
    }
  }
}

function parseMessage(data: string | ArrayBuffer): ClientMessage {
  const bad = () => new GameError('bad_request', 'That message could not be read.');
  if (typeof data !== 'string' || data.length > MAX_MESSAGE_CHARS) throw bad();
  let m: unknown;
  try {
    m = JSON.parse(data);
  } catch {
    throw bad();
  }
  const { id, intent } = (m ?? {}) as Partial<ClientMessage>;
  if (typeof id !== 'number' || typeof intent !== 'object' || intent === null || typeof intent.t !== 'string') throw bad();
  return { id, intent };
}
