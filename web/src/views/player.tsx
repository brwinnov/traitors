import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { ClientState, Phase } from '../../../shared/protocol';
import type { Room } from '../net';
import { playPhase, unlockSound } from '../sound';
import { soundPref, type ScreenKind, type SeatKind } from '../storage';
import {
  ConfirmButton, OUT,
  BannerToast, Button, Castle, Clock, PlayerList, PlayerPicker, RoleArt, RoleTag, VoteSummary, nameOf, names, plural, roleText,
} from '../ui';
import { Connecting } from './join';

export const SKY: Record<Phase, string> = {
  LOBBY: 'dusk', ROLE_REVEAL: 'dusk', DAY_DISCUSSION: 'day', VOTE: 'ember', BANISH_REVEAL: 'ember',
  NIGHT: 'night', DAWN_REVEAL: 'dawn', GAME_OVER: 'dusk',
};

/** What every game screen needs besides its content: sounds, and a display that stays awake. */
export function useStage(kind: ScreenKind, s: ClientState, muted = false): [boolean, () => void] {
  const [sound, setSound] = useState(() => soundPref.get(kind));
  const heard = useRef<string | null>(null);
  const moment = `${s.phase}:${s.round}:${s.vote?.stage ?? 0}`;
  useEffect(() => {
    if (sound && !muted && heard.current !== null && heard.current !== moment) playPhase(s.phase);
    heard.current = moment;
  }, [moment]);
  useEffect(() => {
    if (!sound) return;
    addEventListener('pointerdown', unlockSound, { once: true });
    return () => removeEventListener('pointerdown', unlockSound);
  }, [sound]);

  // Keep the screen on, so nobody's phone locks while they wait for the night to end.
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    const ask = () => {
      if (document.visibilityState === 'visible') navigator.wakeLock?.request('screen').then((l) => (lock = l), () => {});
    };
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      document.removeEventListener('visibilitychange', ask);
      void lock?.release();
    };
  }, []);

  return [sound, () => {
    unlockSound();
    soundPref.set(kind, !sound);
    setSound(!sound);
  }];
}

/** The frame around every in-game screen: sky, castle, connection status, sound switch. */
export function Frame({ room, kind, title, children }: { room: Room; kind: SeatKind; title: ComponentChildren; children: ComponentChildren }) {
  const s = room.state!;
  // With a TV in the room, the TV makes the noise.
  const [sound, toggleSound] = useStage(kind, s, (s.host?.tvs ?? 0) > 0);

  return (
    <div class={`page game ${kind}`} data-sky={SKY[s.phase]}>
      <div class="sky" aria-hidden="true"><i class="moon" /></div>
      <header class="bar">
        <span class="code">{s.code}</span>
        <span class={`link ${room.online ? '' : 'bad'}`} role="status">{room.online ? '' : 'Reconnecting…'}</span>
        <button type="button" class="icon-btn" aria-pressed={sound} onClick={toggleSound}>Sound {sound ? 'on' : 'off'}</button>
      </header>
      <Castle players={s.players} slow={s.phase === 'BANISH_REVEAL' || s.phase === 'DAWN_REVEAL'} />
      <div class="heading">
        <h1>{title}</h1>
        <Clock state={s} skew={room.skew} sound={sound && !s.host?.tvs} />
      </div>
      {/* During the day a player already has the challenge on screen. */}
      <BannerToast phase={s.phase} banner={kind === 'player' && s.phase === 'DAY_DISCUSSION' && s.banner?.text === s.challenge ? null : s.banner} />
      {room.error && <p class="alert toast" role="alert" onClick={room.clearError}>{room.error}</p>}
      {children}
    </div>
  );
}

