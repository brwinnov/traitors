// Plays the opening of a game against a running site, to prove that pages, rooms,
// live sockets and role secrecy work there: node scripts/smoke.mjs [address]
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

const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
const version = /\d{4}\.\d\d\.\d\d-\w+/.exec(await (await fetch(site + script)).text())?.[0];
const run = process.env.GITHUB_RUN_NUMBER;
check(`version ${version} is live`, version && (!run || version.endsWith(`-${run}`)));
check('the stats answer', Number.isInteger((await (await fetch(`${site}/api/stats`)).json()).visitors));

const post = async (path, body) => (await fetch(site + path, { method: 'POST', body: JSON.stringify(body ?? {}) })).json();

function connect(code, token) {
  const ws = new WebSocket(`${site.replace(/^http/, 'ws')}/api/rooms/${code}/ws?token=${token}`);
  const client = { state: null, act: (intent) => ws.send(JSON.stringify({ id: 1, intent })), close: () => ws.close() };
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
