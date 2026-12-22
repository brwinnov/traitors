import { describe, expect, it } from 'vitest';
import type { Intent } from '../shared/protocol';
import { checkWin, cleanName, resolveTraitorChoice, tallyVotes, tick } from '../worker/engine';
import { Game, HOST, code } from './helpers';

describe('lobby', () => {
  it('cleans and validates names', () => {
    expect(cleanName('  Ann   Lee ')).toBe('Ann Lee');
    expect(cleanName('Зоя')).toBe('Зоя');
    // Invisible letters are dropped, so a copy of a name counts as the same name.
    expect(cleanName('Ann\u3164')).toBe('Ann');
    expect(cleanName('A\u202En\u200Bn')).toBe('Ann');
    expect(cleanName('A\u115Fnn\uFE0F')).toBe('Ann');
    expect(cleanName('สมชายที่')).toBe('สมชายที่');
    for (const bad of ['\u3164\u3164', 'Zo' + '\u0317'.repeat(8)]) expect(code(() => cleanName(bad))).toBe('bad_name');
    expect(cleanName("O'Neil-2 🦊")).toBe("O'Neil-2 🦊");
    for (const bad of ['A', 'x'.repeat(21), '<b>hi</b>', 'a&amp;', '...', '', null, 7]) {
      expect(code(() => cleanName(bad)), String(bad)).toBe('bad_name');
    }
  });
  it('keeps names unique, ignoring case', () => {
    const g = new Game(1);
    expect(code(() => g.join('p1'))).toBe('name_taken');
  });
  it('holds 20 players at most', () => {
    const g = new Game(20);
    expect(code(() => g.join('Late'))).toBe('room_full');
  });
  it('refuses to seat anyone after the start', () => {
    const g = new Game(6).start(['p1']);
    expect(code(() => g.join('Late'))).toBe('game_started');
  });
  it('needs 6 players, or 4 with the override', () => {
    expect(code(() => new Game(5).host({ t: 'host.start' }))).toBe('not_enough_players');
    expect(code(() => new Game(4).host({ t: 'host.start', allowSmall: true }))).toBe('ok');
    expect(code(() => new Game(3).host({ t: 'host.start', allowSmall: true }))).toBe('not_enough_players');
  });
  it('deals the automatic number of Traitors', () => {
    for (const [players, traitors] of [[4, 1], [6, 2], [8, 2], [10, 3], [20, 5]] as const) {
      const g = new Game(players).host({ t: 'host.start', allowSmall: true });
      expect(g.s.players.filter((p) => p.role === 'traitor')).toHaveLength(traitors);
      expect(g.p(g.s.headId!).role).toBe('traitor');
    }
  });
  it('refuses a Traitor majority and nonsense settings', () => {
    expect(code(() => new Game(6, { traitors: 3 }).host({ t: 'host.start' }))).toBe('bad_settings');
    for (const patch of [{ voteSeconds: 1 }, { voteSeconds: 60.5 }, { traitors: 0 }, { shields: 'yes' }, { constructor: 1 }, null]) {
      expect(code(() => new Game(6).host({ t: 'host.settings', patch } as Intent))).toBe('bad_settings');
    }
  });
  it('kicks only in the lobby', () => {
    const g = new Game(7).host({ t: 'host.kick', playerId: 'p7' });
    expect(g.s.players).toHaveLength(6);
    g.start(['p1']);
    expect(code(() => g.host({ t: 'host.kick', playerId: 'p6' }))).toBe('wrong_phase');
  });
});

