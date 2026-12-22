/**
 * The only path from game state to a client. Everything a viewer may see is
 * copied out field by field; nothing is passed through and then trimmed, so a
 * new secret in GameState stays secret until someone adds it here on purpose.
 */
import type { ClientState, HostView, PlayerView, TimelineEntry, TraitorView, VoteResult } from '../shared/protocol';
import {
  eligibleVictims, hostIsLivePlayer, livingTraitors, living, recruitable, traitorCount,
  type Actor, type GameState,
} from './engine';

const BANNER_TTL_MS = 60_000;

export interface Presence {
  players: Set<string>;
  host: boolean;
  tvs: number;
}

export function project(s: GameState, viewer: Actor, presence: Presence, now: number): ClientState {
  const isHost = viewer.kind === 'host';
  const selfId = viewer.kind === 'player' ? viewer.id : isHost ? s.hostPlayerId : null;
  const me = s.players.find((p) => p.id === selfId) ?? null;
  const over = s.phase === 'GAME_OVER';

  /** The host as game master: sees everything, unless they are playing or chose not to look. */
  const canShowRoles = isHost && !hostIsLivePlayer(s);
  const omniscient = canShowRoles && s.hostShowRoles;
  const traitorEyes = !over && me !== null && me.alive && me.role === 'traitor';

  const voteView = (v: VoteResult): VoteResult => ({
    round: v.round, stage: v.stage, tally: v.tally, abstained: v.abstained, outcome: v.outcome,
    ...(s.settings.publicVotes || canShowRoles ? { ballots: v.ballots } : {}),
  });
  // Renumbered after filtering: gaps in the real ids would show that something secret happened.
  const entryView = (e: TimelineEntry, index: number): TimelineEntry => ({
    id: index, at: e.at, round: e.round, kind: e.kind, text: e.text,
    ...(e.secret ? { secret: true } : {}),
    ...(e.vote ? { vote: voteView(e.vote) } : {}),
  });

  const players = s.players.map((p): PlayerView => {
    const knowsRole =
      over || omniscient || p.id === selfId ||
      (traitorEyes && p.role === 'traitor') ||
      (!p.alive && s.settings.revealRoles);
    return {
      id: p.id, name: p.name, alive: p.alive, shield: p.shield, out: p.out, left: p.left === true,
      isHost: p.id === s.hostPlayerId,
      connected: p.id === s.hostPlayerId ? presence.host : presence.players.has(p.id),
      ...(knowsRole && p.role ? { role: p.role } : {}),
    };
  });

  const traitor = (): TraitorView => ({
    teammates: livingTraitors(s).filter((p) => p.id !== selfId).map((p) => p.id),
    headId: s.headId,
    night: s.night && {
      choices: s.night.choices,
      confirmed: s.night.confirmed,
      eligible: eligibleVictims(s).map((p) => p.id),
      canOffer: s.night.recruitOpen && s.headId === selfId,
      recruitable: s.night.recruitOpen ? recruitable(s).map((p) => p.id) : [],
    },
    recruit: s.recruit && { ...s.recruit },
  });

  const host = (): HostView => ({
    showRoles: omniscient,
    canShowRoles,
    seen: s.players.filter((p) => p.seen).map((p) => p.id),
    voted: s.vote ? Object.keys(s.vote.ballots) : [],
    // Whether a request is still waiting depends on how many Traitors are left.
    recruitQueued: canShowRoles && s.recruitQueued,
    decision: s.vote?.awaitingHost
      ? { kind: 'tie', options: s.vote.candidates }
      : s.night?.awaitingHost
        ? { kind: 'victim', options: omniscient ? eligibleVictims(s).map((p) => p.id) : null }
        : null,
    night: omniscient && s.night ? { choices: s.night.choices, confirmed: s.night.confirmed } : null,
    headId: omniscient ? s.headId : null,
    tvs: presence.tvs,
    log: s.log.filter((e) => !e.secret || omniscient || over).map(entryView),
  });

  const revealed = s.reveal?.playerId ? s.players.find((p) => p.id === s.reveal!.playerId) : null;

  return {
    code: s.code,
    serverNow: now,
    phase: s.phase,
    round: s.round,
    finalRound: s.finalRound,
    settings: s.settings,
    traitorCount: traitorCount(s),
    timer: s.timer && {
      endsAt: s.timer.pausedMs === null ? s.timer.endsAt : null,
      remainingMs: s.timer.pausedMs,
      durationMs: s.timer.durationMs,
    },
    players,
    hostConnected: presence.host,
    tv: s.tv === true,
    you: me && {
      id: me.id,
      alive: me.alive,
      role: me.role,
      seen: me.seen,
      offer: s.phase === 'NIGHT' && s.recruit?.status === 'pending' && s.recruit.targetId === me.id,
      traitor: traitorEyes ? traitor() : null,
    },
    host: isHost ? host() : null,
    vote: s.vote && {
      stage: s.vote.stage,
      candidates: s.vote.candidates,
      myVote: (selfId && s.vote.ballots[selfId]) || null,
      votesIn: Object.keys(s.vote.ballots).length,
      votesOf: living(s).length,
      awaitingHost: s.vote.awaitingHost,
    },
    lastVote: s.lastVote && voteView(s.lastVote),
    reveal: s.reveal && {
      playerId: s.reveal.playerId,
      role: revealed && (s.settings.revealRoles || omniscient) ? revealed.role : null,
    },
    challenge: s.challenge,
    banner: s.banner && now - s.banner.at < BANNER_TTL_MS ? s.banner : null,
    winner: s.winner,
    timeline: over ? s.log.map(entryView) : null,
  };
}
