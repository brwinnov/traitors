/** The shared screen: a TV or projector in the room. It shows only what everyone may know. */
import type { ComponentChildren } from 'preact';
import { useEffect, useState } from 'preact/hooks';
import { CODE_LENGTH, type ClientState } from '../../../shared/protocol';
import { go } from '../main';
import { useRoom } from '../net';
import { unlockSound } from '../sound';
import { BannerToast, Button, Castle, Clock, QrCode, RoleTag, VoteSummary, nameOf, names, plural } from '../ui';
import { Connecting } from './join';
import { Reveal, SKY, phaseTitle, useStage } from './player';

export function TvEntry({ problem, onEnter = (code) => go(`/tv/${code}`) }: { problem?: string; onEnter?: (code: string) => void }) {
  const [code, setCode] = useState('');
  return (
    <main class="page landing" data-sky="night">
      <div class="sky" aria-hidden="true"><i class="moon" /></div>
      <Castle players={[]} />
      <h1>The Great Hall</h1>
      <p class="lead">{problem ?? 'The shared screen for playing in one room. Everyone plays on their own phone.'}</p>
      <form class="join" onSubmit={(e) => {
        e.preventDefault();
        unlockSound(); // browsers want a press before they allow sound
        if (code.length === CODE_LENGTH) onEnter(code);
      }}>
        <label for="code">Game code, from the host's phone</label>
        <div class="row">
          <input id="code" class="code-input" value={code} placeholder="ABC234" autofocus autocomplete="off" autocapitalize="characters" spellcheck={false}
            onInput={(e) => setCode(e.currentTarget.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH))} />
          <Button submit kind="main" disabled={code.length !== CODE_LENGTH}>Enter the hall</Button>
        </div>
      </form>
    </main>
  );
}

export function TvPage({ code }: { code: string }) {
  const [attempt, setAttempt] = useState(0);
  return <Tv key={attempt} code={code} again={() => setAttempt((n) => n + 1)} />;
}

function Tv({ code, again }: { code: string; again: () => void }) {
  const room = useRoom(code, null);
  const off = room.ended === 'tv_off';
  // Nobody wants to walk back to the TV, so it keeps asking until the host turns it on.
  useEffect(() => {
    if (!off) return;
    const t = setTimeout(again, 4000);
    return () => clearTimeout(t);
  }, [off]);

  if (off) {
    return (
      <main class="page landing" data-sky="night">
        <Castle players={[]} />
        <h1>Almost there</h1>
        <p class="lead">Host of game {code}: turn on "Show the Great Hall on a TV" on your phone. This screen joins by itself.</p>
        <Button kind="quiet" onClick={() => go('/tv')}>Use a different code</Button>
      </main>
    );
  }
  // The address does not change when the same code is typed again, so that needs a nudge.
  const enter = (next: string) => (next === code ? again() : go(`/tv/${next}`));
  if (room.ended === 'closed') return <TvEntry onEnter={enter} problem="That game is closed. For the next one, enter its code from the new host's phone." />;
  if (room.ended === 'replaced') return <TvEntry onEnter={enter} problem="Other screens took over this game. Enter the code to show it here again." />;
  if (room.ended) return <TvEntry onEnter={enter} problem={`There is no game with the code ${code}. Check it on the host's phone.`} />;
  if (!room.state) return <Connecting />;
  return <Board state={room.state} skew={room.skew} online={room.online} />;
}