describe('state machine', () => {
  it('walks through every phase in order', () => {
    const g = new Game(8).start(['p1', 'p2']);
    const seen = [g.s.phase];
    for (let i = 0; i < 6; i++) seen.push(g.next().s.phase);
    expect(seen).toEqual([
      'ROLE_REVEAL', 'DAY_DISCUSSION', 'VOTE', 'BANISH_REVEAL', 'NIGHT', 'DAWN_REVEAL', 'DAY_DISCUSSION',
    ]);
    expect(g.s.round).toBe(2);
  });
  it('plays to the end on timers alone, so a missing host never stalls a game', () => {
    const g = new Game(8, { nightFallback: 'host' }).start(['p1', 'p2']);
    for (let i = 0; i < 100 && g.s.phase !== 'GAME_OVER'; i++) g.timeout();
    expect(g.s.winner).toBe('traitors');
  });
  it('ignores a timer that is not due, and one that is paused', () => {
    const g = new Game(6).start(['p1']);
    g.now = g.s.timer!.endsAt - 1;
    expect(tick(g.s, g.ctx())).toBe(g.s);
    g.host({ t: 'host.pause' });
    g.now += 1e9;
    expect(tick(g.s, g.ctx())).toBe(g.s);
  });
  it('pauses, extends and resumes', () => {
    const g = new Game(6).start(['p1']).next();
    g.now += 100_000;
    g.host({ t: 'host.pause' });
    g.now += 5_000_000;
    g.host({ t: 'host.extend', seconds: 60 }).host({ t: 'host.resume' });
    expect(g.s.timer!.endsAt - g.now).toBe(260_000);
    for (const seconds of [0, -5, 1.5, 99999]) {
      expect(code(() => g.host({ t: 'host.extend', seconds }))).toBe('bad_request');
    }
  });
  it('drops a host click that was meant for the previous phase', () => {
    const g = new Game(6).start(['p1']).next();
    expect(code(() => g.host({ t: 'host.advance', from: 'ROLE_REVEAL' }))).toBe('wrong_phase');
  });
  it('moves on shortly after everyone has seen their role', () => {
    const g = new Game(6).start(['p1']);
    for (let i = 1; i <= 6; i++) g.player(`p${i}`, { t: 'player.seen' });
    expect(g.s.timer!.endsAt - g.now).toBe(5_000);
  });
  it('rejects every host action from a player, and every action from a stranger', () => {
    const g = new Game(6).start(['p1']);
    const actions: Intent[] = [
      { t: 'host.start' }, { t: 'host.advance', from: 'ROLE_REVEAL' }, { t: 'host.forceEnd' }, { t: 'host.pause' },
      { t: 'host.shield', playerId: 'p1', on: true }, { t: 'host.announce', text: 'hi' }, { t: 'host.showRoles', on: true },
    ];
    for (const a of actions) expect(code(() => g.player('p1', a)), a.t).toBe('not_allowed');
    expect(code(() => g.player('nobody', { t: 'player.seen' }))).toBe('not_allowed');
    expect(code(() => g.host({ t: 'player.seen' }))).toBe('not_allowed'); // a host without a seat
    expect(code(() => g.player('p1', { t: 'nonsense' } as never))).toBe('bad_request');
  });
  it('leaves the state untouched when an action is refused', () => {
    const g = new Game(6).start(['p1']).to('VOTE');
    const before = JSON.stringify(g.s);
    code(() => g.votes('p1>p1'));
    expect(JSON.stringify(g.s)).toBe(before);
  });
  it('rematches with the same players and a clean slate', () => {
    const g = new Game(6).start(['p1']).host({ t: 'host.forceEnd' });
    expect(g.s.winner).toBe('stopped');
    g.host({ t: 'host.rematch' });
    expect(g.s.phase).toBe('LOBBY');
    expect(g.s.players.map((p) => [p.name, p.role, p.alive])).toEqual([1, 2, 3, 4, 5, 6].map((i) => [`P${i}`, null, true]));
    expect(g.s.log).toEqual([]);
    expect(code(() => g.join('Newcomer'))).toBe('ok');
  });
});

