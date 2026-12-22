import { describe, expect, it } from 'vitest';
import type { ClientState } from '../shared/protocol';
import type { GameState } from '../worker/engine';
import { project } from '../worker/projection';
import { Game, HOST, as } from './helpers';

const nobody = { players: new Set<string>(), host: false };
const view = (g: Game, who: string | 'host'): ClientState =>
  project(g.s, who === 'host' ? HOST : as(who), nobody, g.now);
const rolesSeen = (v: ClientState) =>
  Object.fromEntries(v.players.filter((p) => p.role).map((p) => [p.id, p.role]));

/**
 * The strongest leak check: swap the secrets a viewer must not know, and
 * demand the exact same bytes. Anything that differs is a leak, wherever it hides.
 */
const bytes = (s: GameState, who: string) =>
  JSON.stringify(project(s, who === 'host' ? HOST : as(who), nobody, 5));

describe('who sees which roles', () => {
  it('shows a Faithful only their own', () => {
    const v = view(new Game(8).start(['p1', 'p2']), 'p3');
    expect(rolesSeen(v)).toEqual({ p3: 'faithful' });
    expect(v.you!.traitor).toBe(null);
    expect(v.host).toBe(null);
    expect(v.timeline).toBe(null);
  });
  it('shows a Traitor the other Traitors', () => {
    const v = view(new Game(8).start(['p1', 'p2']), 'p1');
    expect(rolesSeen(v)).toEqual({ p1: 'traitor', p2: 'traitor' });
    expect(v.you!.traitor).toMatchObject({ teammates: ['p2'], headId: 'p1' });
  });
  it('takes Traitor knowledge away from a banished Traitor', () => {
    const g = new Game(8, { revealRoles: false }).start(['p1', 'p2']).to('VOTE').votes('p3>p1').to('NIGHT');
    const v = view(g, 'p1');
    expect(rolesSeen(v)).toEqual({ p1: 'traitor' });
    expect(v.you!.traitor).toBe(null);
  });
  it('shows roles of the dead only if the setting is on', () => {
    for (const revealRoles of [true, false]) {
      const g = new Game(8, { revealRoles }).start(['p1', 'p2']).to('VOTE').votes('p3>p1').next();
      const v = view(g, 'p4');
      expect(v.reveal).toEqual({ playerId: 'p1', role: revealRoles ? 'traitor' : null });
      expect(rolesSeen(v)).toEqual(revealRoles ? { p1: 'traitor', p4: 'faithful' } : { p4: 'faithful' });
      expect(JSON.stringify(view(g, 'host').host!.log).includes('They were')).toBe(revealRoles);
    }
  });
  it('shows everything at the end', () => {
    const v = view(new Game(6).start(['p1']).host({ t: 'host.forceEnd' }), 'p4');
    expect(Object.keys(rolesSeen(v))).toHaveLength(6);
    expect(v.timeline!.length).toBeGreaterThan(0);
  });
});

describe('the host', () => {
  it('sees all as game master, and can look away', () => {
    const g = new Game(8).start(['p1', 'p2']).to('NIGHT').player('p1', { t: 'night.choose', targetId: 'p3' });
    expect(Object.keys(rolesSeen(view(g, 'host')))).toHaveLength(8);
    expect(view(g, 'host').host!.night!.choices).toEqual({ p1: 'p3' });
    g.host({ t: 'host.showRoles', on: false });
    const v = view(g, 'host');
    expect(rolesSeen(v)).toEqual({});
    expect(v.host).toMatchObject({ night: null, headId: null, showRoles: false, canShowRoles: true });
  });
  it('is blind while playing, and may look once out', () => {
    const g = new Game(7).host({ t: 'host.seat', name: 'Hosty' }).start(['p1', 'p2']).to('VOTE');
    expect(rolesSeen(view(g, 'host'))).toEqual({ p8: 'faithful' });
    expect(view(g, 'host').host!.canShowRoles).toBe(false);
    expect(() => g.host({ t: 'host.showRoles', on: true })).toThrow();
    g.votes('p1>p8').next().host({ t: 'host.showRoles', on: true });
    expect(Object.keys(rolesSeen(view(g, 'host')))).toHaveLength(8);
  });
  it('is not told the possible victims while roles are hidden', () => {
    const g = new Game(8, { nightFallback: 'host' }).start(['p1', 'p2']).to('NIGHT').timeout();
    expect(view(g, 'host').host!.decision).toMatchObject({ kind: 'victim', options: ['p3', 'p4', 'p5', 'p6', 'p7', 'p8'] });
    g.host({ t: 'host.showRoles', on: false });
    expect(view(g, 'host').host!.decision).toEqual({ kind: 'victim', options: null });
  });
});

