import type { Intent, Phase, Role, Settings } from '../shared/protocol';
import { addPlayer, createGame, reduce, tick, type Actor, type Ctx, type GameState } from '../worker/engine';

export const HOST: Actor = { kind: 'host' };
export const TV: Actor = { kind: 'tv' };
export const as = (id: string): Actor => ({ kind: 'player', id });

/** A small driver: a fixed clock, a scripted rng, and players named P1..Pn with ids p1..pn. */
export class Game {
  now = 1_000_000;
  rand = 0;
  private n = 0;
  s: GameState = createGame('ABC234');

  ctx = (): Ctx => ({ now: this.now, rng: () => this.rand, newId: () => `p${++this.n}` });

  constructor(players = 0, settings: Partial<Settings> = {}) {
    for (let i = 1; i <= players; i++) this.join(`P${i}`);
    if (Object.keys(settings).length) this.host({ t: 'host.settings', patch: settings });
  }
  join(name: unknown) {
    const r = addPlayer(this.s, name, this.ctx());
    this.s = r.state;
    return r.playerId;
  }
  do(actor: Actor, intent: Intent) {
    this.s = reduce(this.s, actor, intent, this.ctx());
    return this;
  }
  host(intent: Intent) {
    return this.do(HOST, intent);
  }
  player(id: string, intent: Intent) {
    return this.do(as(id), intent);
  }
  next() {
    return this.host({ t: 'host.advance', from: this.s.phase });
  }
  /** Lets the current timer run out. */
  timeout() {
    this.now = this.s.timer!.endsAt;
    this.s = tick(this.s, this.ctx());
    return this;
  }
  /** Starts, then overrides the deal so that exactly these players are Traitors. */
  start(traitors: string[], allowSmall = false) {
    this.host({ t: 'host.start', allowSmall });
    for (const p of this.s.players) p.role = (traitors.includes(p.id) ? 'traitor' : 'faithful') as Role;
    this.s.headId = traitors[0]!;
    this.s.startingTraitors = traitors.length;
    return this;
  }
  /** Advances until `phase`. */
  to(phase: Phase) {
    for (let i = 0; i < 20 && this.s.phase !== phase; i++) this.next();
    if (this.s.phase !== phase) throw new Error(`stuck in ${this.s.phase}`);
    return this;
  }
  /** `votes('p1>p2 p3>p2')` */
  votes(list: string) {
    for (const v of list.split(' ')) {
      const [from, targetId] = v.split('>');
      this.player(from!, { t: 'vote.cast', targetId: targetId! });
    }
    return this;
  }
  p(id: string) {
    return this.s.players.find((p) => p.id === id)!;
  }
}

export function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return (e as { code?: string }).code ?? String(e);
  }
  return 'ok';
}
