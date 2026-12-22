import type { ComponentChildren } from 'preact';
import { useState } from 'preact/hooks';
import {
  MIN_PLAYERS, MIN_PLAYERS_OVERRIDE, autoTraitors,
  type Phase, type Settings,
} from '../../../shared/protocol';
import { go } from '../main';
import { useRoom, type Room } from '../net';
import { forgetSeat, seatToken } from '../storage';
import { Button, ConfirmButton, PlayerList, PlayerPicker, QrCode, VoteSummary, nameOf, plural } from '../ui';
import { Connecting, Replaced, RoomClosed } from './join';
import { Frame, GameOver, PlayerPhase, Reveal, phaseTitle } from './player';

export function HostPage({ code }: { code: string }) {
  const token = seatToken(code, 'host');
  if (!token) return <NotHost code={code} />;
  return <HostRoom code={code} token={token} />;
}

function NotHost({ code }: { code: string }) {
  return (
    <main class="page landing" data-sky="night">
      <h1>You are not the host</h1>
      <p class="lead">To host from this device, open the host link that you copied from the dashboard.</p>
      <Button kind="main" onClick={() => go(`/j/${code}`)}>Join as a player</Button>
      <Button onClick={() => go('/')}>Go to the start</Button>
    </main>
  );
}

function HostRoom({ code, token }: { code: string; token: string }) {
  const room = useRoom(code, token);
  const [tab, setTab] = useState<'seat' | 'host'>('seat');
  if (room.ended === 'replaced') return <Replaced />;
  if (room.ended) {
    forgetSeat(code, 'host');
    if (room.ended === 'closed' || room.ended === 'gone') return <RoomClosed byHost={room.ended === 'closed'} />;
    return <NotHost code={code} />;
  }
  if (!room.state) return <Connecting />;
  const s = room.state;
  const playing = s.you !== null && s.phase !== 'LOBBY' && s.phase !== 'GAME_OVER';
  const waiting = s.host!.decision !== null;

  return (
    <Frame room={room} kind="host" title={phaseTitle(s)}>
      {playing && (
        <nav class="tabs" aria-label="Your view">
          <button type="button" aria-pressed={tab === 'seat'} onClick={() => setTab('seat')}>My seat</button>
          <button type="button" aria-pressed={tab === 'host'} onClick={() => setTab('host')}>Host controls{waiting && ' •'}</button>
        </nav>
      )}
      {playing && tab === 'seat' ? (
        <main key={`${s.phase}${s.round}`} class="stage">
          {!s.you!.alive && <p class="spectator">You are out of the game, but you are still the host.</p>}
          <PlayerPhase room={room} />
        </main>
      ) : s.phase === 'LOBBY' ? <Lobby room={room} token={token} /> : <Dashboard room={room} token={token} />}
    </Frame>
  );
}

function Panel({ title, children, wide }: { title: string; children: ComponentChildren; wide?: boolean }) {
  return <section class={`panel ${wide ? 'wide' : ''}`}><h2>{title}</h2>{children}</section>;
}

/* ------------------------------------------------------------------ lobby */

function Lobby({ room, token }: { room: Room; token: string }) {
  const s = room.state!;
  const n = s.players.length;
  const [small, setSmall] = useState(false);
  const min = small ? MIN_PLAYERS_OVERRIDE : MIN_PLAYERS;
  const tooMany = s.traitorCount * 2 >= n;
  return (
    <main class="board">
      <Panel title="Invite">
        <Invite code={s.code} />
      </Panel>
      <Panel title={plural(n, 'guest')}>
        {n === 0 && <p class="dim">Nobody yet. Share the link to get started.</p>}
        <PlayerList state={s}>{(p) => (
          <Button small kind="quiet" label={`Remove ${p.name}`} onClick={() => room.act(p.isHost ? { t: 'host.seat', name: null } : { t: 'host.kick', playerId: p.id })}>
            {p.isHost ? 'Give up seat' : 'Remove'}
          </Button>
        )}</PlayerList>
        {!s.you && <TakeSeat room={room} />}
        <hr />
        {n < MIN_PLAYERS && (
          <Check label={`Test game: allow ${MIN_PLAYERS_OVERRIDE} or 5 players`} on={small} onChange={setSmall} />
        )}
        <Button kind="main" disabled={n < min || tooMany} onClick={() => room.act({ t: 'host.start', allowSmall: small })}>
          {n < min ? `Waiting for ${min - n} more` : `Start with ${plural(n, 'player')}`}
        </Button>
        {n >= min && <p class="dim">{tooMany
          ? `${s.traitorCount} Traitors is too many for ${n} players. Lower it in the settings.`
          : `${plural(s.traitorCount, 'player')} will be ${s.traitorCount === 1 ? 'a Traitor' : 'Traitors'}.`}</p>}
      </Panel>
      <Panel title="The Great Hall"><TvSwitch room={room} /></Panel>
      <Panel title="Settings"><SettingsForm room={room} /></Panel>
      <Panel title="Room">
        <HostLink code={s.code} token={token} />
        <hr />
        <CloseGame room={room} />
      </Panel>
    </main>
  );
}