describe('votes', () => {
  it('stay secret until closed, even from the host', () => {
    const g = new Game(6).start(['p1']).to('VOTE').votes('p1>p2 p3>p4');
    const h = view(g, 'host');
    expect(h.host!.voted).toEqual(['p1', 'p3']);
    expect(h.vote).toMatchObject({ votesIn: 2, votesOf: 6, myVote: null });
    expect(view(g, 'p1').vote!.myVote).toBe('p2');
    // Who voted for whom must not matter to anyone else.
    const other = structuredClone(g.s);
    other.vote!.ballots = { p1: 'p5', p3: 'p6' };
    for (const who of ['host', 'p2', 'p4', 'p5']) expect(bytes(other, who)).toBe(bytes(g.s, who));
  });
  it('show who voted for whom afterwards only if public', () => {
    for (const publicVotes of [true, false]) {
      const g = new Game(6, { publicVotes }).start(['p1']).to('VOTE').votes('p1>p2 p3>p2').next();
      expect(view(g, 'p4').lastVote!.ballots).toEqual(publicVotes ? { p1: 'p2', p3: 'p2' } : undefined);
      expect(view(g, 'p4').lastVote!.tally).toEqual([{ id: 'p2', count: 2 }]);
      expect(view(g, 'host').lastVote!.ballots).toBeDefined();
      g.host({ t: 'host.forceEnd' });
      const entry = view(g, 'p4').timeline!.find((e) => e.kind === 'vote')!;
      expect(entry.vote!.ballots !== undefined).toBe(publicVotes);
    }
  });
});

describe('a night leaks nothing', () => {
  const settings = { revealRoles: false } as const;
  const outsiders = ['p3', 'p4', 'p5', 'p6', 'p7'];

  it('looks identical to the Faithful whoever the Traitors are', () => {
    const a = new Game(8, settings).start(['p1', 'p2']).to('NIGHT');
    const b = new Game(8, settings).start(['p1', 'p8']).to('NIGHT');
    a.player('p1', { t: 'night.choose', targetId: 'p3' }).player('p1', { t: 'night.confirm' });
    for (const who of outsiders) expect(bytes(a.s, who)).toBe(bytes(b.s, who));
  });
  it('looks identical to bystanders and to a playing host through a whole recruitment', () => {
    const setup = () => {
      const g = new Game(8, settings).host({ t: 'host.seat', name: 'Hosty' });
      return g.start(['p1', 'p2']).to('VOTE').votes('p3>p1').to('NIGHT');
    };
    const quiet = setup();
    const offered = setup().player('p2', { t: 'recruit.offer', targetId: 'p3' });
    const refused = setup().player('p2', { t: 'recruit.offer', targetId: 'p3' }).player('p3', { t: 'recruit.answer', accept: false });
    for (const who of ['p1', 'p4', 'p5', 'p6', 'p7', 'p8', 'host']) {
      expect(bytes(offered.s, who), who).toBe(bytes(quiet.s, who));
      expect(bytes(refused.s, who), who).toBe(bytes(quiet.s, who));
    }
    expect(view(offered, 'p3').you!.offer).toBe(true);
    expect(view(offered, 'p3').you!.traitor).toBe(null); // no hint of who is asking
    expect(view(refused, 'p2').you!.traitor!.recruit).toMatchObject({ targetId: 'p3', status: 'refused' });
  });
  it('hides a secret event even in later public log entries', () => {
    const run = (offer: boolean) => {
      const g = new Game(8, settings).host({ t: 'host.seat', name: 'Hosty' }).start(['p1', 'p2']).to('VOTE').votes('p3>p1').to('NIGHT');
      if (offer) g.player('p2', { t: 'recruit.offer', targetId: 'p4' }).player('p4', { t: 'recruit.answer', accept: false });
      return g.player('p2', { t: 'night.choose', targetId: 'p5' }).player('p2', { t: 'night.confirm' }).host({ t: 'host.announce', text: 'Morning' });
    };
    for (const who of ['host', 'p6', 'p4']) expect(bytes(run(true).s, who)).toBe(bytes(run(false).s, who));
  });
  it('does not tell a playing host whether a recruitment could open', () => {
    const run = (traitors: string[]) =>
      new Game(6, settings).host({ t: 'host.seat', name: 'Hosty' }).start(traitors).to('NIGHT').host({ t: 'host.recruit' });
    const one = run(['p1']);
    const two = run(['p1', 'p2']);
    two.s.startingTraitors = 1; // public knowledge, and not what this compares
    two.s.log = one.s.log;
    expect(bytes(two.s, 'host')).toBe(bytes(one.s, 'host'));
  });
});