describe('voting', () => {
  it('tallies', () => {
    expect(tallyVotes({})).toEqual({ tally: [], leaders: [] });
    expect(tallyVotes({ a: 'x', b: 'y', c: 'x' })).toEqual({
      tally: [{ id: 'x', count: 2 }, { id: 'y', count: 1 }], leaders: ['x'],
    });
    expect(tallyVotes({ a: 'x', b: 'y' }).leaders.sort()).toEqual(['x', 'y']);
  });
  it('banishes the player with most votes', () => {
    const g = new Game(6).start(['p1']).to('VOTE').votes('p1>p2 p3>p2 p4>p1').host({ t: 'host.closeVote' });
    expect(g.s.phase).toBe('BANISH_REVEAL');
    expect(g.s.reveal).toEqual({ playerId: 'p2' });
    expect(g.p('p2')).toMatchObject({ alive: false, out: { how: 'banished', round: 1 } });
    expect(g.s.lastVote).toMatchObject({ abstained: 3, outcome: 'banished' });
  });
  it('lets a voter change or withdraw until the close', () => {
    const g = new Game(6).start(['p1']).to('VOTE').votes('p1>p2 p1>p3');
    expect(g.s.vote!.ballots).toEqual({ p1: 'p3' });
    g.player('p1', { t: 'vote.cast', targetId: null });
    expect(g.s.vote!.ballots).toEqual({});
  });
  it('refuses self-votes, the dead, unknown targets and the wrong phase', () => {
    const g = new Game(6).start(['p1']);
    expect(code(() => g.votes('p1>p2'))).toBe('wrong_phase');
    g.to('VOTE');
    expect(code(() => g.votes('p1>p1'))).toBe('bad_target');
    expect(code(() => g.votes('p1>zz'))).toBe('bad_target');
    g.votes('p1>p2').next().to('NIGHT').player('p1', { t: 'night.choose', targetId: 'p3' }).to('VOTE');
    expect(code(() => g.votes('p2>p1'))).toBe('not_allowed');
    expect(code(() => g.votes('p1>p2'))).toBe('bad_target');
  });
  it('banishes nobody when nobody votes', () => {
    const g = new Game(6).start(['p1']).to('VOTE').timeout();
    expect(g.s.reveal).toEqual({ playerId: null });
    expect(g.s.players.every((p) => p.alive)).toBe(true);
  });

  const tie = (settings = {}) =>
    new Game(6, settings).start(['p1']).to('VOTE').votes('p1>p2 p3>p2 p4>p5 p6>p5').host({ t: 'host.closeVote' });
  it('sends a tie to a revote between the tied players only', () => {
    const g = tie();
    expect(g.s.vote).toMatchObject({ stage: 2, ballots: {}, awaitingHost: false });
    expect([...g.s.vote!.candidates].sort()).toEqual(['p2', 'p5']);
    expect(code(() => g.votes('p1>p3'))).toBe('bad_target');
    g.votes('p1>p5').host({ t: 'host.closeVote' });
    expect(g.s.reveal).toEqual({ playerId: 'p5' });
  });
  it('asks the host after a second tie', () => {
    const g = tie().votes('p1>p2 p3>p5').timeout();
    expect(g.s.vote!.awaitingHost).toBe(true);
    expect(code(() => g.votes('p1>p5'))).toBe('wrong_phase');
    expect(code(() => g.next())).toBe('wrong_phase');
    expect(code(() => g.host({ t: 'host.pickBanish', playerId: 'p3' }))).toBe('bad_target');
    g.host({ t: 'host.pickBanish', playerId: 'p2' });
    expect(g.s.reveal).toEqual({ playerId: 'p2' });
  });
  it('treats a silent revote as still tied, and falls back to chance if the host is away', () => {
    const g = tie().timeout();
    expect(g.s.vote!.awaitingHost).toBe(true);
    g.timeout();
    expect(['p2', 'p5']).toContain(g.s.reveal!.playerId);
  });
  it('supports the other tie-break rules', () => {
    expect(tie({ tieBreak: 'none' }).timeout().s.reveal).toEqual({ playerId: null });
    expect(['p2', 'p5']).toContain(tie({ tieBreak: 'random' }).timeout().s.reveal!.playerId);
  });
  it('does not let a tied host save themselves', () => {
    const g = new Game(5);
    g.host({ t: 'host.seat', name: 'Hosty' }).start(['p1']).to('VOTE').votes('p1>p6 p2>p5').timeout().timeout();
    expect(g.s.phase).toBe('BANISH_REVEAL');
  });
});

