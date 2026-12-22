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
check('the site answers', page?.ok && (await page.text()).includes('Traitors Night'));

// Old and new versions take turns answering for a minute or two after a deploy, and the old one
// holds an older smoke key. So wait until the new one has answered several times in a row.
const run = process.env.GITHUB_RUN_NUMBER;
let live;
let html;
let version;
let inARow = 0;
for (let i = 0; i < 120 && inARow < 8; i++) {
  if (i > 0) await sleep(1500);
  live = await fetch(site, { cache: 'no-store' });
  html = await live.text();
  version = /\d{4}\.\d\d\.\d\d-\w+/.exec(html)?.[0];
  if (version && (!run || version.endsWith(`-${run}`))) inARow++;
  else {
    inARow = 0;
    console.log(`     serving ${version ?? 'a page without a version'}, waiting`);
  }
}
check(`version ${version} is live`, inARow === 8);
const policy = live.headers.get('content-security-policy') ?? '';
const allowed = (tag) => {
  const text = new RegExp(`<${tag}>([\\s\\S]*?)</${tag.split(' ')[0]}>`).exec(html)?.[1];
  return !!text && policy.includes(createHash('sha256').update(text).digest('base64'));
};
check('the script and the design arrive with the page', allowed('style') && allowed('script type="module"'));
check('a missing file is a 404', (await fetch(`${site}/assets/missing.js`)).status === 404);
if (process.env.TURNSTILE_SITE_KEY) {
  const res = await fetch(`${site}/api/rooms`, { method: 'POST', body: '{}' });
  check('a script without the human check is turned away', res.status === 403);
}
check('the stats answer', Number.isInteger((await (await fetch(`${site}/api/stats`)).json()).visitors));

async function post(path, body, tries = 40) {
  const res = await fetch(site + path, {
    method: 'POST', body: JSON.stringify(body ?? {}), headers: { 'x-smoke-key': process.env.SMOKE_KEY ?? '' },
  });
  const reply = await res.json();
  // A server that still runs the old version knows only the old smoke key. Visitors never notice.
  if (reply.error === 'not_human' && tries > 1) {
    await sleep(2000);
    return post(path, body, tries - 1);
  }
  if (!res.ok) console.log(`     ${path.split('/').pop()} was refused: ${res.status} ${reply.error}`);
  return reply;
}

function connect(code, token) {
  const ws = new WebSocket(`${site.replace(/^http/, 'ws')}/api/rooms/${code}/ws?${token === null ? 'tv=1' : `token=${token}`}`);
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

host.act({ t: 'host.tv', on: true });
await until(() => host.state.tv);
const tv = connect(code, null);
check('a TV can watch', await until(() => tv.state?.tv && host.state.host.tvs === 1));

host.act({ t: 'host.start', allowSmall: true });
check('the game starts for everyone', await until(() => players.every((p) => p.state?.phase === 'ROLE_REVEAL')));
check('everyone has a role', players.every((p) => p.state.you.role));
check('nobody sees anyone else\'s role', players.every((p) => p.state.players.filter((x) => x.role).length === 1));

check('the TV sees no roles', await until(() => tv.state.phase === 'ROLE_REVEAL') && !JSON.stringify(tv.state).includes('"role":"'));

host.act({ t: 'host.forceEnd' });
check('the game ends', await until(() => players.every((p) => p.state.phase === 'GAME_OVER')));
for (const c of [host, tv, ...players]) c.close();