function CloseGame({ room }: { room: Room }) {
  return (
    <>
      <p class="dim">Finished here, or is someone else hosting next? Closing sends everyone, and the TV, back to the start.</p>
      <ConfirmButton ask="Close this game for everyone? It cannot be reopened." yes="Close for everyone" onClick={() => room.act({ t: 'host.close' })}>Close this game</ConfirmButton>
    </>
  );
}

function CopyButton({ text, children, main }: { text: string; children: string; main?: boolean }) {
  const [done, setDone] = useState<'ok' | 'no' | null>(null);
  return (
    <Button kind={main ? 'main' : undefined} onClick={async () => {
      await navigator.clipboard.writeText(text).then(() => setDone('ok'), () => setDone('no'));
      setTimeout(() => setDone(null), 2000);
    }}>{done === 'ok' ? 'Copied' : done === 'no' ? 'Copy failed' : children}</Button>
  );
}

function Invite({ code }: { code: string }) {
  const link = `${location.origin}/j/${code}`;
  return (
    <div class="invite">
      <QrCode text={link} />
      <div>
        <p class="big-code">{code}</p>
        <p class="dim break">{link}</p>
        <div class="row">
          <CopyButton main text={link}>Copy link</CopyButton>
          {'share' in navigator && (
            <Button onClick={() => navigator.share({ title: 'Traitors Night', text: `Join my game of Traitors Night. Code: ${code}`, url: link }).catch(() => {})}>Share</Button>
          )}
        </div>
      </div>
    </div>
  );
}

function TvSwitch({ room }: { room: Room }) {
  const s = room.state!;
  const tvs = s.host!.tvs;
  return (
    <>
      <Check label="Show the Great Hall on a TV" hint="For playing in one room. A shared screen that is safe for everyone to see. You stay in control from here." on={s.tv}
        onChange={(on) => room.act({ t: 'host.tv', on })} />
      {s.tv && (tvs > 0 ? <p><span class="tag yes">Connected</span> It never shows a secret, so leave it up all game.</p> : (
        <>
          <p>In the TV's web browser, open <b class="break">{location.host}/tv</b> and enter <b class="code">{s.code}</b>.</p>
          <p class="dim">Laptop plugged into the TV? Open it there, or in a new window here.</p>
          <a class="btn" href={`/tv/${s.code}`} target="_blank" rel="noopener">Open the Great Hall here</a>
        </>
      ))}
    </>
  );
}

function HostLink({ code, token }: { code: string; token: string }) {
  return (
    <>
      <p class="dim">Opens this dashboard on another device. Keep it to yourself: anyone who has it controls the game.</p>
      <CopyButton text={`${location.origin}/h/${code}#${token}`}>Copy host link</CopyButton>
    </>
  );
}

function TakeSeat({ room }: { room: Room }) {
  const [name, setName] = useState('');
  return (
    <form class="inline" onSubmit={(e) => {
      e.preventDefault();
      void room.act({ t: 'host.seat', name });
    }}>
      <label for="host-name">Want to play too? Roles are hidden from you until you are out.</label>
      <div class="row">
        <input id="host-name" value={name} maxLength={20} placeholder="Your name" onInput={(e) => setName(e.currentTarget.value)} />
        <Button submit disabled={name.trim().length < 2}>Take a seat</Button>
      </div>
    </form>
  );
}