export function phaseTitle(s: ClientState): string {
  switch (s.phase) {
    case 'LOBBY': return 'The guests arrive';
    case 'ROLE_REVEAL': return 'Your role';
    case 'DAY_DISCUSSION': return s.finalRound ? 'The final day' : `Day ${s.round}`;
    case 'VOTE': return s.vote?.stage === 2 ? 'Revote' : s.finalRound ? 'The final vote' : 'The vote';
    case 'BANISH_REVEAL': return 'Banishment';
    case 'NIGHT': return `Night ${s.round}`;
    case 'DAWN_REVEAL': return 'Dawn';
    case 'GAME_OVER': return { faithful: 'The Faithful win', traitors: 'The Traitors win', stopped: 'Game ended' }[s.winner ?? 'stopped'];
  }
}

export function PlayerScreen({ room }: { room: Room }) {
  if (!room.state) return <Connecting />;
  const me = room.state.you;
  const night = room.state.phase === 'NIGHT';
  return (
    <Frame room={room} kind="player" title={phaseTitle(room.state)}>
      {me && !me.alive && room.state.phase !== 'GAME_OVER' && (
        <p class="spectator">You are out of the game. Watch, and give nothing away.</p>
      )}
      <main key={`${room.state.phase}${room.state.round}`} class={`stage ${night ? 'stage-night' : ''}`}>
        <PlayerPhase room={room} />
      </main>
      <LeaveGame key={room.state.phase} room={room} />
    </Frame>
  );
}

function LeaveGame({ room }: { room: Room }) {
  const s = room.state!;
  const playing = s.phase !== 'LOBBY' && s.phase !== 'GAME_OVER' && s.you?.alive;
  const ask = playing
    ? `Leave for good? You will be out of the game${s.settings.revealRoles ? ', and everyone will see your role' : ''}.`
    : s.phase === 'LOBBY' ? 'Leave this game?' : 'Leave for good? You will not be in the next game with this code.';
  return (
    <footer class="leave">
      <ConfirmButton ask={ask} yes="Leave" onClick={() => room.act({ t: 'player.leave' })}>Leave this game</ConfirmButton>
    </footer>
  );
}

/** The part of the screen that depends on the phase. The host's own seat uses it as well. */
export function PlayerPhase({ room }: { room: Room }) {
  const s = room.state!;
  const me = s.you!;
  switch (s.phase) {
    case 'LOBBY': return <LobbyWait room={room} />;
    case 'ROLE_REVEAL': return <RoleReveal room={room} />;
    case 'DAY_DISCUSSION': return <Day room={room} />;
    case 'VOTE': return <Vote room={room} />;
    case 'BANISH_REVEAL':
    case 'DAWN_REVEAL': return <Reveal state={s} />;
    case 'NIGHT':
      if (me.offer) return <Offer room={room} />;
      if (me.traitor) return <TraitorNight room={room} />;
      if (s.tv && me.alive) return <Decoy state={s} />;
      return <Asleep state={s} />;
    case 'GAME_OVER': return <GameOver state={s} />;
  }
}

function LobbyWait({ room }: { room: Room }) {
  const s = room.state!;
  return (
    <>
      <p class="lead">You are in. {s.tv ? 'Watch the big screen' : 'Stay on the call'}; the host starts when everyone has arrived.</p>
      <section class="panel">
        <h2>{plural(s.players.length, 'guest')}</h2>
        <PlayerList state={s} />
      </section>
    </>
  );
}

