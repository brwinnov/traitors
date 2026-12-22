/**
 * The wire protocol: everything that crosses between browser and server.
 * Imported by both sides, so a change here is type-checked end to end.
 */

export const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; // no I, O, 0, 1
export const CODE_LENGTH = 6;
export const MAX_PLAYERS = 20;
export const MIN_PLAYERS = 6;
export const MIN_PLAYERS_OVERRIDE = 4;

export type Role = 'faithful' | 'traitor';

export type Phase =
  | 'LOBBY'
  | 'ROLE_REVEAL'
  | 'DAY_DISCUSSION'
  | 'VOTE'
  | 'BANISH_REVEAL'
  | 'NIGHT'
  | 'DAWN_REVEAL'
  | 'GAME_OVER';

export type TieBreak = 'host' | 'random' | 'none';

export interface Settings {
  /** null = automatic: round(players / 4), at least 1. */
  traitors: number | null;
  discussionSeconds: number;
  voteSeconds: number;
  nightSeconds: number;
  /** How long the banishment and dawn screens stay up before the game moves on by itself. */
  revealSeconds: number;
  recruitment: boolean;
  shields: boolean;
  /** Show a player's role to everyone once they are out. */
  revealRoles: boolean;
  /** Show who voted for whom once a vote closes. */
  publicVotes: boolean;
  /** What happens when the revote is tied as well. */
  tieBreak: TieBreak;
  /** What happens when the Traitors do not choose in time. */
  nightFallback: 'host' | 'random';
  /** With 3 or 4 players left, play one last vote that decides the game. */
  finale: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  traitors: null,
  discussionSeconds: 300,
  voteSeconds: 90,
  nightSeconds: 90,
  revealSeconds: 30,
  recruitment: true,
  shields: true,
  revealRoles: true,
  publicVotes: true,
  tieBreak: 'host',
  nightFallback: 'random',
  finale: false,
};

export function autoTraitors(players: number): number {
  return Math.max(1, Math.round(players / 4));
}

/* ------------------------------------------------------------------ HTTP */

/** POST /api/rooms. `human` is the Turnstile token. */
export interface CreateRoomRequest {
  human?: string;
}
export interface CreateRoomResponse {
  code: string;
  hostToken: string;
}
/** POST /api/rooms/:code/join */
export interface JoinRequest {
  name: string;
  human?: string;
}
export interface JoinResponse {
  playerId: string;
  playerToken: string;
}
export interface ApiError {
  error: ErrorCode;
  message: string;
}

/* ----------------------------------------------- client -> server intents */

export type PlayerIntent =
  | { t: 'player.seen' }
  /** For good: the seat is gone, and a living player is out of the game. */
  | { t: 'player.leave' }
  /** targetId null withdraws the vote. */
  | { t: 'vote.cast'; targetId: string | null }
  | { t: 'night.choose'; targetId: string }
  | { t: 'night.confirm' }
  | { t: 'recruit.offer'; targetId: string }
  | { t: 'recruit.answer'; accept: boolean };

export type HostIntent =
  | { t: 'host.settings'; patch: Partial<Settings> }
  /** Take a seat as a player, or give it up with null. */
  | { t: 'host.seat'; name: string | null }
  | { t: 'host.start'; allowSmall?: boolean }
  /** `from` is the phase the host was looking at, so a late click cannot skip two phases. */
  | { t: 'host.advance'; from: Phase }
  | { t: 'host.closeVote' }
  | { t: 'host.pause' }
  | { t: 'host.resume' }
  | { t: 'host.extend'; seconds: number }
  | { t: 'host.kick'; playerId: string }
  | { t: 'host.shield'; playerId: string; on: boolean }
  | { t: 'host.showRoles'; on: boolean }
  | { t: 'host.pickBanish'; playerId: string }
  /** playerId null = let fate decide. */
  | { t: 'host.pickVictim'; playerId: string | null }
  | { t: 'host.recruit' }
  | { t: 'host.challenge'; text: string }
  | { t: 'host.challengeEnd'; winnerIds: string[] }
  | { t: 'host.announce'; text: string }
  /** Lets a shared screen in the room show the public side of the game. */
  | { t: 'host.tv'; on: boolean }
  | { t: 'host.forceEnd' }
  | { t: 'host.rematch' }
  /** Ends everything and deletes the room. The room handles this one itself. */
  | { t: 'host.close' };

export type Intent = PlayerIntent | HostIntent;

/** `id` is echoed back in the matching `ack` or `error`. */
export interface ClientMessage {
  id: number;
  intent: Intent;
}

/* ------------------------------------------------ server -> client events */

export type ServerEvent =
  | { t: 'state'; state: ClientState }
  | { t: 'ack'; id: number }
  | { t: 'error'; id: number | null; code: ErrorCode; message: string };

