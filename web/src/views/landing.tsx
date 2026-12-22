import { useState } from 'preact/hooks';
import { CODE_LENGTH } from '../../../shared/protocol';
import { useHumanCheck } from '../human';
import { go } from '../main';
import { createRoom } from '../net';
import { unlockSound } from '../sound';
import { lastSeat, saveSeat } from '../storage';
import { Button, Castle } from '../ui';

const GUESTS = Array.from({ length: 11 }, (_, i) => ({
  id: String(i), name: '', alive: i !== 6 && i !== 9, connected: true, isHost: false, shield: false, out: null, left: false,
}));

export function Landing() {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const human = useHumanCheck('host');
  const last = lastSeat();
  const ready = code.length === CODE_LENGTH;

  return (
    <main class="page landing" data-sky="night">
      <div class="sky" aria-hidden="true"><i class="moon" /></div>
      <Castle players={GUESTS} />
      <h1>Traitors Night</h1>
      <p class="lead">Get your friends on a call. Some of them are lying to you.</p>

      {error && <p class="alert" role="alert">{error}</p>}
      {last && (
        <Button kind="main" onClick={() => go(`/${last.kind === 'host' ? 'h' : 'j'}/${last.code}`)}>
          Return to game {last.code}
        </Button>
      )}

      <form class="join" onSubmit={(e) => {
        e.preventDefault();
        if (ready) go(`/j/${code}`);
      }}>
        <label for="code">Join with a code</label>
        <div class="row">
          <input id="code" class="code-input" value={code} placeholder="ABC234" autocomplete="off" autocapitalize="characters"
            spellcheck={false} enterkeyhint="go"
            onInput={(e) => {
              const clean = e.currentTarget.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, CODE_LENGTH);
              e.currentTarget.value = clean;
              setCode(clean);
            }} />
          <Button submit kind={last ? undefined : 'main'} disabled={!ready}>Join</Button>
        </div>
      </form>

      <div class="or"><span>or</span></div>
      {human.element}
      <Button disabled={!human.ready} onClick={async () => {
        unlockSound();
        try {
          const { code, hostToken } = await createRoom(human.token);
          saveSeat(code, 'host', hostToken);
          go(`/h/${code}`);
        } catch (e) {
          setError((e as Error).message);
          human.renew();
        }
      }}>{human.ready ? 'Host a game' : human.waiting}</Button>

      <details class="how">
        <summary>How it works</summary>
        <ol>
          <li>Get 6 to 20 friends on a voice call, or together in one room.</li>
          <li>The host taps "Host a game" and shares the link, the code or the QR code. Everyone joins on their own phone or computer.</li>
          <li>A few players are secretly Traitors. By day, everyone argues and votes someone out. By night, the Traitors murder.</li>
          <li>The Faithful win by banishing every Traitor. The Traitors win once they are half of those left.</li>
        </ol>
        <h2>In one room, with a TV</h2>
        <p>A TV or projector can be the Great Hall, a shared game board that never shows a secret.</p>
        <ol>
          <li>The host turns on "Show the Great Hall on a TV" in the host controls.</li>
          <li>In the TV's web browser, open <a href="/tv" onClick={(e) => { e.preventDefault(); go('/tv'); }}>{location.host}/tv</a> and enter the game code.</li>
          <li>Everyone scans the QR code on the TV and plays on their own phone. The host stays in control from theirs.</li>
        </ol>
        <p><a href="https://github.com/brwinnov/traitors/blob/main/HOW_TO_PLAY.md" rel="noreferrer">Read the full guide</a></p>
      </details>
      {/* The AGPL asks that everyone who plays over the network can get the source. */}
      <p class="dim"><a href="https://github.com/brwinnov/traitors" rel="noreferrer">Source code</a>, free under the AGPL-3.0</p>
      <a class="stats-link" href="/stats" aria-label="Stats and version" title="Stats and version" onClick={(e) => { e.preventDefault(); go('/stats'); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 20v-7M12 20V5M19 20v-10" /></svg>
      </a>
    </main>
  );
}