function Board({ state: s, skew, online }: { state: ClientState; skew: number; online: boolean }) {
  const [sound, toggleSound] = useStage('tv', s);
  // Sizes follow the screen, so it reads the same on a small TV and a large projector.
  useEffect(() => {
    document.documentElement.classList.add('tv-root');
    return () => document.documentElement.classList.remove('tv-root');
  }, []);
  return (
    <div class="page tv" data-sky={SKY[s.phase]}>
      <div class="sky" aria-hidden="true">{s.phase !== 'LOBBY' && <i class="moon" />}</div>
      <header class="bar">
        <span class="code">{s.code}</span>
        <span class={`link ${online ? '' : 'bad'}`} role="status">{online ? '' : 'Reconnecting…'}</span>
        <button type="button" class="icon-btn" aria-pressed={sound} onClick={toggleSound}>Sound {sound ? 'on' : 'off'}</button>
        {document.fullscreenEnabled && (
          <button type="button" class="icon-btn" onClick={() => {
            unlockSound();
            void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
          }}>Full screen</button>
        )}
        {/* Only takes this screen out. The game goes on, and its code brings the screen back. */}
        <button type="button" class="icon-btn" onClick={() => go('/tv')}>Leave game</button>
      </header>
      {s.phase === 'LOBBY' ? (
        <div class="tv-side tv-join">
          <QrCode text={`${location.origin}/j/${s.code}`} />
          <p class="big-code">{s.code}</p>
        </div>
      ) : (
        <div class="tv-side">
          <Castle players={s.players} slow={s.phase === 'BANISH_REVEAL' || s.phase === 'DAWN_REVEAL'} />
          <h1>{phaseTitle(s)}</h1>
          <Clock state={s} skew={skew} sound={sound} />
        </div>
      )}
      <main key={`${s.phase}${s.round}${s.vote?.stage ?? 0}`} class={`tv-main stage ${s.players.length > 12 ? 'full' : ''}`}><BoardPhase state={s} /></main>
      {/* A running challenge already has its own place on the board. */}
      <BannerToast phase={s.phase} banner={s.banner?.text === s.challenge ? null : s.banner} />
    </div>
  );
}

function BoardPhase({ state: s }: { state: ClientState }) {
  const alive = s.players.filter((p) => p.alive);
  switch (s.phase) {
    case 'LOBBY':
      return (
        <>
          <h1>{phaseTitle(s)}</h1>
          <p class="tv-lead">Scan to join, or open <b>{location.host}</b> on your phone and enter the code.</p>
          <h2>{s.players.length ? plural(s.players.length, 'guest') : 'Waiting for the first guest'}</h2>
          <Guests state={s} />
        </>
      );
    case 'ROLE_REVEAL':
      return <Say text="Look at your phone.">Tap the card to see your role, and let nobody else see it. The first day begins when everyone has looked.</Say>;
    case 'DAY_DISCUSSION':
      return (
        <>
          {s.challenge
            ? <section class="panel challenge"><h2>Challenge</h2><p class="tv-lead">{s.challenge}</p></section>
            : <p class="tv-lead">{s.finalRound ? 'One last vote. If a Traitor is still here afterwards, the Traitors win.' : 'Who is lying? Talk it through.'}</p>}
          <h2>{alive.length} still in the castle</h2>
          <Guests state={s} />
        </>
      );
    case 'VOTE': {
      const v = s.vote!;
      if (v.awaitingHost) return <Say text="Tied again.">The host is deciding between {names(v.candidates.map((id) => nameOf(s, id)))}.</Say>;
      return (
        <>
          <p class="tv-lead">{v.stage === 2
            ? <>A tie between <b>{names(v.candidates.map((id) => nameOf(s, id)))}</b>. Vote again on your phone.</>
            : 'Vote on your phone. Who should be banished?'}</p>
          <p class="tv-votes"><b>{v.votesIn}</b> of {v.votesOf} votes are in</p>
          {v.stage === 2 && s.lastVote ? <section class="panel"><h2>First vote</h2><VoteSummary state={s} vote={s.lastVote} /></section> : <Guests state={s} />}
        </>
      );
    }
    case 'BANISH_REVEAL':
    case 'DAWN_REVEAL':
      return <Reveal state={s} />;
    case 'NIGHT':
      return <Say text="Silence.">Everyone, look only at your own phone and keep tapping. The Traitors are choosing.</Say>;
    case 'GAME_OVER':
      return (
        <>
          <p class="tv-lead">{{
            faithful: 'No Traitor is left in the castle.',
            traitors: 'The castle belongs to them now.',
            stopped: 'The host called it a night.',
          }[s.winner!]}</p>
          <Guests state={s} />
          <p class="tv-note">The full story, with every vote and secret, is on your phone.</p>
        </>
      );
  }
}

function Say({ text, children }: { text: string; children: ComponentChildren }) {
  return <div class="tv-say"><p class="reveal-name">{text}</p><p class="tv-lead">{children}</p></div>;
}

function Guests({ state: s }: { state: ClientState }) {
  return (
    <ul class={`tv-guests ${s.players.length > 12 ? 'many' : ''}`}>
      {s.players.map((p) => (
        <li key={p.id} class={p.alive ? '' : 'out'}>
          <span class="who">{p.name}</span>
          {p.shield && <span class="tag shield">Shield</span>}
          {p.role && <RoleTag role={p.role} />}
        </li>
      ))}
    </ul>
  );
}