function Check({ label, hint, on, onChange }: { label: string; hint?: string; on: boolean; onChange: (on: boolean) => unknown }) {
  return (
    <label class="check">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.currentTarget.checked)} />
      <span>{label}{hint && <small>{hint}</small>}</span>
    </label>
  );
}

const duration = (s: number) => (s < 60 ? `${s} seconds` : s % 60 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s / 60} min`);

function SettingsForm({ room }: { room: Room }) {
  const s = room.state!;
  const set = (patch: Partial<Settings>) => room.act({ t: 'host.settings', patch });
  const pick = <K extends keyof Settings>(key: K, label: string, options: [Settings[K], string][]) => (
    <label class="field">
      <span>{label}</span>
      <select value={String(s.settings[key])} onChange={(e) => {
        const chosen = options.find(([v]) => String(v) === e.currentTarget.value);
        if (chosen) void set({ [key]: chosen[0] } as Partial<Settings>);
      }}>
        {options.map(([v, text]) => <option key={String(v)} value={String(v)}>{text}</option>)}
      </select>
    </label>
  );
  const times = (list: number[]) => list.map((n): [number, string] => [n, duration(n)]);
  const flag = (key: 'recruitment' | 'shields' | 'revealRoles' | 'publicVotes' | 'finale', label: string, hint: string) =>
    <Check label={label} hint={hint} on={s.settings[key]} onChange={(on) => set({ [key]: on })} />;
  return (
    <div class="settings">
      {pick('traitors', 'Traitors', [
        [null, `Automatic (${autoTraitors(s.players.length)})`],
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n): [number, string] => [n, String(n)]),
      ])}
      {pick('discussionSeconds', 'Discussion', times([60, 120, 180, 300, 480, 600, 900, 1200]))}
      {pick('voteSeconds', 'Vote', times([30, 60, 90, 120, 180, 300]))}
      {pick('nightSeconds', 'Night', times([30, 60, 90, 120, 180]))}
      {pick('revealSeconds', 'Reveals stay up for', times([15, 30, 45, 60, 120]))}
      {pick('tieBreak', 'If a revote ties too', [['host', 'Host decides'], ['random', 'Fate decides'], ['none', 'Nobody is banished']])}
      {pick('nightFallback', 'If the Traitors run out of time', [['random', 'Fate chooses'], ['host', 'Host chooses']])}
      {flag('revealRoles', 'Reveal roles of the fallen', 'Everyone learns what a player was when they leave.')}
      {flag('publicVotes', 'Public votes', 'Show who voted for whom once a vote closes.')}
      {flag('shields', 'Shields', 'You can protect players from the next murder.')}
      {flag('recruitment', 'Recruitment', 'The last Traitor may invite a Faithful to switch sides.')}
      {flag('finale', 'Finale', 'With 3 or 4 left, one last vote decides the game.')}
    </div>
  );
}

/* -------------------------------------------------------------- dashboard */

const NEXT: Partial<Record<Phase, string>> = {
  ROLE_REVEAL: 'Begin the first day',
  DAY_DISCUSSION: 'Open the vote',
  VOTE: 'Close the vote',
  BANISH_REVEAL: 'Continue',
  NIGHT: 'End the night',
  DAWN_REVEAL: 'Continue',
};

function Dashboard({ room, token }: { room: Room; token: string }) {
  const s = room.state!;
  const h = s.host!;
  if (s.phase === 'GAME_OVER') {
    return (
      <main class="stage">
        <Button kind="main" onClick={() => room.act({ t: 'host.rematch' })}>Play again with these players</Button>
        <GameOver state={s} />
        <CloseGame room={room} />
      </main>
    );
  }
  const canShield = s.settings.shields && s.phase !== 'NIGHT';
  return (
    <main class="board">
      <Panel title="Now">
        <NowPlaying room={room} />
      </Panel>

      <Panel title={`${s.players.filter((p) => p.alive).length} of ${s.players.length} alive`}>
        {h.canShowRoles
          ? <Check label="Show roles and secrets" on={h.showRoles} onChange={(on) => room.act({ t: 'host.showRoles', on })} />
          : <p class="dim">Roles are hidden while you are playing.</p>}
        <PlayerList state={s}>{(p) => (
          <>
            {p.id === h.headId && <span class="tag traitor">Head</span>}
            {s.phase === 'ROLE_REVEAL' && <span class={`tag ${h.seen.includes(p.id) ? 'yes' : ''}`}>{h.seen.includes(p.id) ? 'Has looked' : 'Not looked'}</span>}
            {s.phase === 'VOTE' && !s.vote!.awaitingHost && p.alive && <span class={`tag ${h.voted.includes(p.id) ? 'yes' : ''}`}>{h.voted.includes(p.id) ? 'Voted' : 'Not voted'}</span>}
            {canShield && p.alive && (
              <Button small kind="quiet" label={`${p.shield ? 'Remove the shield from' : 'Give a shield to'} ${p.name}`}
                onClick={() => room.act({ t: 'host.shield', playerId: p.id, on: !p.shield })}>{p.shield ? 'Unshield' : 'Shield'}</Button>
            )}
          </>
        )}</PlayerList>
      </Panel>

      <Panel title="Challenge"><Challenge room={room} /></Panel>
      <Panel title="Announce"><Announce room={room} /></Panel>
      {s.settings.recruitment && <Panel title="Recruitment"><Recruitment room={room} /></Panel>}

      <Panel title="Event log">
        <ul class="log">
          {[...h.log].reverse().map((e) => <li key={e.id} class={`log-${e.kind}`}>{e.text}{e.secret && <span class="tag">Secret</span>}</li>)}
        </ul>
      </Panel>
      <Panel title="The Great Hall"><TvSwitch room={room} /></Panel>
      <Panel title="Room">
        <HostLink code={s.code} token={token} />
        <hr />
        <ConfirmButton ask="End the game now and reveal every role?" yes="End the game" onClick={() => room.act({ t: 'host.forceEnd' })}>End the game early</ConfirmButton>
        <hr />
        <CloseGame room={room} />
      </Panel>
    </main>
  );
}

function NowPlaying({ room }: { room: Room }) {
  const s = room.state!;
  const h = s.host!;
  const paused = s.timer?.endsAt === null;
  return (
    <>
      {h.decision ? <Decision room={room} /> : (
        <>
          <p>{{
            ROLE_REVEAL: `${h.seen.length} of ${s.players.length} have seen their role.`,
            DAY_DISCUSSION: s.finalRound ? 'The final day. The next vote decides everything.' : 'Everyone is talking. The vote opens when the clock runs out.',
            VOTE: `${s.vote?.votesIn} of ${s.vote?.votesOf} votes are in.`,
            BANISH_REVEAL: '', DAWN_REVEAL: '',
            NIGHT: 'Ask everyone to be silent. The night ends once the Traitors have confirmed, or when the clock runs out.',
            LOBBY: '', GAME_OVER: '',
          }[s.phase]}</p>
          {s.reveal && <Reveal state={s} />}
          {h.night && Object.entries(h.night.choices).map(([who, to]) => (
            <p key={who} class="dim">{nameOf(s, who)} chose {nameOf(s, to)}{h.night!.confirmed.includes(who) && ', confirmed'}.</p>
          ))}
          <Button kind="main" onClick={() => room.act({ t: 'host.advance', from: s.phase })}>{NEXT[s.phase]}</Button>
        </>
      )}
      <div class="row">
        <Button onClick={() => room.act({ t: paused ? 'host.resume' : 'host.pause' })}>{paused ? 'Resume' : 'Pause'}</Button>
        <Button onClick={() => room.act({ t: 'host.extend', seconds: 30 })}>+30 s</Button>
        <Button onClick={() => room.act({ t: 'host.extend', seconds: 120 })}>+2 min</Button>
      </div>
      {s.phase === 'VOTE' && s.vote!.stage === 2 && s.lastVote && <><h3>{s.vote!.awaitingHost ? 'Revote' : 'First vote'}</h3><VoteSummary state={s} vote={s.lastVote} /></>}
    </>
  );
}

function Decision({ room }: { room: Room }) {
  const s = room.state!;
  const d = s.host!.decision!;
  const [target, setTarget] = useState<string | null>(null);
  if (d.kind === 'tie') {
    return (
      <div class="decision">
        <p><b>Tied twice. You decide who is banished.</b></p>
        <PlayerPicker state={s} ids={d.options} selected={target ? [target] : []} onPick={setTarget} />
        <Button kind="main" disabled={!target} onClick={() => room.act({ t: 'host.pickBanish', playerId: target! })}>{target ? `Banish ${nameOf(s, target)}` : 'Choose someone'}</Button>
        <p class="dim">If you do not choose in time, fate will.</p>
      </div>
    );
  }
  return (
    <div class="decision">
      <p><b>The Traitors did not choose. You can choose for them.</b></p>
      {d.options
        ? <>
            <PlayerPicker state={s} ids={d.options} selected={target ? [target] : []} tone="danger" onPick={setTarget} />
            <Button kind="danger" disabled={!target} onClick={() => room.act({ t: 'host.pickVictim', playerId: target })}>{target ? `Murder ${nameOf(s, target)}` : 'Choose someone'}</Button>
          </>
        : <p class="dim">Turn on "Show roles and secrets" to choose. The list would give the Traitors away.</p>}
      <Button onClick={() => room.act({ t: 'host.pickVictim', playerId: null })}>Let fate choose</Button>
    </div>
  );
}

function Challenge({ room }: { room: Room }) {
  const s = room.state!;
  const [text, setText] = useState('');
  const [winners, setWinners] = useState<string[]>([]);
  if (s.phase === 'NIGHT') return <p class="dim">Challenges wait until morning.</p>;
  if (!s.challenge) {
    return (
      <form class="inline" onSubmit={async (e) => {
        e.preventDefault();
        if (await room.act({ t: 'host.challenge', text })) setText('');
      }}>
        <label for="challenge">Describe a task for everyone. It shows on every screen.</label>
        <textarea id="challenge" rows={3} maxLength={280} value={text} placeholder="First to name five castles in Scotland"
          onInput={(e) => setText(e.currentTarget.value)} />
        <Button submit disabled={!text.trim()}>Start the challenge</Button>
      </form>
    );
  }
  return (
    <>
      <p><b>{s.challenge}</b></p>
      <p class="dim">{s.settings.shields ? 'Pick the winners. Each gets a shield for the coming night.' : 'Pick the winners.'}</p>
      <PlayerPicker multi state={s} ids={s.players.filter((p) => p.alive).map((p) => p.id)} selected={winners}
        onPick={(id) => setWinners(winners.includes(id) ? winners.filter((w) => w !== id) : [...winners, id])} />
      <Button onClick={async () => { if (await room.act({ t: 'host.challengeEnd', winnerIds: winners })) setWinners([]); }}>
        {winners.length ? `Announce ${plural(winners.length, 'winner')}` : 'End with no winner'}
      </Button>
    </>
  );
}

function Announce({ room }: { room: Room }) {
  const [text, setText] = useState('');
  return (
    <form class="inline" onSubmit={async (e) => {
      e.preventDefault();
      if (await room.act({ t: 'host.announce', text })) setText('');
    }}>
      <label for="announce">Shows as a banner on every screen.</label>
      <textarea id="announce" rows={2} maxLength={280} value={text} onInput={(e) => setText(e.currentTarget.value)} />
      <Button submit disabled={!text.trim()}>Send to everyone</Button>
    </form>
  );
}

function Recruitment({ room }: { room: Room }) {
  const s = room.state!;
  const [asked, setAsked] = useState<number | null>(null);
  const queued = s.host!.recruitQueued || asked === s.round;
  return (
    <>
      <p class="dim">Opens by itself when one Traitor remains. You can also open it for {s.phase === 'NIGHT' ? 'tonight' : 'the next night'}. It stays shut when a yes would end the game on the spot.</p>
      <Button disabled={queued} onClick={async () => { if (await room.act({ t: 'host.recruit' })) setAsked(s.round); }}>
        {queued ? 'Requested' : 'Allow a recruitment'}
      </Button>
    </>
  );
}