describe('night', () => {
  const night = (traitors: string[], settings = {}, players = 8) =>
    new Game(players, settings).start(traitors).to('NIGHT');

  it('resolves the Traitors\' choice', () => {
    const ctx = new Game().ctx();
    expect(resolveTraitorChoice({}, 'a', ctx)).toBe(null);
    expect(resolveTraitorChoice({ a: 'x', b: 'y', c: 'y' }, 'a', ctx)).toBe('y'); // majority beats the head
    expect(resolveTraitorChoice({ a: 'x', b: 'y' }, 'b', ctx)).toBe('y'); // tie: the head decides
    expect(['x', 'y']).toContain(resolveTraitorChoice({ a: 'x', b: 'y' }, 'c', ctx)); // tie, silent head
  });
  it('ends as soon as every Traitor has confirmed', () => {
    const g = night(['p1', 'p2']);
    g.player('p1', { t: 'night.choose', targetId: 'p3' }).player('p1', { t: 'night.confirm' });
    expect(g.s.phase).toBe('NIGHT');
    g.player('p2', { t: 'night.choose', targetId: 'p3' }).player('p2', { t: 'night.confirm' });
    expect(g.s.phase).toBe('DAWN_REVEAL');
    expect(g.p('p3').out).toEqual({ how: 'murdered', round: 1 });
  });
  it('unconfirms a Traitor who changes their mind', () => {
    const g = night(['p1', 'p2']);
    g.player('p1', { t: 'night.choose', targetId: 'p3' }).player('p1', { t: 'night.confirm' });
    g.player('p1', { t: 'night.choose', targetId: 'p4' });
    expect(g.s.night!.confirmed).toEqual([]);
  });
  it('rejects Faithful, Traitor targets and shielded targets', () => {
    const g = new Game(8).start(['p1', 'p2']).next().host({ t: 'host.shield', playerId: 'p3', on: true }).to('NIGHT');
    expect(code(() => g.player('p4', { t: 'night.choose', targetId: 'p5' }))).toBe('not_allowed');
    expect(code(() => g.player('p1', { t: 'night.choose', targetId: 'p2' }))).toBe('bad_target');
    expect(code(() => g.player('p1', { t: 'night.choose', targetId: 'p3' }))).toBe('bad_target');
    expect(code(() => g.player('p1', { t: 'night.confirm' }))).toBe('bad_target');
    expect(code(() => g.host({ t: 'host.shield', playerId: 'p4', on: true }))).toBe('wrong_phase');
  });
  it('uses up shields after one night', () => {
    const g = new Game(8).start(['p1', 'p2']).next().host({ t: 'host.shield', playerId: 'p3', on: true }).to('DAWN_REVEAL');
    expect(g.p('p3')).toMatchObject({ alive: true, shield: false });
  });
  it('murders nobody when everyone is shielded', () => {
    const g = new Game(6).start(['p1']).next();
    for (let i = 2; i <= 6; i++) g.host({ t: 'host.shield', playerId: `p${i}`, on: true });
    g.to('NIGHT').timeout();
    expect(g.s.reveal).toEqual({ playerId: null });
  });
  it('falls back to chance, or to the host, when the Traitors are silent', () => {
    expect(night(['p1', 'p2']).timeout().p('p3').alive).toBe(false); // rng 0 = first eligible
    const g = night(['p1', 'p2'], { nightFallback: 'host' }).timeout();
    expect(g.s.night!.awaitingHost).toBe(true);
    expect(code(() => g.player('p1', { t: 'night.choose', targetId: 'p3' }))).toBe('wrong_phase');
    expect(code(() => g.host({ t: 'host.pickVictim', playerId: 'p2' }))).toBe('bad_target');
    g.host({ t: 'host.pickVictim', playerId: 'p5' });
    expect(g.p('p5').alive).toBe(false);
  });
  it('never asks a host who is still playing to choose a victim', () => {
    const g = new Game(7, { nightFallback: 'host' }).host({ t: 'host.seat', name: 'Hosty' });
    g.start(['p1', 'p2']).to('NIGHT').timeout();
    expect(g.s.phase).toBe('DAWN_REVEAL');
  });
  it('passes the head role on when the head is banished', () => {
    const g = new Game(8).start(['p1', 'p2']).to('VOTE').votes('p3>p1').next();
    expect(g.s.headId).toBe('p2');
  });
});

