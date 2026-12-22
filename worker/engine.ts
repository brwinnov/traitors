/**
 * The rules of the game as pure functions over a plain JSON state.
 * No I/O, no clock, no randomness of its own: all three come in through `Ctx`,
 * which is what makes it testable and safe to replay after hibernation.
 */
import {
  DEFAULT_SETTINGS, MAX_PLAYERS, MIN_PLAYERS, MIN_PLAYERS_OVERRIDE, autoTraitors,
  type Banner, type ErrorCode, type Intent, type Phase, type RecruitOutcome, type Role,
  type Settings, type TimelineEntry, type VoteResult, type Winner,
} from '../shared/protocol';

export interface Player {
  id: string;
  name: string;
  alive: boolean;
  role: Role | null;
  seen: boolean;
  shield: boolean;
  out: { how: 'banished' | 'murdered' | 'left'; round: number } | null;
  /** Gave up their seat while a game was on. Absent means no. */
  left?: boolean;
}

export interface Timer {
  endsAt: number;
  durationMs: number;
  /** Non-null while paused; endsAt is meaningless then. */
  pausedMs: number | null;
}

export interface GameState {
  code: string;
  phase: Phase;
  round: number;
  finalRound: boolean;
  settings: Settings;
  players: Player[];
  hostPlayerId: string | null;
  hostShowRoles: boolean;
  /** Absent in games saved before this existed. */
  tv?: boolean;
  startingTraitors: number;
  headId: string | null;
  timer: Timer | null;
  vote: {
    stage: 1 | 2;
    candidates: string[];
    ballots: Record<string, string>;
    awaitingHost: boolean;
  } | null;
  lastVote: VoteResult | null;
  night: {
    choices: Record<string, string>;
    confirmed: string[];
    recruitOpen: boolean;
    awaitingHost: boolean;
  } | null;
  recruit: RecruitOutcome | null;
  recruitQueued: boolean;
  reveal: { playerId: string | null } | null;
  challenge: string | null;
  banner: Banner | null;
  winner: Winner | null;
  log: TimelineEntry[];
  seq: number;
}

export interface Ctx {
  now: number;
  /** Uniform in [0, 1). */
  rng: () => number;
  newId: () => string;
}

/** A `tv` is a shared screen. It has no token, sees only what everyone may see, and can do nothing. */
export type Actor = { kind: 'host' } | { kind: 'tv' } | { kind: 'player'; id: string };

export class GameError extends Error {
  constructor(readonly code: ErrorCode, message: string) {
    super(message);
  }
}
const fail = (code: ErrorCode, message: string): never => {
  throw new GameError(code, message);
};

const ROLE_REVEAL_MS = 180_000;
const ALL_SEEN_MS = 5_000;
const HOST_DECISION_MS = 60_000;
/** Far beyond a real game. Keeps a runaway host script from growing the saved game without end. */
const MAX_LOG = 600;
const LOGGED_AT_WILL = ['host.announce', 'host.challenge', 'host.challengeEnd', 'host.shield'];

/* --------------------------------------------------------------- helpers */

export function createGame(code: string): GameState {
  return {
    code, phase: 'LOBBY', round: 0, finalRound: false,
    settings: { ...DEFAULT_SETTINGS }, players: [], hostPlayerId: null, hostShowRoles: true,
    startingTraitors: 0, headId: null, timer: null, vote: null, lastVote: null, night: null,
    recruit: null, recruitQueued: false, reveal: null, challenge: null, banner: null,
    winner: null, log: [], seq: 0,
  };
}

export const living = (s: GameState) => s.players.filter((p) => p.alive);
export const livingTraitors = (s: GameState) => living(s).filter((p) => p.role === 'traitor');
export const eligibleVictims = (s: GameState) =>
  living(s).filter((p) => p.role !== 'traitor' && !p.shield);
export const recruitable = (s: GameState) => living(s).filter((p) => p.role !== 'traitor');

const find = (s: GameState, id: string): Player =>
  s.players.find((p) => p.id === id) ?? fail('bad_target', 'That player is not in this game.');

const pick = <T>(items: T[], ctx: Ctx): T => items[Math.floor(ctx.rng() * items.length)]!;

const roleName = (r: Role | null) => (r === 'traitor' ? 'a Traitor' : 'Faithful');

function setTimer(s: GameState, ms: number, ctx: Ctx) {
  s.timer = { endsAt: ctx.now + ms, durationMs: ms, pausedMs: null };
}

