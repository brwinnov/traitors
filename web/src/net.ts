import { useEffect, useRef, useState } from 'preact/hooks';
import {
  CLOSE, PING, PONG,
  type ApiError, type ClientMessage, type ClientState, type CreateRoomResponse, type Intent,
  type JoinResponse, type ServerEvent,
} from '../../shared/protocol';

async function post<T>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('Could not reach the castle. Check your connection and try again.');
  }
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error((data as ApiError | null)?.message ?? 'Something went wrong. Try again.');
  return data as T;
}

export const createRoom = (human?: string) => post<CreateRoomResponse>('/api/rooms', { human });
export const joinRoom = (code: string, name: string, human?: string) => post<JoinResponse>(`/api/rooms/${code}/join`, { name, human });

/** Why a connection ended for good. */
export type Ending = 'replaced' | 'kicked' | 'left' | 'bad_token' | 'tv_off' | 'gone' | 'closed';

const ENDINGS: Record<number, Ending> = {
  [CLOSE.REPLACED]: 'replaced',
  [CLOSE.KICKED]: 'kicked',
  [CLOSE.LEFT]: 'left',
  [CLOSE.BAD_TOKEN]: 'bad_token',
  [CLOSE.TV_OFF]: 'tv_off',
  [CLOSE.ROOM_GONE]: 'gone',
  [CLOSE.CLOSED]: 'closed',
};

const PING_EVERY = 25_000;
const PONG_WITHIN = 8_000;

class Connection {
  private ws: WebSocket | null = null;
  private seq = 0;
  private waiting = new Map<number, { resolve: () => void; reject: (e: Error) => void }>();
  private retries = 0;
  private retryTimer = 0;
  private pingTimer = 0;
  private pongTimer = 0;
  private stopped = false;

  constructor(
    private readonly url: string,
    private readonly on: {
      state(s: ClientState): void;
      online(up: boolean): void;
      ended(why: Ending): void;
    },
  ) {
    this.connect();
    document.addEventListener('visibilitychange', this.wake);
    addEventListener('online', this.wake);
  }

  /** Phones freeze sockets in the background, so check at once when the player comes back. */
  private wake = () => {
    if (document.visibilityState !== 'visible' || this.stopped) return;
    if (this.ws?.readyState === WebSocket.OPEN) this.ping();
    else if (this.ws?.readyState !== WebSocket.CONNECTING) {
      this.retries = 0;
      this.connect();
    }
  };

  private connect() {
    clearTimeout(this.retryTimer);
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onopen = () => {
      this.pingTimer = window.setInterval(() => this.ping(), PING_EVERY);
    };
    ws.onmessage = (e) => {
      if (e.data === PONG) return clearTimeout(this.pongTimer);
      const event = JSON.parse(e.data) as ServerEvent;
      if (event.t === 'state') {
        this.retries = 0;
        this.on.online(true);
        this.on.state(event.state);
      } else if (event.id !== null) {
        const w = this.waiting.get(event.id);
        this.waiting.delete(event.id);
        if (event.t === 'ack') w?.resolve();
        else w?.reject(new Error(event.message));
      }
    };
    ws.onclose = (e) => {
      if (this.ws === ws) this.lost(e.code);
    };
  }

  private lost(code: number) {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.ws = null;
    for (const w of this.waiting.values()) w.reject(new Error('The connection dropped. Try that again.'));
    this.waiting.clear();
    if (this.stopped) return;
    const ending = ENDINGS[code];
    if (ending) {
      this.close();
      return this.on.ended(ending);
    }
    this.on.online(false);
    const wait = Math.min(10_000, 500 * 2 ** this.retries++) * (0.7 + Math.random() * 0.6);
    this.retryTimer = window.setTimeout(() => this.connect(), wait);
  }

  private ping() {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return;
    ws.send(PING);
    clearTimeout(this.pongTimer);
    this.pongTimer = window.setTimeout(() => {
      // A half-dead socket can take minutes to notice. Drop it now.
      if (this.ws !== ws) return;
      ws.close();
      this.lost(1006);
    }, PONG_WITHIN);
  }

  send(intent: Intent): Promise<void> {
    const ws = this.ws;
    if (ws?.readyState !== WebSocket.OPEN) return Promise.reject(new Error('Reconnecting. Try again in a moment.'));
    const id = ++this.seq;
    ws.send(JSON.stringify({ id, intent } satisfies ClientMessage));
    return new Promise((resolve, reject) => this.waiting.set(id, { resolve, reject }));
  }

  close() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    document.removeEventListener('visibilitychange', this.wake);
    removeEventListener('online', this.wake);
    this.ws?.close(1000);
  }
}

export interface Room {
  state: ClientState | null;
  online: boolean;
  ended: Ending | null;
  /** Server clock minus this device's clock, ms. */
  skew: number;
  error: string | null;
  clearError(): void;
  /** Resolves true once the server accepted the action. */
  act(intent: Intent): Promise<boolean>;
}

/** With no token, this is a shared screen that only watches. */
export function useRoom(code: string, token: string | null): Room {
  const [state, setState] = useState<ClientState | null>(null);
  const [online, setOnline] = useState(true);
  const [ended, setEnded] = useState<Ending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const skew = useRef(0);
  const conn = useRef<Connection | null>(null);

  useEffect(() => {
    const scheme = location.protocol === 'https:' ? 'wss' : 'ws';
    let freshest = -Infinity;
    const c = new Connection(`${scheme}://${location.host}/api/rooms/${code}/ws?${token === null ? 'tv=1' : `token=${token}`}`, {
      state(s) {
        // Network delay only ever makes this too small, so the largest value seen is the best one.
        freshest = Math.max(freshest, s.serverNow - Date.now());
        skew.current = freshest;
        setState(s);
      },
      online: setOnline,
      ended: setEnded,
    });
    conn.current = c;
    return () => c.close();
  }, [code, token]);

  useEffect(() => {
    if (!error) return;
    const t = setTimeout(() => setError(null), 5000);
    return () => clearTimeout(t);
  }, [error]);

  return {
    state, online, ended, error, skew: skew.current,
    clearError: () => setError(null),
    async act(intent) {
      try {
        await conn.current!.send(intent);
        setError(null);
        return true;
      } catch (e) {
        setError((e as Error).message);
        return false;
      }
    },
  };
}