describe('recruitment', () => {
  /** p1 banished, so p2 is the last of two Traitors, among 7 living. */
  const lastTraitor = (settings = {}) =>
    new Game(8, settings).start(['p1', 'p2']).to('VOTE').votes('p3>p1').to('NIGHT');

  it('opens when one Traitor remains, and converts on yes', () => {
    const g = lastTraitor();
    expect(g.s.night!.recruitOpen).toBe(true);
    g.player('p2', { t: 'recruit.offer', targetId: 'p3' });
    expect(code(() => g.player('p2', { t: 'night.choose', targetId: 'p4' }))).toBe('wrong_phase');
    expect(code(() => g.player('p4', { t: 'recruit.answer', accept: true }))).toBe('not_allowed');
    g.player('p3', { t: 'recruit.answer', accept: true });
    expect(g.p('p3').role).toBe('traitor');
    expect(g.s.phase).toBe('DAWN_REVEAL');
    expect(g.s.reveal).toEqual({ playerId: null });
    expect(g.s.log.filter((e) => e.kind === 'recruit').every((e) => e.secret)).toBe(true);
  });
  it('lets the Traitors murder after a refusal, but not ask again that night', () => {
    const g = lastTraitor().player('p2', { t: 'recruit.offer', targetId: 'p3' }).player('p3', { t: 'recruit.answer', accept: false });
    expect(g.p('p3').role).toBe('faithful');
    expect(code(() => g.player('p2', { t: 'recruit.offer', targetId: 'p4' }))).toBe('not_allowed');
    g.host({ t: 'host.recruit' });
    expect(g.s.night!.recruitOpen).toBe(false);
    g.player('p2', { t: 'night.choose', targetId: 'p3' }).player('p2', { t: 'night.confirm' });
    expect(g.p('p3').alive).toBe(false);
  });
  it('counts silence as a refusal', () => {
    const g = lastTraitor().player('p2', { t: 'recruit.offer', targetId: 'p3' }).timeout();
    expect(g.s.recruit!.status).toBe('refused');
    expect(code(() => g.player('p3', { t: 'recruit.answer', accept: true }))).toBe('wrong_phase');
  });
  it('stays closed when off, when several Traitors live, or for a lone starting Traitor', () => {
    expect(lastTraitor({ recruitment: false }).s.night!.recruitOpen).toBe(false);
    expect(new Game(8).start(['p1', 'p2']).to('NIGHT').s.night!.recruitOpen).toBe(false);
    expect(new Game(6).start(['p1']).to('NIGHT').s.night!.recruitOpen).toBe(false);
  });
  it('opens on the host\'s call, tonight or the next night', () => {
    const queued = new Game(8).start(['p1', 'p2']).next().host({ t: 'host.recruit' }).to('NIGHT');
    expect(queued.s.night!.recruitOpen).toBe(true);
    const g = new Game(8).start(['p1', 'p2']).to('NIGHT').host({ t: 'host.recruit' });
    expect(g.s.night!.recruitOpen).toBe(true);
    expect(code(() => g.player('p2', { t: 'recruit.offer', targetId: 'p3' }))).toBe('not_allowed'); // not the head
  });
  it('does not open when a yes would end the game at once', () => {
    const g = new Game(4).start(['p1'], true).next().host({ t: 'host.recruit' }).to('NIGHT');
    expect(g.s.night!.recruitOpen).toBe(false);
  });
});

