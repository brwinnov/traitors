import { useEffect, useState } from 'preact/hooks';
import type { StatsView, Tally } from '../../../shared/stats';
import { go } from '../main';
import { Button } from '../ui';

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
function countryName(code: string): string {
  // Cloudflare uses XX and T1 for "unknown" and Tor.
  if (!/^[A-Z]{2}$/.test(code) || code === 'XX') return 'Unknown';
  return countryNames.of(code) ?? code;
}
const dateText = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });

export function StatsPage() {
  const [stats, setStats] = useState<StatsView | null>(null);
  const [failed, setFailed] = useState(false);
  const load = () => {
    setFailed(false);
    return fetch('/api/stats')
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then(setStats, () => setFailed(true));
  };
  useEffect(() => void load(), []);

  return (
    <div class="page host stats" data-sky="night">
      <div class="sky" aria-hidden="true"><i class="moon" /></div>
      <header class="bar">
        <a href="/" onClick={(e) => { e.preventDefault(); go('/'); }}>Back to the game</a>
      </header>
      <h1>Who has visited</h1>
      {failed && <><p class="alert" role="alert">The stats could not be loaded.</p><Button onClick={load}>Try again</Button></>}
      {!stats && !failed && <p class="lead" aria-busy="true">Counting…</p>}
      {stats && <Report s={stats} />}
      <About />
    </div>
  );
}

function About() {
  const { version, builtAt, commit } = __BUILD__;
  return (
    <section class="panel about">
      <h2>About this site</h2>
      <dl>
        <dt>Version</dt>
        <dd>{commit ? <a href={`https://github.com/brwinnov/traitors/commit/${commit}`} rel="noreferrer">{version}</a> : version}</dd>
        <dt>Updated</dt>
        <dd>{new Date(builtAt).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short' })}</dd>
        <dt>Developer</dt>
        <dd><a href="https://github.com/brwinnov" rel="noreferrer">brwinnov</a></dd>
        <dt>Source code</dt>
        <dd><a href="https://github.com/brwinnov/traitors" rel="noreferrer">GitHub</a>, AGPL-3.0</dd>
        <dt>How to play</dt>
        <dd><a href="https://github.com/brwinnov/traitors/blob/main/HOW_TO_PLAY.md" rel="noreferrer">Read the guide</a></dd>
      </dl>
      <p class="dim">A fan-made game, not connected to the TV show.</p>
    </section>
  );
}

function Report({ s }: { s: StatsView }) {
  return (
    <main>
      <p class="lead">Since {dateText(s.since, { day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <dl class="tiles">
        <Tile label="Visitors" value={s.visitors} />
        <Tile label="Visitors today" value={s.today} />
        <Tile label="Games started" value={s.games} />
        <Tile label="Players in those games" value={s.players} />
      </dl>
      <div class="board">
        <section class="panel"><h2>Last 14 days</h2><Days days={s.days} /></section>
        <Ranking title="Countries" rows={s.countries.map((c) => ({ key: countryName(c.key), count: c.count }))} />
        <Ranking title="Cities" rows={s.cities.map((c) => ({ key: `${c.key}, ${countryName(c.country)}`, count: c.count }))} />
        <Ranking title="Devices" rows={s.devices} />
        <Ranking title="Browsers" rows={s.browsers} />
      </div>
      <p class="dim">These are totals only. The site sets no cookies for this and keeps no addresses or names. A person is counted once a day on each device, so someone who comes back tomorrow counts again. Cities are estimated from the internet connection and can be wrong, above all on mobile data.</p>
    </main>
  );
}

const Tile = ({ label, value }: { label: string; value: number }) => (
  <div><dt>{label}</dt><dd>{value.toLocaleString('en')}</dd></div>
);

function Ranking({ title, rows }: { title: string; rows: Tally[] }) {
  const most = rows[0]?.count ?? 1;
  return (
    <section class="panel">
      <h2>{title}</h2>
      {rows.length === 0 && <p class="dim">Nothing yet.</p>}
      <ul class="tally">
        {rows.map((r) => (
          <li key={r.key}>
            <div class="tally-head"><span>{r.key}</span><strong>{r.count.toLocaleString('en')}</strong></div>
            <div class="tally-bar" style={{ width: `${(r.count / most) * 100}%` }} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Tap, hover or tab to a day to read its number. */
function Days({ days }: { days: StatsView['days'] }) {
  const [picked, setPicked] = useState(days.length - 1);
  const most = Math.max(1, ...days.map((d) => d.count));
  const day = days[picked]!;
  return (
    <>
      <p aria-live="polite"><strong>{day.count.toLocaleString('en')}</strong> on {dateText(day.day, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
      <div class="days">
        {days.map((d, i) => (
          <button key={d.day} type="button" aria-pressed={i === picked} aria-label={`${dateText(d.day, { day: 'numeric', month: 'long' })}: ${d.count}`}
            onClick={() => setPicked(i)} onPointerEnter={() => setPicked(i)} onFocus={() => setPicked(i)}>
            <span style={{ height: `${(d.count / most) * 100}%` }} />
          </button>
        ))}
      </div>
      <div class="days-axis"><span>{dateText(days[0]!.day, { day: 'numeric', month: 'short' })}</span><span>Today</span></div>
    </>
  );
}
