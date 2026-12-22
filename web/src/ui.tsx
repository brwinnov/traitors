import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import qrcode from 'qrcode-generator';
import type { Banner, ClientState, Phase, PlayerView, Role, TimerView, VoteResult } from '../../shared/protocol';
import { playTick } from './sound';

export const nameOf = (s: ClientState, id: string | null) => s.players.find((p) => p.id === id)?.name ?? 'Someone';
export const roleText = (r: Role) => (r === 'traitor' ? 'Traitor' : 'Faithful');
export const OUT = { banished: 'Banished', murdered: 'Murdered', left: 'Left' };
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export function names(list: string[]): string {
  if (list.length < 2) return list[0] ?? '';
  return `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/* ------------------------------------------------------------- the castle */

// Window positions on the silhouette, ordered so that a small game still spreads across it.
const WINDOWS: [number, number][] = [
  [400, 92], [250, 150], [550, 150], [330, 178], [470, 178], [170, 188], [630, 188], [400, 140], [290, 206], [510, 206],
  [210, 226], [590, 226], [365, 214], [435, 214], [130, 226], [670, 226], [250, 186], [550, 186], [330, 218], [470, 218],
];

/** One lit window for each living player. When someone falls, their light goes out. */
export function Castle({ players, slow }: { players: PlayerView[]; slow?: boolean }) {
  const lit = players.filter((p) => p.alive).length;
  return (
    <svg class={`castle ${slow ? 'castle-slow' : ''}`} viewBox="60 20 680 240" role="img"
      aria-label={players.length ? `A castle at night. ${lit} of ${players.length} windows are lit.` : 'A castle at night.'}>
      <path class="hill" d="M60 262C160 236 250 244 400 240s250-2 340 22z" />
      <path class="wall-far" d="M150 250v-86h10v8h10v-8h12v8h10v-8h12v86zM596 250v-86h10v8h12v-8h12v8h10v-8h10v86z" />
      <path class="wall" d="M104 250v-44h9v8h9v-8h9v8h9v-8h9v8h9v-8h72v-88l-6-8h6l25-42 25 42h6l-6 8v58h9v8h9v-8h9v8h9v-8h9v8h9v-8h22V82l-8-10h10l37-50 37 50h10l-8 10v94h22v8h9v-8h9v8h9v-8h9v8h9v-8h9v-58l-6-8h6l25-42 25 42h6l-6 8v88h72v8h9v-8h9v8h9v-8h9v8h9v-8h9v44z" />
      <path class="gate" d="M380 250v-12c0-26 40-26 40 0v12z" />
      {players.slice(0, WINDOWS.length).map((p, i) => {
        const [x, y] = WINDOWS[i]!;
        return <path key={p.id} class={`window ${p.alive ? 'lit' : 'dark'}`} d={`M${x - 5} ${y + 9}v-11a5 6 0 0 1 10 0v11z`} />;
      })}
    </svg>
  );
}

/* -------------------------------------------------------------- the timer */

export function useRemaining(timer: TimerView | null, skew: number): number | null {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!timer?.endsAt) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [timer?.endsAt]);
  if (!timer) return null;
  if (timer.endsAt === null) return timer.remainingMs ?? 0;
  return Math.max(0, timer.endsAt - (Date.now() + skew));
}

export function Clock({ state, skew, sound }: { state: ClientState; skew: number; sound?: boolean }) {
  const ms = useRemaining(state.timer, skew);
  const seconds = ms === null ? null : Math.ceil(ms / 1000);
  const paused = state.timer?.endsAt === null;
  useEffect(() => {
    if (sound && !paused && seconds !== null && seconds > 0 && seconds <= 5) playTick();
  }, [seconds]);
  if (seconds === null) return null;
  const text = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  return (
    <div class={`clock ${!paused && seconds <= 10 ? 'clock-low' : ''}`} role="timer" aria-label={`${text} left${paused ? ', paused' : ''}`}>
      {text}{paused && <small>Paused</small>}
    </div>
  );
}

/* ---------------------------------------------------------- shared pieces */

export function QrCode({ text }: { text: string }) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const size = qr.getModuleCount();
  let path = '';
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (qr.isDark(y, x)) path += `M${x} ${y}h1v1h-1z`;
  return (
    <svg class="qr" viewBox={`-3 -3 ${size + 6} ${size + 6}`} role="img" aria-label="QR code for the join link" shape-rendering="crispEdges">
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#f0ead8" /><path d={path} fill="#0b1020" />
    </svg>
  );
}

export function Button(props: {
  children: ComponentChildren; onClick?: () => unknown; kind?: 'main' | 'danger' | 'quiet';
  disabled?: boolean; submit?: boolean; small?: boolean; label?: string;
}) {
  const [busy, setBusy] = useState(false);
  const live = useRef(true);
  useEffect(() => () => void (live.current = false), []);
  return (
    <button
      type={props.submit ? 'submit' : 'button'}
      class={`btn ${props.kind ?? ''} ${props.small ? 'small' : ''}`}
      disabled={props.disabled || busy}
      aria-label={props.label}
      onClick={props.onClick && (async () => {
        setBusy(true);
        try {
          await props.onClick!();
        } finally {
          if (live.current) setBusy(false);
        }
      })}
    >{props.children}</button>
  );
}

/** Asks once more, in place, before doing something drastic. */
export function ConfirmButton({ children, ask, yes, onClick }: {
  children: ComponentChildren; ask: string; yes: string; onClick: () => unknown;
}) {
  const [asking, setAsking] = useState(false);
  if (!asking) return <Button kind="quiet" onClick={() => setAsking(true)}>{children}</Button>;
  return (
    <div class="confirm" role="group" aria-label={ask}>
      <p>{ask}</p>
      <Button kind="danger" onClick={async () => { await onClick(); setAsking(false); }}>{yes}</Button>
      <Button kind="quiet" onClick={() => setAsking(false)}>Cancel</Button>
    </div>
  );
}

export function RoleTag({ role }: { role: Role }) {
  return <span class={`tag ${role}`}>{roleText(role)}</span>;
}

/** A single- or multi-choice list of players with large touch targets. */
export function PlayerPicker({ state, ids, selected, onPick, note, tone, multi }: {
  state: ClientState; ids: string[]; selected: string[]; onPick: (id: string) => unknown;
  note?: (id: string) => ComponentChildren; tone?: 'danger'; multi?: boolean;
}) {
  return (
    <ul class={`picker ${tone ?? ''}`}>
      {ids.map((id) => {
        const on = selected.includes(id);
        return (
          <li key={id}>
            <button type="button" aria-pressed={on} class={on ? 'on' : ''} onClick={() => onPick(id)}>
              <span class="mark" aria-hidden="true">{on ? (multi ? '✓' : '●') : ''}</span>
              <span class="who">{nameOf(state, id)}</span>
              {note && <span class="note">{note(id)}</span>}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

export function PlayerList({ state, discreet, children }: {
  /** Leaves out the roles of the living, for a phone that others may glance at. */
  discreet?: boolean; state: ClientState; children?: (p: PlayerView) => ComponentChildren }) {
  return (
    <ul class="players">
      {state.players.map((p) => (
        <li key={p.id} class={p.alive ? '' : 'out'}>
          <span class={`dot ${p.connected ? 'up' : ''}`} role="img" aria-label={p.connected ? 'Connected' : 'Not connected'} />
          <span class="who">{p.name}{p.id === state.you?.id && <em> (you)</em>}{p.isHost && <em> host</em>}</span>
          <span class="tags">
            {p.shield && <span class="tag shield">Shield</span>}
            {p.out && <span class="tag">{OUT[p.out.how]}</span>}
            {p.role && p.id !== state.you?.id && !(discreet && p.alive) && <RoleTag role={p.role} />}
            {children?.(p)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function VoteSummary({ state, vote }: { state: ClientState; vote: VoteResult }) {
  const most = vote.tally[0]?.count ?? 1;
  return (
    <div class="tally">
      {vote.tally.map((t) => {
        const voters = vote.ballots && Object.entries(vote.ballots).filter(([, to]) => to === t.id).map(([from]) => nameOf(state, from));
        return (
          <div key={t.id} class="tally-row">
            <div class="tally-head"><strong>{nameOf(state, t.id)}</strong><span>{plural(t.count, 'vote')}</span></div>
            <div class="tally-bar" style={{ width: `${(t.count / most) * 100}%` }} />
            {voters && <p>{names(voters)}</p>}
          </div>
        );
      })}
      {vote.abstained > 0 && <p class="dim">{plural(vote.abstained, 'player')} did not vote.</p>}
    </div>
  );
}

/** Leaves by itself after a while, or as soon as the game moves on. */
export function BannerToast({ banner, phase }: { banner: Banner | null; phase: Phase }) {
  const [closed, setClosed] = useState(0);
  const latest = useRef(0);
  latest.current = banner?.id ?? 0;
  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setClosed(banner.id), 25_000);
    return () => clearTimeout(t);
  }, [banner?.id]);
  useEffect(() => () => setClosed(latest.current), [phase]);
  if (!banner || banner.id === closed) return null;
  const title = { announce: 'From the host', challenge: 'Challenge', shield: 'Challenge result', leave: 'A player left' }[banner.kind];
  return (
    <div class="banner" role="status" key={banner.id}>
      <div><strong>{title}</strong><p>{banner.text}</p></div>
      <button type="button" onClick={() => setClosed(banner.id)} aria-label="Dismiss">✕</button>
    </div>
  );
}

/** Hooded figure or candle. Drawn as one path each so they stay crisp at any size. */
export function RoleArt({ role }: { role: Role }) {
  return role === 'traitor' ? (
    <svg viewBox="0 0 100 100" class="art" aria-hidden="true">
      <path d="M50 6C30 14 24 34 24 50c0 8-10 20-14 44h80C86 70 76 58 76 50 76 34 70 14 50 6z" fill="currentColor" />
      <path d="M50 24c-12 5-16 18-16 28 0 12 8 22 16 24 8-2 16-12 16-24 0-10-4-23-16-28z" fill="#120a14" />
      <path d="M40 50l8 3-7 2zM60 50l-8 3 7 2z" fill="#f0b35a" />
    </svg>
  ) : (
    <svg viewBox="0 0 100 100" class="art" aria-hidden="true">
      <path d="M50 8c10 13 13 19 13 26a13 13 0 0 1-26 0c0-7 3-13 13-26z" fill="#f0b35a" />
      <path d="M50 22c5 7 6 10 6 13a6 6 0 0 1-12 0c0-3 1-6 6-13z" fill="#fff4d6" />
      <path d="M49 45h2v8h9v31h14v8H26v-8h14V53h9z" fill="currentColor" />
    </svg>
  );
}