describe('winning', () => {
  const withLiving = (traitors: number, faithful: number) => {
    const g = new Game(12).start(['p1', 'p2', 'p3']);
    g.s.players.forEach((p, i) => (p.alive = i < 3 ? i < traitors : i - 3 < faithful));
    return checkWin(g.s);
  };
  it('checks parity', () => {
    expect(withLiving(0, 3)).toBe('faithful');
    expect(withLiving(2, 2)).toBe('traitors');
    expect(withLiving(2, 1)).toBe('traitors');
    expect(withLiving(2, 3)).toBe(null);
  });
  it('ends after the banishment of the last Traitor', () => {
    const g = new Game(6).start(['p1']).to('VOTE').votes('p2>p1').next();
    expect(g.s.phase).toBe('BANISH_REVEAL'); // the reveal comes first
    expect(g.next().s).toMatchObject({ phase: 'GAME_OVER', winner: 'faithful', timer: null });
  });
  it('ends at dawn when the Traitors reach parity', () => {
    const g = new Game(4).start(['p1'], true).to('VOTE').votes('p1>p2').to('NIGHT');
    g.player('p1', { t: 'night.choose', targetId: 'p3' }).player('p1', { t: 'night.confirm' }).next();
    expect(g.s).toMatchObject({ phase: 'GAME_OVER', winner: 'traitors' });
  });
  it('plays a deciding final vote at 3 or 4 when the finale is on', () => {
    const reach = () => {
      const g = new Game(5, { finale: true }).start(['p1'], true).to('VOTE').votes('p1>p5').next().next();
      expect(g.s).toMatchObject({ phase: 'DAY_DISCUSSION', finalRound: true });
      return g.next();
    };
    expect(reach().votes('p2>p1').next().next().s.winner).toBe('faithful');
    expect(reach().votes('p1>p2').next().next().s.winner).toBe('traitors');
    expect(reach().next().next().s.winner).toBe('traitors'); // nobody banished
  });
});

describe('challenges and announcements', () => {
  it('awards shields to the winners', () => {
    const g = new Game(6).start(['p1']).next().host({ t: 'host.challenge', text: ' Name  ten rivers ' });
    expect(g.s.banner).toMatchObject({ kind: 'challenge', text: 'Name ten rivers' });
    g.host({ t: 'host.challengeEnd', winnerIds: ['p2', 'p2', 'p3'] });
    expect(g.s.players.filter((p) => p.shield).map((p) => p.id)).toEqual(['p2', 'p3']);
    expect(g.s.challenge).toBe(null);
  });
  it('gives no shields when they are off', () => {
    const g = new Game(6, { shields: false }).start(['p1']).next().host({ t: 'host.challenge', text: 'Go' });
    g.host({ t: 'host.challengeEnd', winnerIds: ['p2'] });
    expect(g.p('p2').shield).toBe(false);
    expect(code(() => g.do(HOST, { t: 'host.shield', playerId: 'p2', on: true }))).toBe('not_allowed');
  });
  it('refuses empty and oversized messages', () => {
    const g = new Game(1);
    expect(code(() => g.host({ t: 'host.announce', text: ' \n ' }))).toBe('bad_request');
    expect(code(() => g.host({ t: 'host.announce', text: 'x'.repeat(281) }))).toBe('bad_request');
  });
});