function RoleReveal({ room }: { room: Room }) {
  const s = room.state!;
  const me = s.you!;
  const [open, setOpen] = useState(false);
  const [looked, setLooked] = useState(false);
  const mates = me.traitor?.teammates ?? [];
  return (
    <>
      <p class="lead">Make sure nobody can see your screen.</p>
      <button type="button" class={`card ${open ? 'open' : ''}`} aria-pressed={open} onClick={() => {
        setOpen(!open);
        setLooked(true);
      }}>
        <span class="card-in">
          <span class="card-back" aria-hidden={open}><span class="seal" aria-hidden="true">T</span>Tap to look</span>
          <span class={`card-front ${me.role}`} aria-hidden={!open}>
            {open && <>
              <RoleArt role={me.role!} />
              <b>{roleText(me.role!)}</b>
              <span class="card-text">{me.role === 'traitor'
                ? mates.length ? `With you: ${names(mates.map((id) => nameOf(s, id)))}.` : 'You are the only Traitor.'
                : 'Find the Traitors before they find you.'}</span>
            </>}
          </span>
        </span>
      </button>
      {me.seen
        ? <p class="lead">Waiting for the others to look.</p>
        : <Button kind="main" disabled={!looked} onClick={async () => { if (await room.act({ t: 'player.seen' })) setOpen(false); }}>I've seen it</Button>}
    </>
  );
}

/** Role reminder for later in the game. Closes itself, so it is never left open on a table. */
function MyRole({ state }: { state: ClientState }) {
  const me = state.you!;
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => setOpen(false), 6000);
    return () => clearTimeout(t);
  }, [open]);
  if (!me.role) return null;
  const mates = me.traitor?.teammates ?? [];
  return (
    <button type="button" class="my-role" aria-pressed={open} onClick={() => setOpen(!open)}>
      {open
        ? <>You are <RoleTag role={me.role} />{mates.length > 0 && <> with {names(mates.map((id) => nameOf(state, id)))}</>}</>
        : 'Show my role'}
    </button>
  );
}

function Day({ room }: { room: Room }) {
  const s = room.state!;
  const recruit = s.you!.traitor?.recruit;
  return (
    <>
      <p class="lead">{s.finalRound
        ? 'One last vote. If a Traitor is still among you afterwards, the Traitors win.'
        : `Talk it through${s.tv ? '' : ' on the call'}. Who is lying?`}</p>
      {s.challenge && <section class="panel challenge"><h2>Challenge</h2><p>{s.challenge}</p></section>}
      <MyRole state={s} />
      {recruit?.round === s.round - 1 && recruit.status !== 'pending' && (
        <RecruitNews state={s} />
      )}
      <section class="panel">
        <h2>{s.players.filter((p) => p.alive).length} still in the castle</h2>
        <PlayerList discreet state={s} />
      </section>
    </>
  );
}

/** Folded by default: a Traitor's screen must not give them away at a glance. */
function RecruitNews({ state }: { state: ClientState }) {
  const r = state.you!.traitor!.recruit!;
  const text = r.targetId === state.you!.id
    ? 'You joined the Traitors last night.'
    : `${nameOf(state, r.targetId)} ${r.status === 'accepted' ? 'joined you last night.' : 'turned down your offer last night.'}`;
  return <details class="how"><summary>Private note</summary><p>{text}</p></details>;
}

function Vote({ room }: { room: Room }) {
  const s = room.state!;
  const v = s.vote!;
  const me = s.you!;
  const mine = v.myVote;
  return (
    <>
      {v.stage === 2 && <p class="lead">It was a tie between {names(v.candidates.map((id) => nameOf(s, id)))}.{!v.awaitingHost && ' Vote again.'}</p>}
      {v.awaitingHost ? <p class="lead">Tied again. The host is deciding.</p> : me.alive ? (
        <>
          <p class="lead">{mine ? <>You are voting for <b>{nameOf(s, mine)}</b>. You can change your mind until the vote closes.</> : 'Who should be banished?'}</p>
          <PlayerPicker state={s} ids={v.candidates.filter((id) => id !== me.id)} selected={mine ? [mine] : []}
            onPick={(id) => room.act({ t: 'vote.cast', targetId: id === mine ? null : id })} />
        </>
      ) : <p class="lead">The living are voting.</p>}
      <p class="count">{v.votesIn} of {v.votesOf} votes in</p>
      {v.stage === 2 && s.lastVote && <section class="panel"><h2>First vote</h2><VoteSummary state={s} vote={s.lastVote} /></section>}
    </>
  );
}

