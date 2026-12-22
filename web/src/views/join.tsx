import { useState } from 'preact/hooks';
import { useHumanCheck } from '../human';
import { go } from '../main';
import { joinRoom, useRoom, type Ending } from '../net';
import { unlockSound } from '../sound';
import { forgetSeat, saveSeat, seatToken } from '../storage';
import { Button, Castle } from '../ui';
import { PlayerScreen } from './player';

export function JoinPage({ code }: { code: string }) {
  const [token, setToken] = useState(() => seatToken(code, 'player'));
  const [notice, setNotice] = useState<string | null>(null);
  const [over, setOver] = useState<'closed' | 'gone' | null>(null);

  if (over) return <RoomClosed byHost={over === 'closed'} />;
  if (token) {
    return (
      <PlayerRoom code={code} token={token} onLost={(why) => {
        forgetSeat(code, 'player');
        if (why === 'left') return go('/');
        setToken(null);
        if (why === 'closed' || why === 'gone') return setOver(why);
        setNotice(why === 'kicked'
          ? 'You are no longer in this room. You can join again under a new name.'
          : 'Your seat in this room is gone. Join again to get a new one.');
      }} />
    );
  }
  return <JoinForm code={code} notice={notice} onJoined={(t) => {
    saveSeat(code, 'player', t);
    setToken(t);
  }} />;
}

function JoinForm({ code, notice, onJoined }: { code: string; notice: string | null; onJoined: (token: string) => void }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const human = useHumanCheck('join');
  return (
    <main class="page landing" data-sky="night">
      <div class="sky" aria-hidden="true"><i class="moon" /></div>
      <Castle players={[]} />
      <h1>You are invited</h1>
      <p class="lead">Game <b class="code">{code}</b></p>
      {(error ?? notice) && <p class="alert" role="alert">{error ?? notice}</p>}
      <form class="join" onSubmit={async (e) => {
        e.preventDefault();
        unlockSound();
        setBusy(true);
        try {
          onJoined((await joinRoom(code, name, human.token)).playerToken);
        } catch (err) {
          setError((err as Error).message);
          setBusy(false);
          human.renew();
        }
      }}>
        <label for="name">Your name, as the others know you</label>
        <input id="name" value={name} maxLength={20} autocomplete="nickname" autofocus enterkeyhint="go"
          onInput={(e) => setName(e.currentTarget.value)} />
        {human.element}
        <Button submit kind="main" disabled={busy || !human.ready || name.trim().length < 2}>{human.ready ? 'Enter the castle' : human.waiting}</Button>
      </form>
      {seatToken(code, 'host') && (
        <p class="dim">You are hosting this game. <a href={`/h/${code}`} onClick={(e) => { e.preventDefault(); go(`/h/${code}`); }}>Open the host dashboard</a></p>
      )}
      <p class="dim"><a href="/" onClick={(e) => { e.preventDefault(); go('/'); }}>Use a different code</a></p>
    </main>
  );
}

function PlayerRoom({ code, token, onLost }: { code: string; token: string; onLost: (why: Ending) => void }) {
  const room = useRoom(code, token);
  if (room.ended === 'replaced') return <Replaced />;
  if (room.ended) {
    queueMicrotask(() => onLost(room.ended!));
    return null;
  }
  return <PlayerScreen room={room} />;
}

/** The end of the road for host and players alike. From the start page, anyone can host the next game. */
export function RoomClosed({ byHost }: { byHost: boolean }) {
  return (
    <main class="page landing" data-sky="night">
      <Castle players={[]} />
      <h1>This game is closed</h1>
      <p class="lead">{byHost ? 'Anyone can host the next one.' : 'Its room is gone. Rooms also close after 24 hours without activity.'}</p>
      <Button kind="main" onClick={() => go('/')}>Host or join another game</Button>
    </main>
  );
}

export function Replaced() {
  return (
    <main class="page landing" data-sky="night">
      <h1>Open in another tab</h1>
      <p class="lead">This game is now running in a different tab or on another device.</p>
      <Button kind="main" onClick={() => location.reload()}>Play here instead</Button>
    </main>
  );
}

export function Connecting() {
  return (
    <main class="page landing" data-sky="night" aria-busy="true">
      <Castle players={[]} />
      <p class="lead">Crossing the drawbridge…</p>
    </main>
  );
}