describe('leaving', () => {
  const leave = (g: Game, id: string) => g.player(id, { t: 'player.leave' });

  it('frees the seat in the lobby, and keeps it out of a rematch', () => {
    const g = leave(new Game(8), 'p8');
    expect(g.s.players).toHaveLength(7);
    g.start(['p1', 'p2']).host({ t: 'host.forceEnd' });
    leave(g, 'p3');
    expect(g.s.players).toHaveLength(7); // the final story still names them
    g.host({ t: 'host.rematch' });
    expect(g.s.players.map((p) => p.id)).toEqual(['p1', 'p2', 'p4', 'p5', 'p6', 'p7']);
  });
  it('puts a living player out, with their role, and hands on the lead', () => {
    const g = leave(new Game(8).start(['p1', 'p2']).to('DAY_DISCUSSION'), 'p1');
    expect(g.p('p1')).toMatchObject({ alive: false, left: true, out: { how: 'left', round: 1 } });
    expect(g.s).toMatchObject({ phase: 'DAY_DISCUSSION', headId: 'p2', banner: { kind: 'leave', text: 'P1 left the game. They were a Traitor.' } });
  });
  it('does not name the role when roles stay secret', () => {
    const g = leave(new Game(8, { revealRoles: false }).start(['p1', 'p2']).to('DAY_DISCUSSION'), 'p1');
    expect(g.s.banner!.text).toBe('P1 left the game.');
  });
  it('ends the game when it decides it', () => {
    expect(leave(new Game(6).start(['p1']).to('DAY_DISCUSSION'), 'p1').s).toMatchObject({ phase: 'GAME_OVER', winner: 'faithful' });
    const g = new Game(6).start(['p1', 'p2']).to('DAY_DISCUSSION');
    expect(leave(leave(g, 'p3'), 'p4').s).toMatchObject({ phase: 'GAME_OVER', winner: 'traitors' });
  });
  it('takes their vote and the votes for them out of the count', () => {
    const g = new Game(8).start(['p1', 'p2']).to('VOTE').votes('p3>p4 p5>p3 p6>p4');
    expect(leave(g, 'p3').s.vote).toMatchObject({ ballots: { p6: 'p4' } });
    expect(g.s.vote!.candidates).not.toContain('p3');
  });
  it('banishes the other one when half of a tie leaves', () => {
    const g = new Game(8).start(['p1', 'p2']).to('VOTE').votes('p3>p4 p5>p6').next();
    expect(g.s.vote!.stage).toBe(2);
    expect(leave(g, 'p4').s).toMatchObject({ phase: 'BANISH_REVEAL', reveal: { playerId: 'p6' } });
  });
  it('does not leave the night waiting for a Traitor who left', () => {
    const g = new Game(8).start(['p1', 'p2']).to('NIGHT');
    const victim = g.s.players.find((p) => p.alive && p.role === 'faithful')!.id;
    g.player('p1', { t: 'night.choose', targetId: victim }).player('p1', { t: 'night.confirm' });
    expect(leave(g, 'p2').s).toMatchObject({ phase: 'DAWN_REVEAL', reveal: { playerId: victim } });
  });
  it('makes the Traitors choose again when their victim leaves', () => {
    const g = new Game(8).start(['p1', 'p2']).to('NIGHT');
    g.player('p1', { t: 'night.choose', targetId: 'p5' }).player('p1', { t: 'night.confirm' });
    expect(leave(g, 'p5').s).toMatchObject({ phase: 'NIGHT', night: { choices: {}, confirmed: [] } });
  });
  it('always reaches an end, whoever leaves and whenever', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let run = 0; run < 400; run++) {
      const g = new Game(6 + rnd(15), {
        finale: rnd(2) > 0, tieBreak: (['host', 'random', 'none'] as const)[rnd(3)]!, nightFallback: rnd(2) ? 'host' : 'random',
      }).host({ t: 'host.start' });
      for (let step = 0; g.s.phase !== 'GAME_OVER'; step++) {
        if (step > 500) throw new Error(`run ${run} is stuck in ${g.s.phase}`);
        g.rand = rnd(1000) / 1000;
        const alive = g.s.players.filter((p) => p.alive);
        if (alive.length === 0) { g.timeout(); continue; } // everyone left during a reveal
        const one = alive[rnd(alive.length)]!;
        if (rnd(4) === 0) leave(g, one.id);
        else if (rnd(3) === 0) g.timeout();
        else {
          const other = alive[rnd(alive.length)]!.id;
          const tries: Intent[] = [
            { t: 'player.seen' }, { t: 'vote.cast', targetId: other }, { t: 'night.choose', targetId: other },
            { t: 'night.confirm' }, { t: 'recruit.offer', targetId: other }, { t: 'recruit.answer', accept: rnd(2) > 0 },
          ];
          for (const intent of tries) expect(['ok', 'wrong_phase', 'not_allowed', 'bad_target']).toContain(code(() => g.player(one.id, intent)));
        }
        const ids = new Set(g.s.players.filter((p) => p.alive).map((p) => p.id));
        for (const map of [g.s.vote?.ballots, g.s.night?.choices]) for (const [from, to] of Object.entries(map ?? {})) expect(ids.has(from) && ids.has(to)).toBe(true);
        if (g.s.headId) expect(ids.has(g.s.headId)).toBe(true);
      }
    }
  });
});