export type ErrorCode =
  | 'bad_request'
  | 'bad_name'
  | 'name_taken'
  | 'room_full'
  | 'room_not_found'
  | 'game_started'
  | 'rate_limited'
  | 'not_human'
  | 'not_allowed'
  | 'wrong_phase'
  | 'bad_target'
  | 'bad_settings'
  | 'not_enough_players'
  | 'server_error';

/** WebSocket close codes. The client must not reconnect after any of these. */
export const CLOSE = {
  REPLACED: 4001,
  KICKED: 4002,
  LEFT: 4003,
  BAD_TOKEN: 4401,
  TV_OFF: 4403,
  ROOM_GONE: 4404,
  /** The host closed the room. */
  CLOSED: 4410,
} as const;

/** Sent to a connection that keeps flooding. The client may reconnect after this one. */
export const CLOSE_FLOODING = 4429;

/** Text frames answered by the runtime itself, without waking the room. */
export const PING = 'ping';
export const PONG = 'pong';

/* ------------------------------------------------- the filtered game view */

export interface TimerView {
  /** Server clock, ms. null while paused. */
  endsAt: number | null;
  /** Set while paused. */
  remainingMs: number | null;
  durationMs: number;
}

export interface PlayerView {
  id: string;
  name: string;
  alive: boolean;
  connected: boolean;
  isHost: boolean;
  shield: boolean;
  out: { how: 'banished' | 'murdered' | 'left'; round: number } | null;
  /** Gave up their seat, before or after going out. Not dealt into a rematch. */
  left: boolean;
  /** Present only when this viewer is allowed to know it. */
  role?: Role;
}

export interface VoteResult {
  round: number;
  stage: 1 | 2;
  tally: { id: string; count: number }[];
  abstained: number;
  /** voter -> target. Present only when votes are public (or for a game-master host). */
  ballots?: Record<string, string>;
  outcome: 'banished' | 'tie' | 'nobody';
}

export type Winner = 'faithful' | 'traitors' | 'stopped';

export interface TimelineEntry {
  id: number;
  at: number;
  round: number;
  kind:
    | 'start' | 'vote' | 'banish' | 'murder' | 'quiet' | 'recruit' | 'shield'
    | 'challenge' | 'announce' | 'host' | 'leave' | 'end';
  text: string;
  /** True for entries that were hidden from players while the game ran. */
  secret?: boolean;
  vote?: VoteResult;
}

export interface Banner {
  id: number;
  at: number;
  kind: 'announce' | 'challenge' | 'shield' | 'leave';
  text: string;
}

export interface RecruitOutcome {
  targetId: string;
  round: number;
  status: 'pending' | 'accepted' | 'refused';
}

/** What a living Traitor sees on top of the common view. */
export interface TraitorView {
  teammates: string[];
  headId: string | null;
  /** Only during NIGHT. */
  night: {
    choices: Record<string, string>;
    confirmed: string[];
    eligible: string[];
    canOffer: boolean;
    recruitable: string[];
  } | null;
  recruit: RecruitOutcome | null;
}

export interface HostView {
  /** Whether roles and secrets are included for the host right now. */
  showRoles: boolean;
  /** False while the host is a living player: the server refuses to reveal. */
  canShowRoles: boolean;
  seen: string[];
  voted: string[];
  recruitQueued: boolean;
  /** Something is waiting on the host. `options` is null when listing them would leak roles. */
  decision:
    | { kind: 'tie'; options: string[] }
    | { kind: 'victim'; options: string[] | null }
    | null;
  night: { choices: Record<string, string>; confirmed: string[] } | null;
  headId: string | null;
  /** How many shared screens are connected. */
  tvs: number;
  log: TimelineEntry[];
}

export interface ClientState {
  code: string;
  serverNow: number;
  phase: Phase;
  round: number;
  /** This day's vote decides the whole game. */
  finalRound: boolean;
  settings: Settings;
  /** How many Traitors the game started with (or would start with, in the lobby). */
  traitorCount: number;
  timer: TimerView | null;
  players: PlayerView[];
  hostConnected: boolean;
  /** Everyone is in one room, around a shared screen. */
  tv: boolean;
  you: {
    id: string;
    alive: boolean;
    role: Role | null;
    seen: boolean;
    /** A private offer to join the Traitors, waiting for this player's answer. */
    offer: boolean;
    traitor: TraitorView | null;
  } | null;
  host: HostView | null;
  vote: {
    stage: 1 | 2;
    candidates: string[];
    myVote: string | null;
    votesIn: number;
    votesOf: number;
    awaitingHost: boolean;
  } | null;
  lastVote: VoteResult | null;
  /** Set during BANISH_REVEAL / DAWN_REVEAL. playerId null = nobody. */
  reveal: { playerId: string | null; role: Role | null } | null;
  challenge: string | null;
  banner: Banner | null;
  winner: Winner | null;
  /** Only at GAME_OVER. */
  timeline: TimelineEntry[] | null;
}
