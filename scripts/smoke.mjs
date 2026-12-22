// Plays the opening of a game against a running site, to prove that pages, rooms,
// live sockets and role secrecy work there: node scripts/smoke.mjs [address]
import { createHash } from 'node:crypto';

const site = process.argv[2] ?? 'https://traitors.brwinnov.app';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const check = (label, ok) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}`);
  if (!ok) process.exit(1);
};

// A new address can take a few minutes to get its certificate.
let page;
for (let i = 0; i < 30; i++) {
  page = await fetch(`${site}/j/ABC234`).catch(() => null);
  if (page?.ok) break;
  await sleep(10_000);
}
const html = page?.ok ? await page.text() : '';
check('the site answers', html.includes('Traitors Night'));

// The previous version can linger after a deploy, and the two take turns answering for a while.
// It also holds an older smoke key. So wait until the new one has answered several times in a row.
const run = process.env.GITHUB_RUN_NUMBER;
let version;
let inARow = 0;
for (let i = 0; i < 40 && inARow < 6; i++) {
  const fresh = await (await fetch(site, { cache: 'no-store' })).text();
  const script = /src="(\/assets\/[^"]+\.js)"/.exec(fresh)?.[1];
  version = script && /\d{4}\.\d\d\.\d\d-\w+/.exec(await (await fetch(site + script)).text())?.[0];
  if (version && (!run || version.endsWith(`-${run}`))) inARow++;
  else {
    inARow = 0;
    console.log(`     serving ${version ?? 'a build without a version'}, waiting`);
  }
  await sleep(1500);
}
check(`version ${version} is live`, inARow === 6);
const live = await fetch(site, { cache: 'no-store' });
const style = /<style>([\s\S]*?)<\/style>/.exec(await live.text())?.[1] ?? '';
const styleHash = createHash('sha256').update(style).digest('base64');
check('the design arrives with the page', style.includes('.castle') && live.headers.get('content-security-policy')?.includes(styleHash));
check('a missing file is a 404', (await fetch(`${site}/assets/missing.js`)).status === 404);
if (process.env.TURNSTILE_SITE_KEY) {
  const res = await fetch(`${site}/api/rooms`, { method: 'POST', body: '{}' });
  check('a script without the human check is turned away', res.status === 403);
}
check('the stats answer', Number.isInteger((await (await fetch(`${site}/api/stats`)).json()).visitors));

async function post(path, body) {
  const res = await fetch(site + path, {
    method: 'POST', body: JSON.stringify(body ?? {}), headers: { 'x-smoke-key': process.env.SMOKE_KEY ?? '' },
  });
  const reply = await res.json();
  if (!res.ok) console.log(`     ${path.split('/').pop()} was refused: ${res.status} ${reply.error}`);
  return reply;
}

function connect(code, token) {
  const ws = new WebSocket(`${site.replace(/^http/, 'ws')}/api/rooms/${code}/ws?token=${token}`);
  const client = { state: null, act: (intent) => ws.send(JSON.stringify({ id: 1, intent })), close: () => { client.closing = true; ws.close(); } };
  ws.onclose = (e) => client.closing || console.log(`     a connection closed early: ${e.code} ${e.reason}`);
  ws.onmessage = (e) => {
    const event = JSON.parse(e.data);
    if (event.t === 'state') client.state = event.state;
    if (event.t === 'error') console.log('server said:', event.message);
  };
  return client;
}
const until = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await sleep(100);
  return test();
};

const { code, hostToken } = await post('/api/rooms');
check('a room opens', /^[A-Z2-9]{6}$/.test(code ?? ''));
const host = connect(code, hostToken);
const players = [];
for (const name of ['Smoke One', 'Smoke Two', 'Smoke Three', 'Smoke Four']) {
  players.push(connect(code, (await post(`/api/rooms/${code}/join`, { name })).playerToken));
}
check('four players connect live', await until(() => host.state?.players.filter((p) => p.connected).length === 4));

host.act({ t: 'host.start', allowSmall: true });
check('the game starts for everyone', await until(() => players.every((p) => p.state?.phase === 'ROLE_REVEAL')));
check('everyone has a role', players.every((p) => p.state.you.role));
check('nobody sees anyone else\'s role', players.every((p) => p.state.players.filter((x) => x.role).length === 1));

host.act({ t: 'host.forceEnd' });
check('the game ends', await until(() => players.every((p) => p.state.phase === 'GAME_OVER')));
for (const c of [host, ...players]) c.close();