export function Reveal({ state: s }: { state: ClientState }) {
  const banish = s.phase === 'BANISH_REVEAL';
  const { playerId, role } = s.reveal!;
  const mine = playerId !== null && playerId === s.you?.id;
  if (!playerId) {
    return (
      <div class="reveal">
        <p class="reveal-name">{banish ? 'Nobody was banished.' : 'Everyone is still here.'}</p>
        <p class="lead">{banish ? 'The castle keeps its secrets tonight.' : 'Nobody was murdered last night.'}</p>
        {banish && s.lastVote && <section class="panel late"><h2>The vote</h2><VoteSummary state={s} vote={s.lastVote} /></section>}
      </div>
    );
  }
  return (
    <div class={`reveal ${role ?? 'unknown'}`}>
      <p class="reveal-lead">{banish ? 'The castle has banished' : 'Murdered in the night'}</p>
      <p class="reveal-name">{mine ? 'You' : nameOf(s, playerId)}</p>
      {role ? (
        <div class="reveal-role" aria-live="polite">
          <RoleArt role={role} />
          <p>{mine ? 'You were' : 'They were'} {role === 'traitor' ? 'a Traitor' : 'Faithful'}</p>
        </div>
      ) : <p class="lead late">{mine ? 'Your secret leaves with you.' : 'Their role stays a secret.'}</p>}
      {banish && s.lastVote && <section class="panel late"><h2>The vote</h2><VoteSummary state={s} vote={s.lastVote} /></section>}
    </div>
  );
}

function Asleep({ state: s }: { state: ClientState }) {
  return (
    <div class="asleep">
      <svg viewBox="0 0 120 50" aria-hidden="true"><path d="M10 14q50 44 100 0M26 28l-7 9M46 36l-3 10M74 36l3 10M94 28l7 9" /></svg>
      <p class="asleep-title">{s.you!.alive ? 'Close your eyes' : 'The castle sleeps'}</p>
      <p>{s.you!.alive ? 'Stay silent on the call and keep this page open. Look again when the clock runs out.' : 'Say nothing, and give nothing away.'}</p>
    </div>
  );
}

/**
 * In one room, the only people tapping at night would be the Traitors. So everyone gets a list
 * that looks and works like theirs. The choice never leaves the phone.
 */
function Decoy({ state: s }: { state: ClientState }) {
  const [pick, setPick] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  return (
    <>
      <p class="lead">Who do you suspect? Say nothing out loud.</p>
      <p class="dim">Only you see this. Everyone taps at night, so the Traitors do not stand out. Keep tapping until the clock runs out.</p>
      <PlayerPicker state={s} ids={s.players.filter((p) => p.alive && p.id !== s.you!.id).map((p) => p.id)} selected={pick ? [pick] : []} tone="danger"
        onPick={(id) => { setPick(id); setDone(false); }} />
      {done
        ? <p class="lead">Noted. You can still change your mind.</p>
        : <Button kind="danger" disabled={!pick} onClick={() => setDone(true)}>{pick ? `Suspect ${nameOf(s, pick)}` : 'Choose a suspect'}</Button>}
    </>
  );
}

function Offer({ room }: { room: Room }) {
  return (
    <div class="offer">
      <RoleArt role="traitor" />
      <h2>The Traitors want you</h2>
      <p>Join them, and you win or lose with them from now on. If you refuse, nobody but the Traitors will know they asked, and they may come for you instead.</p>
      <p>Keep silent. Nobody else can see this.</p>
      <Button kind="danger" onClick={() => room.act({ t: 'recruit.answer', accept: true })}>Join the Traitors</Button>
      <Button onClick={() => room.act({ t: 'recruit.answer', accept: false })}>Stay Faithful</Button>
    </div>
  );
}