function log(
  s: GameState, ctx: Ctx, kind: TimelineEntry['kind'], text: string,
  extra: Pick<TimelineEntry, 'secret' | 'vote'> = {},
) {
  s.log.push({ id: ++s.seq, at: ctx.now, round: s.round, kind, text, ...extra });
}

function setBanner(s: GameState, ctx: Ctx, kind: Banner['kind'], text: string) {
  s.banner = { id: (s.banner?.id ?? 0) + 1, at: ctx.now, kind, text };
}

function requirePhase(s: GameState, ...phases: Phase[]) {
  if (!phases.includes(s.phase)) fail('wrong_phase', 'That is not possible right now.');
}

/** The host still has something to lose by peeking. */
export function hostIsLivePlayer(s: GameState): boolean {
  if (!s.hostPlayerId || s.phase === 'LOBBY' || s.phase === 'GAME_OVER') return false;
  return s.players.some((p) => p.id === s.hostPlayerId && p.alive);
}

export function traitorCount(s: GameState): number {
  if (s.phase !== 'LOBBY') return s.startingTraitors;
  return s.settings.traitors ?? autoTraitors(s.players.length);
}

/* ------------------------------------------------------- names and text */

// Letters, marks and digits of any script, emoji, space and a little punctuation. No < > & " etc.
const NAME_OK = /^[\p{L}\p{M}\p{N}\p{Emoji_Presentation} '’._-]+$/u;

/** More accents on one letter than any language needs: they spill over the names around it. */
const STACKED_MARKS = /\p{M}{4}/u;

export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return fail('bad_name', 'Enter a name.');
  // Invisible characters would let someone pass for another player, or show up with no name at all.
  const name = raw.normalize('NFKC').replace(/\p{Default_Ignorable_Code_Point}+/gu, '').replace(/\s+/g, ' ').trim();
  const length = [...name].length;
  if (length < 2 || length > 20) fail('bad_name', 'Names are 2 to 20 characters long.');
  if (!NAME_OK.test(name) || STACKED_MARKS.test(name) || !/[\p{L}\p{N}\p{Emoji_Presentation}]/u.test(name)) {
    fail('bad_name', 'Use letters, numbers, spaces and simple punctuation in your name.');
  }
  return name;
}

function cleanText(raw: unknown): string {
  if (typeof raw !== 'string') return fail('bad_request', 'Write a message first.');
  const text = raw.replace(/[\p{Cc}\p{Cf}]+/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text) fail('bad_request', 'Write a message first.');
  if (text.length > 280) fail('bad_request', 'Keep it under 280 characters.');
  return text;
}

/* -------------------------------------------------------------- the lobby */

export function addPlayer(state: GameState, rawName: unknown, ctx: Ctx): { state: GameState; playerId: string } {
  const s = structuredClone(state);
  const playerId = seat(s, rawName, ctx);
  return { state: s, playerId };
}

function seat(s: GameState, rawName: unknown, ctx: Ctx): string {
  if (s.phase !== 'LOBBY') fail('game_started', 'This game has already started.');
  const name = cleanName(rawName);
  if (s.players.length >= MAX_PLAYERS) fail('room_full', `This castle is full (${MAX_PLAYERS} players).`);
  const key = name.toLowerCase();
  if (s.players.some((p) => p.name.toLowerCase() === key)) {
    fail('name_taken', 'Someone here already has that name.');
  }
  const id = ctx.newId();
  s.players.push({ id, name, alive: true, role: null, seen: false, shield: false, out: null });
  return id;
}

const RANGES = {
  discussionSeconds: [30, 3600],
  voteSeconds: [15, 600],
  nightSeconds: [15, 600],
  revealSeconds: [10, 600],
} as const;
const FLAGS = ['recruitment', 'shields', 'revealRoles', 'publicVotes', 'finale'] as const;

