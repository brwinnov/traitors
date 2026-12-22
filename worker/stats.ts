import { DurableObject } from 'cloudflare:workers';
import type { StatsView, Tally } from '../shared/stats';

export interface Visit {
  /** Only used to build a one-day hash. Never stored. */
  ip: string;
  ua: string;
  country: string | null;
  city: string | null;
  device: string;
  browser: string;
}

const DAY_MS = 86_400_000;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/**
 * One object for the whole site. It keeps totals and, for the current UTC day only,
 * salted hashes that stop one person being counted twice. The salt and the hashes are
 * deleted at midnight, after which nobody can tell who was here.
 */
export class Stats extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS counts (kind TEXT NOT NULL, key TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (kind, key)) WITHOUT ROWID;
      CREATE TABLE IF NOT EXISTS seen (hash TEXT PRIMARY KEY) WITHOUT ROWID;
    `);
  }

  async visit(v: Visit): Promise<void> {
    const today = dayOf(Date.now());
    const salt = await this.saltFor(today);
    const data = new TextEncoder().encode(`${salt}|${v.ip}|${v.ua}`);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
    const hash = [...digest.slice(0, 12)].map((b) => b.toString(16).padStart(2, '0')).join('');
    if (this.sql.exec('INSERT OR IGNORE INTO seen (hash) VALUES (?)', hash).rowsWritten === 0) return;

    this.add('total', 'visitors');
    this.add('day', today);
    this.add('country', v.country ?? '');
    if (v.city) this.add('city', `${v.country ?? ''}|${v.city}`);
    this.add('device', v.device);
    this.add('browser', v.browser);
  }

  async gameStarted(players: number): Promise<void> {
    this.add('total', 'games');
    this.add('total', 'players', players);
  }

  async read(): Promise<StatsView> {
    const now = Date.now();
    const days = new Map(this.top('day', 100_000).map((d) => [d.key, d.count]));
    const total = new Map(this.top('total', 10).map((t) => [t.key, t.count]));
    return {
      since: [...days.keys()].sort()[0] ?? dayOf(now),
      today: days.get(dayOf(now)) ?? 0,
      visitors: total.get('visitors') ?? 0,
      games: total.get('games') ?? 0,
      players: total.get('players') ?? 0,
      days: Array.from({ length: 14 }, (_, i) => {
        const day = dayOf(now - (13 - i) * DAY_MS);
        return { day, count: days.get(day) ?? 0 };
      }),
      countries: this.top('country', 20),
      cities: this.top('city', 20).map(({ key, count }) => {
        const [country = '', city = ''] = key.split('|');
        return { key: city, country, count };
      }),
      devices: this.top('device', 20),
      browsers: this.top('browser', 20),
    };
  }

  override async alarm(): Promise<void> {
    this.forget();
  }

  private forget() {
    this.sql.exec('DELETE FROM seen');
    this.ctx.storage.kv.delete('salt');
  }

  private async saltFor(day: string): Promise<string> {
    const current = this.ctx.storage.kv.get<{ day: string; value: string }>('salt');
    if (current?.day === day) return current.value;
    this.forget();
    const value = crypto.randomUUID();
    this.ctx.storage.kv.put('salt', { day, value });
    await this.ctx.storage.setAlarm(Date.parse(day) + DAY_MS);
    return value;
  }

  private add(kind: string, key: string, by = 1) {
    this.sql.exec('INSERT INTO counts (kind, key, n) VALUES (?, ?, ?) ON CONFLICT (kind, key) DO UPDATE SET n = n + excluded.n', kind, key, by);
  }

  private top(kind: string, limit: number): Tally[] {
    return this.sql
      .exec<{ key: string; n: number }>('SELECT key, n FROM counts WHERE kind = ? ORDER BY n DESC, key LIMIT ?', kind, limit)
      .toArray()
      .map((r) => ({ key: r.key, count: r.n }));
  }
}

export const stats = (env: Env) => env.STATS.get(env.STATS.idFromName('site'));