function TraitorNight({ room }: { room: Room }) {
  const s = room.state!;
  const me = s.you!;
  const t = me.traitor!;
  const n = t.night!;
  const [recruiting, setRecruiting] = useState(false);
  const [target, setTarget] = useState<string | null>(null);
  const mine = n.choices[me.id];
  const confirmed = n.confirmed.includes(me.id);
  const offer = t.recruit?.round === s.round ? t.recruit : null;

  if (offer?.status === 'pending') {
    return <p class="lead">Your offer is with <b>{nameOf(s, offer.targetId)}</b>. Wait in silence for the answer.</p>;
  }
  if (recruiting && n.canOffer) {
    return (
      <>
        <p class="lead">Choose one Faithful to invite. If they accept, nobody is murdered tonight. You can ask once a night.</p>
        <PlayerPicker state={s} ids={n.recruitable} selected={target ? [target] : []} tone="danger" onPick={setTarget} />
        <Button kind="danger" disabled={!target} onClick={() => room.act({ t: 'recruit.offer', targetId: target! })}>
          {target ? `Invite ${nameOf(s, target)}` : 'Choose someone'}
        </Button>
        <Button kind="quiet" onClick={() => setRecruiting(false)}>Back to the murder</Button>
      </>
    );
  }
  const chosenBy = (id: string) =>
    names(Object.entries(n.choices).filter(([who, to]) => to === id && who !== me.id).map(([who]) => nameOf(s, who) + (n.confirmed.includes(who) ? ' ✓' : '')));
  return (
    <>
      {offer?.status === 'refused' && <p class="alert">{nameOf(s, offer.targetId)} refused. Choose a victim.</p>}
      <p class="lead">{n.eligible.length ? 'Who dies tonight? Say nothing out loud.' : 'Everyone is protected tonight. There is nobody to murder.'}</p>
      {t.teammates.length > 0 && (
        <p class="dim">With you: {names(t.teammates.map((id) => nameOf(s, id)))}. If you disagree, {t.headId === me.id ? 'your choice decides' : `${nameOf(s, t.headId)} decides`}.</p>
      )}
      <PlayerPicker state={s} ids={n.eligible} selected={mine ? [mine] : []} tone="danger" note={chosenBy}
        onPick={(targetId) => room.act({ t: 'night.choose', targetId })} />
      {n.eligible.length > 0 && (confirmed
        ? <p class="lead">Confirmed. {t.teammates.length > 0 ? 'Waiting for the other Traitors.' : ''}</p>
        : <Button kind="danger" disabled={!mine} onClick={() => room.act({ t: 'night.confirm' })}>{mine ? `Murder ${nameOf(s, mine)}` : 'Choose a victim'}</Button>)}
      {n.canOffer && <Button onClick={() => setRecruiting(true)}>Recruit someone instead</Button>}
    </>
  );
}

export function GameOver({ state: s }: { state: ClientState }) {
  const sorted = [...s.players].sort((a, b) => Number(b.role === 'traitor') - Number(a.role === 'traitor'));
  const rounds = [...new Set(s.timeline!.map((e) => e.round))];
  return (
    <>
      <p class="lead">{{
        faithful: 'No Traitor is left in the castle.',
        traitors: 'The castle belongs to them now.',
        stopped: 'The host called it a night.',
      }[s.winner!]}</p>
      <section class="panel">
        <h2>Who was who</h2>
        <ul class="players">
          {sorted.map((p) => (
            <li key={p.id} class={p.alive ? '' : 'out'}>
              <span class="who">{p.name}</span>
              <span class="tags">
                <span class="dim">{p.out ? `${OUT[p.out.how]}, day ${p.out.round}` : 'Survived'}</span>
                {p.left && p.out?.how !== 'left' && <span class="tag">Has left</span>}
                {p.role && <RoleTag role={p.role} />}
              </span>
            </li>
          ))}
        </ul>
      </section>
      <section class="panel">
        <h2>What happened</h2>
        {rounds.map((r) => (
          <div key={r} class="round">
            <h3>{r === 0 ? 'Before the first day' : `Day ${r}`}</h3>
            <ul class="log">
              {s.timeline!.filter((e) => e.round === r).map((e) => (
                <li key={e.id} class={`log-${e.kind}`}>
                  {e.vote && e.vote.tally.length > 0
                    ? <details><summary>{e.text}</summary><VoteSummary state={s} vote={e.vote} /></details>
                    : <>{e.text}{e.secret && <span class="tag">Secret</span>}</>}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </section>
      {s.you && !s.host && <p class="dim">Stay here. The host can start another game with the same players.</p>}
    </>
  );
}