function applySettings(s: GameState, patch: unknown) {
  if (typeof patch !== 'object' || patch === null) return fail('bad_settings', 'Those settings are not valid.');
  const p = patch as Record<string, unknown>;
  const next = { ...s.settings };
  const isInt = (v: unknown, lo: number, hi: number): v is number =>
    typeof v === 'number' && Number.isInteger(v) && v >= lo && v <= hi;

  for (const [key, value] of Object.entries(p)) {
    if (key === 'traitors' && (value === null || isInt(value, 1, 9))) next.traitors = value;
    else if (Object.hasOwn(RANGES, key)) {
      const k = key as keyof typeof RANGES;
      const [lo, hi] = RANGES[k];
      if (!isInt(value, lo, hi)) return fail('bad_settings', `That timer must be ${lo} to ${hi} seconds.`);
      next[k] = value;
    } else if ((FLAGS as readonly string[]).includes(key) && typeof value === 'boolean') {
      next[key as (typeof FLAGS)[number]] = value;
    } else if (key === 'tieBreak' && (value === 'host' || value === 'random' || value === 'none')) {
      next.tieBreak = value;
    } else if (key === 'nightFallback' && (value === 'host' || value === 'random')) {
      next.nightFallback = value;
    } else return fail('bad_settings', 'Those settings are not valid.');
  }
  s.settings = next;
}

function start(s: GameState, allowSmall: boolean, ctx: Ctx) {
  requirePhase(s, 'LOBBY');
  const n = s.players.length;
  const min = allowSmall ? MIN_PLAYERS_OVERRIDE : MIN_PLAYERS;
  if (n < min) fail('not_enough_players', `You need at least ${min} players to start.`);
  const traitors = traitorCount(s);
  if (traitors * 2 >= n) {
    fail('bad_settings', `${traitors} Traitors is too many for ${n} players. The Faithful must outnumber them.`);
  }

  // Fisher-Yates over the seat indexes; the seat order itself stays put, so it reveals nothing.
  const order = s.players.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(ctx.rng() * (i + 1));
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  const chosen = new Set(order.slice(0, traitors));
  s.players.forEach((p, i) => {
    p.role = chosen.has(i) ? 'traitor' : 'faithful';
  });
  s.startingTraitors = traitors;
  s.headId = pick(livingTraitors(s), ctx).id;
  s.hostShowRoles = s.hostPlayerId === null;
  s.phase = 'ROLE_REVEAL';
  setTimer(s, ROLE_REVEAL_MS, ctx);
  log(s, ctx, 'start', `The game began with ${n} players, ${traitors} of them ${traitors === 1 ? 'a Traitor' : 'Traitors'}.`);
}

function rematch(s: GameState): GameState {
  const fresh = createGame(s.code);
  fresh.settings = s.settings;
  const staying = s.players.filter((p) => !p.left);
  fresh.hostPlayerId = staying.some((p) => p.id === s.hostPlayerId) ? s.hostPlayerId : null;
  fresh.tv = s.tv;
  fresh.banner = s.banner; // its id keeps growing, so clients notice the next one
  fresh.players = staying.map((p) => ({
    id: p.id, name: p.name, alive: true, role: null, seen: false, shield: false, out: null,
  }));
  return fresh;
}

/* ---------------------------------------------------------- win conditions */

export function checkWin(s: GameState): Winner | null {
  const t = livingTraitors(s).length;
  const f = living(s).length - t;
  if (t === 0) return 'faithful';
  if (t >= f) return 'traitors';
  return null;
}

function endGame(s: GameState, winner: Winner, ctx: Ctx) {
  s.phase = 'GAME_OVER';
  s.winner = winner;
  s.timer = null;
  s.vote = null;
  s.night = null;
  s.reveal = null;
  s.challenge = null;
  log(s, ctx, 'end', {
    faithful: 'The Faithful won. No Traitor is left.',
    traitors: 'The Traitors won.',
    stopped: 'The host ended the game.',
  }[winner]);
}

/* ------------------------------------------------------------ day and vote */

function finaleDue(s: GameState): boolean {
  const n = living(s).length;
  return s.settings.finale && (n === 3 || n === 4);
}

function startDay(s: GameState, ctx: Ctx, finalRound = false) {
  s.round++;
  s.finalRound = finalRound;
  s.reveal = null;
  s.night = null;
  s.phase = 'DAY_DISCUSSION';
  setTimer(s, s.settings.discussionSeconds * 1000, ctx);
}

function openVote(s: GameState, stage: 1 | 2, candidates: string[], ctx: Ctx) {
  s.phase = 'VOTE';
  s.vote = { stage, candidates, ballots: {}, awaitingHost: false };
  setTimer(s, s.settings.voteSeconds * 1000, ctx);
}

/** Counts votes, most first. `leaders` holds everyone on the top count. */
export function tallyVotes(ballots: Record<string, string>): { tally: { id: string; count: number }[]; leaders: string[] } {
  const counts = new Map<string, number>();
  for (const target of Object.values(ballots)) counts.set(target, (counts.get(target) ?? 0) + 1);
  const tally = [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
  const leaders = tally.filter((t) => t.count === tally[0]!.count).map((t) => t.id);
  return { tally, leaders };
}

function closeVote(s: GameState, ctx: Ctx) {
  const vote = s.vote!;
  if (vote.awaitingHost) return; // already counted; waiting for the host's pick
  const { tally, leaders } = tallyVotes(vote.ballots);
  // A silent revote leaves the original tie standing.
  const tied = leaders.length === 0 && vote.stage === 2 ? vote.candidates : leaders;

  const result: VoteResult = {
    round: s.round, stage: vote.stage, tally,
    abstained: living(s).length - Object.keys(vote.ballots).length,
    ballots: vote.ballots,
    outcome: tied.length === 0 ? 'nobody' : tied.length === 1 ? 'banished' : 'tie',
  };
  s.lastVote = result;
  const summary = tally.map((t) => `${find(s, t.id).name} ${t.count}`).join(', ') || 'no votes cast';
  log(s, ctx, 'vote', `${vote.stage === 2 ? 'Revote' : s.finalRound ? 'Final vote' : 'Vote'}: ${summary}.`, { vote: result });

  if (tied.length === 0) return banish(s, null, ctx);
  if (tied.length === 1) return banish(s, tied[0]!, ctx);
  if (vote.stage === 1) return openVote(s, 2, tied, ctx);

  // Second tie.
  const rule = s.settings.tieBreak;
  if (rule === 'none') {
    log(s, ctx, 'quiet', 'Tied again. Nobody was banished.');
    return banish(s, null, ctx);
  }
  // A host who is one of the tied players does not get to save themselves.
  if (rule === 'random' || (s.hostPlayerId && tied.includes(s.hostPlayerId))) {
    return breakTieByFate(s, tied, ctx);
  }
  vote.candidates = tied;
  vote.awaitingHost = true;
  setTimer(s, HOST_DECISION_MS, ctx);
}

function breakTieByFate(s: GameState, tied: string[], ctx: Ctx) {
  log(s, ctx, 'vote', 'Tied again. Fate decided.');
  banish(s, pick(tied, ctx), ctx);
}

function banish(s: GameState, id: string | null, ctx: Ctx) {
  s.vote = null;
  s.phase = 'BANISH_REVEAL';
  s.reveal = { playerId: id };
  setTimer(s, s.settings.revealSeconds * 1000, ctx);
  if (id === null) return log(s, ctx, 'quiet', 'Nobody was banished.');
  eliminate(s, find(s, id), 'banished', ctx);
}

function eliminate(s: GameState, p: Player, how: 'banished' | 'murdered', ctx: Ctx) {
  p.alive = false;
  p.shield = false;
  p.out = { how, round: s.round };
  replaceHead(s, p, ctx);
  const role = s.settings.revealRoles ? ` They were ${roleName(p.role)}.` : '';
  log(s, ctx, how === 'banished' ? 'banish' : 'murder', `${p.name} was ${how}.${role}`);
}

function replaceHead(s: GameState, gone: Player, ctx: Ctx) {
  if (s.headId !== gone.id) return;
  const heirs = livingTraitors(s);
  s.headId = heirs.length ? pick(heirs, ctx).id : null;
}

/**
 * A player gives up their seat for good. They stay in the list, because votes and the final story
 * mention them. If they were alive, everything that was waiting on them has to move on.
 */
function leave(s: GameState, p: Player, ctx: Ctx) {
  p.left = true;
  if (s.phase === 'GAME_OVER' || !p.alive) return;
  p.alive = false;
  p.shield = false;
  p.seen = true;
  p.out = { how: 'left', round: s.round };
  replaceHead(s, p, ctx);
  const text = `${p.name} left the game.${s.settings.revealRoles ? ` They were ${roleName(p.role)}.` : ''}`;
  log(s, ctx, 'leave', text);
  setBanner(s, ctx, 'leave', text);

  // Both reveals look for a winner when they end, so nobody misses the reveal.
  if (s.phase === 'BANISH_REVEAL' || s.phase === 'DAWN_REVEAL') return;
  const winner = checkWin(s);
  if (winner) return endGame(s, winner, ctx);

  if (s.phase === 'ROLE_REVEAL') return hurryIfAllSeen(s, ctx);
  if (s.vote) {
    const vote = s.vote;
    vote.ballots = without(vote.ballots, p.id);
    vote.candidates = vote.candidates.filter((id) => id !== p.id);
    // Of a tie, only one is left.
    if (vote.candidates.length === 1) return banish(s, vote.candidates[0]!, ctx);
  }
  if (s.night) {
    const night = s.night;
    night.choices = without(night.choices, p.id);
    night.confirmed = night.confirmed.filter((id) => night.choices[id]);
    if (!recruitPossible(s)) night.recruitOpen = false;
    if (s.recruit?.status === 'pending' && s.recruit.targetId === p.id) {
      s.recruit.status = 'refused';
      log(s, ctx, 'recruit', `${p.name} left without answering the Traitors' offer.`, { secret: true });
    }
    if (night.awaitingHost) {
      if (eligibleVictims(s).length === 0) dawn(s, null, ctx);
    } else if (livingTraitors(s).every((t) => night.confirmed.includes(t.id))) closeNight(s, ctx);
  }
}

/** Drops the choices made by this player and the choices of this player. */
const without = (choices: Record<string, string>, id: string) =>
  Object.fromEntries(Object.entries(choices).filter(([from, to]) => from !== id && to !== id));

function hurryIfAllSeen(s: GameState, ctx: Ctx) {
  const t = s.timer!;
  if (s.players.every((p) => p.seen) && t.pausedMs === null && t.endsAt > ctx.now + ALL_SEEN_MS) setTimer(s, ALL_SEEN_MS, ctx);
}

function afterBanish(s: GameState, ctx: Ctx) {
  if (s.finalRound) return endGame(s, livingTraitors(s).length ? 'traitors' : 'faithful', ctx);
  const winner = checkWin(s);
  if (winner) return endGame(s, winner, ctx);
  if (finaleDue(s)) return startDay(s, ctx, true);
  startNight(s, ctx);
}

/* ------------------------------------------------------------------ night */

/** Recruiting must not decide the game on the spot, or every offer would be accepted. */
export function recruitPossible(s: GameState): boolean {
  const t = livingTraitors(s).length;
  const f = living(s).length - t;
  return s.settings.recruitment && t >= 1 && t + 1 < f - 1;
}

function startNight(s: GameState, ctx: Ctx) {
  s.phase = 'NIGHT';
  s.reveal = null;
  s.challenge = null;
  const lastOne = livingTraitors(s).length === 1 && s.players.filter((p) => p.role === 'traitor').length > 1;
  const recruitOpen = recruitPossible(s) && (lastOne || s.recruitQueued);
  if (recruitOpen) s.recruitQueued = false;
  s.night = { choices: {}, confirmed: [], recruitOpen, awaitingHost: false };
  setTimer(s, s.settings.nightSeconds * 1000, ctx);
}

/** Most votes wins; a tie goes to the head Traitor's choice, or to chance if they made none. */
export function resolveTraitorChoice(choices: Record<string, string>, headId: string | null, ctx: Ctx): string | null {
  const { leaders } = tallyVotes(choices);
  if (leaders.length === 0) return null;
  if (leaders.length === 1) return leaders[0]!;
  return (headId && choices[headId]) || pick(leaders, ctx);
}

function closeNight(s: GameState, ctx: Ctx) {
  const night = s.night!;
  if (s.recruit?.status === 'pending') {
    s.recruit.status = 'refused';
    log(s, ctx, 'recruit', `${find(s, s.recruit.targetId).name} did not answer the Traitors' offer.`, { secret: true });
  }
  const eligible = eligibleVictims(s);
  if (eligible.length === 0) return dawn(s, null, ctx);
  const chosen = resolveTraitorChoice(night.choices, s.headId, ctx);
  if (chosen) return dawn(s, chosen, ctx);
  // A host who is still playing must not choose who dies.
  if (s.settings.nightFallback === 'host' && !hostIsLivePlayer(s) && !night.awaitingHost) {
    night.awaitingHost = true;
    setTimer(s, HOST_DECISION_MS, ctx);
    return;
  }
  log(s, ctx, 'murder', 'The Traitors did not choose. Fate chose for them.', { secret: true });
  dawn(s, pick(eligible, ctx).id, ctx);
}

function dawn(s: GameState, victimId: string | null, ctx: Ctx) {
  s.night = null;
  s.phase = 'DAWN_REVEAL';
  s.reveal = { playerId: victimId };
  for (const p of s.players) p.shield = false; // every shield lasts one night
  setTimer(s, s.settings.revealSeconds * 1000, ctx);
  if (victimId) eliminate(s, find(s, victimId), 'murdered', ctx);
  else log(s, ctx, 'quiet', 'Nobody was murdered.');
}

function afterDawn(s: GameState, ctx: Ctx) {
  const winner = checkWin(s);
  if (winner) return endGame(s, winner, ctx);
  startDay(s, ctx, finaleDue(s));
}

/* --------------------------------------------------------- moving forward */

/** Ends the current phase, whether the host asked or the clock ran out. */
function advance(s: GameState, ctx: Ctx) {
  switch (s.phase) {
    case 'ROLE_REVEAL': return startDay(s, ctx);
    case 'DAY_DISCUSSION': return openVote(s, 1, living(s).map((p) => p.id), ctx);
    case 'VOTE':
      if (s.vote!.awaitingHost) return breakTieByFate(s, s.vote!.candidates, ctx);
      return closeVote(s, ctx);
    case 'BANISH_REVEAL': return afterBanish(s, ctx);
    case 'NIGHT': return closeNight(s, ctx);
    case 'DAWN_REVEAL': return afterDawn(s, ctx);
    default: return fail('wrong_phase', 'There is nothing to advance.');
  }
}

export function timerDue(s: GameState, now: number): boolean {
  return s.timer !== null && s.timer.pausedMs === null && s.timer.endsAt <= now;
}

/** Runs the clock. Returns the same object when nothing was due. */
export function tick(state: GameState, ctx: Ctx): GameState {
  if (!timerDue(state, ctx.now)) return state;
  const s = structuredClone(state);
  advance(s, ctx);
  return s;
}

/* ---------------------------------------------------------------- intents */

/** Validates and applies one intent. Throws GameError and leaves `state` untouched if it is illegal. */
export function reduce(state: GameState, actor: Actor, intent: Intent, ctx: Ctx): GameState {
  if (actor.kind === 'tv') return fail('not_allowed', 'This screen only shows the game.');
  const s = structuredClone(state);
  if (intent.t.startsWith('host.')) {
    if (actor.kind !== 'host') fail('not_allowed', 'Only the host can do that.');
    if (s.log.length >= MAX_LOG && LOGGED_AT_WILL.includes(intent.t)) fail('rate_limited', 'This game has had too many announcements and shields.');
    return hostIntent(s, intent, ctx) ?? s;
  }
  const selfId = actor.kind === 'host' ? s.hostPlayerId : actor.id;
  const me = s.players.find((p) => p.id === selfId);
  if (!me) return fail('not_allowed', 'You do not have a seat in this game.');
  playerIntent(s, me, intent, ctx);
  return s;
}

function playerIntent(s: GameState, me: Player, intent: Intent, ctx: Ctx) {
  const requireTraitor = () => {
    requirePhase(s, 'NIGHT');
    if (!me.alive || me.role !== 'traitor') fail('not_allowed', 'That is not possible right now.');
    if (s.night!.awaitingHost) fail('wrong_phase', 'The time to choose has passed.');
    if (s.recruit?.status === 'pending') fail('wrong_phase', 'Wait for the answer to your offer.');
  };

  switch (intent.t) {
    case 'player.seen': {
      requirePhase(s, 'ROLE_REVEAL');
      if (me.seen) return;
      me.seen = true;
      return hurryIfAllSeen(s, ctx);
    }
    case 'player.leave':
      if (s.phase === 'LOBBY') return removePlayer(s, me.id);
      return leave(s, me, ctx);

    case 'vote.cast': {
      requirePhase(s, 'VOTE');
      const vote = s.vote!;
      if (vote.awaitingHost) fail('wrong_phase', 'Voting has closed.');
      if (!me.alive) fail('not_allowed', 'Only living players can vote.');
      if (intent.targetId === null) {
        delete vote.ballots[me.id];
        return;
      }
      if (intent.targetId === me.id) fail('bad_target', 'You cannot vote for yourself.');
      if (!vote.candidates.includes(intent.targetId)) fail('bad_target', 'You cannot vote for that player.');
      vote.ballots[me.id] = intent.targetId;
      return;
    }

    case 'night.choose': {
      requireTraitor();
      if (!eligibleVictims(s).some((p) => p.id === intent.targetId)) fail('bad_target', 'You cannot murder that player tonight.');
      const night = s.night!;
      night.choices[me.id] = intent.targetId;
      night.confirmed = night.confirmed.filter((id) => id !== me.id);
      return;
    }
    case 'night.confirm': {
      requireTraitor();
      const night = s.night!;
      if (!night.choices[me.id]) fail('bad_target', 'Choose someone first.');
      if (!night.confirmed.includes(me.id)) night.confirmed.push(me.id);
      if (livingTraitors(s).every((p) => night.confirmed.includes(p.id))) closeNight(s, ctx);
      return;
    }

    case 'recruit.offer': {
      requireTraitor();
      const night = s.night!;
      if (!night.recruitOpen) fail('not_allowed', 'Recruitment is not open tonight.');
      if (me.id !== s.headId) fail('not_allowed', 'Only the head Traitor can make the offer.');
      const target = recruitable(s).find((p) => p.id === intent.targetId);
      if (!target) return fail('bad_target', 'You cannot recruit that player.');
      night.recruitOpen = false; // one offer a night
      night.confirmed = [];
      s.recruit = { targetId: target.id, round: s.round, status: 'pending' };
      log(s, ctx, 'recruit', `The Traitors invited ${target.name} to join them.`, { secret: true });
      return;
    }
    case 'recruit.answer': {
      requirePhase(s, 'NIGHT');
      const offer = s.recruit;
      if (offer?.status !== 'pending' || offer.targetId !== me.id) return fail('not_allowed', 'That is not possible right now.');
      if (intent.accept !== true) {
        offer.status = 'refused';
        log(s, ctx, 'recruit', `${me.name} refused to join the Traitors.`, { secret: true });
        return;
      }
      offer.status = 'accepted';
      me.role = 'traitor';
      log(s, ctx, 'recruit', `${me.name} joined the Traitors.`, { secret: true });
      return dawn(s, null, ctx); // recruiting takes the place of that night's murder
    }
    default:
      return fail('bad_request', 'Unknown action.');
  }
}

function removePlayer(s: GameState, id: string) {
  find(s, id);
  s.players = s.players.filter((p) => p.id !== id);
  if (s.hostPlayerId === id) s.hostPlayerId = null;
}

function requireRunning(s: GameState) {
  if (s.phase === 'LOBBY' || s.phase === 'GAME_OVER') fail('wrong_phase', 'No game is running.');
}

function hostIntent(s: GameState, intent: Intent, ctx: Ctx): GameState | void {
  switch (intent.t) {
    case 'host.settings':
      requirePhase(s, 'LOBBY');
      return applySettings(s, intent.patch);
    case 'host.seat':
      requirePhase(s, 'LOBBY');
      if (intent.name === null) {
        if (s.hostPlayerId) removePlayer(s, s.hostPlayerId);
        return;
      }
      if (s.hostPlayerId) fail('bad_request', 'You already have a seat.');
      s.hostPlayerId = seat(s, intent.name, ctx);
      return;
    case 'host.start':
      return start(s, intent.allowSmall === true, ctx);
    case 'host.advance':
      requireRunning(s);
      if (intent.from !== s.phase) fail('wrong_phase', 'The game has already moved on.');
      if (s.phase === 'VOTE' && s.vote!.awaitingHost) fail('wrong_phase', 'Choose who is banished first.');
      if (s.phase === 'NIGHT' && s.night!.awaitingHost) fail('wrong_phase', 'Choose the victim first.');
      return advance(s, ctx);
    case 'host.closeVote':
      requirePhase(s, 'VOTE');
      if (s.vote!.awaitingHost) fail('wrong_phase', 'Voting has already closed.');
      return closeVote(s, ctx);

    case 'host.pause':
      requireRunning(s);
      if (!s.timer || s.timer.pausedMs !== null) return;
      s.timer.pausedMs = Math.max(0, s.timer.endsAt - ctx.now);
      return;
    case 'host.resume':
      requireRunning(s);
      if (!s.timer || s.timer.pausedMs === null) return;
      s.timer.endsAt = ctx.now + s.timer.pausedMs;
      s.timer.pausedMs = null;
      return;
    case 'host.extend': {
      requireRunning(s);
      const t = s.timer;
      if (!t) return fail('wrong_phase', 'No timer is running.');
      if (!Number.isInteger(intent.seconds) || intent.seconds < 1 || intent.seconds > 600) {
        fail('bad_request', 'Extend by 1 to 600 seconds.');
      }
      const ms = intent.seconds * 1000;
      if (t.pausedMs !== null) t.pausedMs += ms;
      else t.endsAt += ms;
      t.durationMs += ms;
      return;
    }

    case 'host.kick':
      requirePhase(s, 'LOBBY');
      return removePlayer(s, intent.playerId);
    case 'host.shield': {
      requireRunning(s);
      if (s.phase === 'NIGHT') fail('wrong_phase', 'Shields cannot change during the night.');
      if (!s.settings.shields) fail('not_allowed', 'Shields are turned off.');
      const p = find(s, intent.playerId);
      if (!p.alive) fail('bad_target', 'That player is out of the game.');
      const on = intent.on === true;
      if (p.shield === on) return;
      p.shield = on;
      return log(s, ctx, 'shield', on ? `${p.name} was given a shield.` : `${p.name} lost their shield.`);
    }
    case 'host.showRoles':
      requireRunning(s);
      if (intent.on && hostIsLivePlayer(s)) fail('not_allowed', 'You are still playing. Roles stay hidden until you are out.');
      s.hostShowRoles = intent.on === true;
      return;

    case 'host.pickBanish':
      requirePhase(s, 'VOTE');
      if (!s.vote!.awaitingHost) fail('wrong_phase', 'There is no tie to break.');
      if (!s.vote!.candidates.includes(intent.playerId)) fail('bad_target', 'Pick one of the tied players.');
      log(s, ctx, 'host', 'Tied again. The host decided.');
      return banish(s, intent.playerId, ctx);
    case 'host.pickVictim': {
      requirePhase(s, 'NIGHT');
      if (!s.night!.awaitingHost) fail('wrong_phase', 'The Traitors are still choosing.');
      const eligible = eligibleVictims(s);
      if (intent.playerId === null) {
        log(s, ctx, 'murder', 'The Traitors did not choose. Fate chose for them.', { secret: true });
        return dawn(s, pick(eligible, ctx).id, ctx);
      }
      if (!eligible.some((p) => p.id === intent.playerId)) fail('bad_target', 'That player cannot be murdered tonight.');
      log(s, ctx, 'murder', 'The Traitors did not choose. The host chose for them.', { secret: true });
      return dawn(s, intent.playerId, ctx);
    }
    case 'host.recruit':
      requireRunning(s);
      if (!s.settings.recruitment) fail('not_allowed', 'Recruitment is turned off.');
      // Whether it can open is not reported back: the reason would reveal how many Traitors are left.
      if (s.phase === 'NIGHT' && recruitPossible(s) && s.recruit?.round !== s.round) s.night!.recruitOpen = true;
      else s.recruitQueued = true;
      return;

    case 'host.challenge': {
      requireRunning(s);
      if (s.phase === 'NIGHT') fail('wrong_phase', 'Wait for morning to start a challenge.');
      s.challenge = cleanText(intent.text);
      setBanner(s, ctx, 'challenge', s.challenge);
      return log(s, ctx, 'challenge', `Challenge: ${s.challenge}`);
    }
    case 'host.challengeEnd': {
      requireRunning(s);
      if (!s.challenge) fail('wrong_phase', 'No challenge is running.');
      if (s.phase === 'NIGHT') fail('wrong_phase', 'Shields cannot change during the night.');
      if (!Array.isArray(intent.winnerIds) || intent.winnerIds.length > MAX_PLAYERS) fail('bad_request', 'Pick the winners.');
      const winners = [...new Set(intent.winnerIds)].map((id) => find(s, id));
      if (winners.some((p) => !p.alive)) fail('bad_target', 'Only living players can win a shield.');
      const names = winners.map((p) => p.name).join(', ');
      let text = 'The challenge is over. Nobody won.';
      if (winners.length) {
        text = s.settings.shields ? `Challenge won by ${names}. They are shielded tonight.` : `Challenge won by ${names}.`;
        if (s.settings.shields) for (const p of winners) p.shield = true;
      }
      s.challenge = null;
      setBanner(s, ctx, 'shield', text);
      return log(s, ctx, 'challenge', text);
    }
    case 'host.announce': {
      const text = cleanText(intent.text);
      setBanner(s, ctx, 'announce', text);
      return log(s, ctx, 'announce', `Host: ${text}`);
    }
    case 'host.tv':
      s.tv = intent.on === true;
      return;
    case 'host.forceEnd':
      requireRunning(s);
      return endGame(s, 'stopped', ctx);
    case 'host.rematch':
      requirePhase(s, 'GAME_OVER');
      return rematch(s);
    default:
      return fail('bad_request', 'Unknown action.');
  }
}
