# Traitors Night

A companion site for playing a social-deduction game with friends on a voice call. The call carries the talking. This site holds everything else: secret roles, votes, timers, murders and reveals.

It is a fan-made game inspired by the TV show *The Traitors* and is not connected to it.

Runs on one Cloudflare Worker with one Durable Object per room. No database, no accounts, no other services.

**New here? Read [How to play](HOW_TO_PLAY.md).**

## Run it locally

Needs Node 22 or newer.

```sh
npm install
npm run dev        # wrangler dev, on http://localhost:8787
```

`wrangler dev` builds the site first and rebuilds it when you edit `web/` or `shared/`.

To play several seats from one browser, add `?as=` and any label to the link: `/j/CODE?as=2`, `/j/CODE?as=3`. Each label keeps its own seat. Turn on **Test game** in the lobby to start with 4 or 5 players.

```sh
npm test           # rules, leak checks and the live room, inside the Workers runtime
npm run typecheck
```

## Deploy

```sh
npx wrangler login   # once
npm run deploy
```

This deploys to **https://traitors.brwinnov.app**, set under `routes` in `wrangler.jsonc`. For another address, change it there, in `web/public/_headers` and in `scripts/turnstile.mjs`. The first deploy creates the DNS record and certificate. It needs:

- the `brwinnov.app` zone in the Cloudflare account you log in to
- no existing DNS record for `traitors.brwinnov.app`

To use another address, change `routes` in `wrangler.jsonc`, and the `og:image` link in `web/index.html`.

**From GitHub:** every push to `main` runs the tests and deploys, through `.github/workflows/deploy.yml`. It needs two repository secrets, under Settings, Secrets and variables, Actions:

- `CLOUDFLARE_API_TOKEN`: a token made from the **Edit Cloudflare Workers** template, limited to your account and the `brwinnov.app` zone
- `CLOUDFLARE_ACCOUNT_ID`

The Workers Free plan is enough for ordinary use.

## Host a game on Discord or WhatsApp

1. Start a voice call: a Discord voice channel, or a WhatsApp group call.
2. Open the site and choose **Host a game**.
3. Copy the link and paste it in the group chat. People can also type the 6-character code or scan the QR code.
4. Everyone joins on their own phone or computer and **stays on the call**.
5. Check the settings, then start.
6. At night, ask for silence. Traitors choose on their screens and never speak.

You can run the game as a pure game master, who sees everything, or take a seat and play. A host who is playing cannot see roles until they are out. The server enforces this.

If you close the tab, the game carries on by its timers. Open the site again to get your dashboard back. To move to another device, use **Copy host link**, and keep that link private.

### In one room, with a TV

Turn on **Show the Great Hall on a TV** in the host controls, then open `/tv` on the TV and enter the code. [How it works](HOW_TO_PLAY.md#the-great-hall-playing-in-one-room-with-a-tv).

## Rules

A few players are secretly **Traitors**. Everyone else is **Faithful**.

1. **Roles.** Everyone looks at their own card. Traitors also see each other.
2. **Day.** Everyone talks. The host can run a challenge, with shields as prizes.
3. **Vote.** Every living player secretly picks someone to banish. A tie means a revote between the tied players. A second tie goes to the host, unless the host is one of them, in which case fate decides.
4. **Night.** The Traitors choose someone to murder. Most votes wins. If they are split, the head Traitor's choice stands. Shielded players cannot be chosen, and every shield is used up at dawn.
5. **Dawn.** Everyone learns who was murdered.

Players who are out watch the rest without learning any secrets.

**The Faithful win** when no Traitor is left. **The Traitors win** when they are at least half of the living.

**Recruitment.** When only one Traitor is left of several, or when the host allows it, the head Traitor can invite one Faithful a night. If they accept, they become a Traitor and nobody is murdered that night. If they refuse, or do not answer, only the Traitors know, and the murder goes ahead. Recruitment stays closed if one more Traitor would win the game on the spot.

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| Traitors | Automatic | A quarter of the players, rounded, at least 1 |
| Discussion | 5 min | Length of the day |
| Vote | 90 s | Length of each vote |
| Night | 90 s | Ends early once every Traitor has confirmed |
| Reveals stay up for | 30 s | The host can continue sooner |
| If a revote ties too | Host decides | Or fate decides, or nobody is banished |
| If the Traitors run out of time | Fate chooses | Or the host chooses, unless the host is playing |
| Reveal roles of the fallen | On | Shows what a player was when they leave |
| Public votes | On | Shows who voted for whom once a vote closes |
| Shields | On | Lets the host protect players for one night |
| Recruitment | On | See above |
| Finale | Off | With 3 or 4 left, one last vote decides the game: if any Traitor survives it, the Traitors win |

A game needs 6 to 20 players.

## Human check

Hosting and joining go through [Cloudflare Turnstile](https://developers.cloudflare.com/turnstile/), which keeps bots out. Most people only see a box that ticks itself.

The GitHub deploy creates the widget and passes its keys along. For that, the Cloudflare token also needs the permission Account, **Turnstile**, Edit. Without it the site still deploys, with no check. Local development has no check either.

If Turnstile itself is down, people are let in and only the rate limits apply.

## Stats and version

The small icon in the bottom right corner of the front page opens `/stats`: visitor totals by country, city, device and browser, games started, and the version now live.

- **Privacy.** Only totals are kept. To avoid counting someone twice, the site holds a salted hash of their address and browser for the current UTC day, then deletes the hashes and the salt at midnight. No cookies, and nothing is stored in the browser. Visitors who send the Global Privacy Control signal are not counted.
- **What a visitor is.** One browser on one connection on one day. Someone who returns the next day counts again.
- **One file.** The build puts the script and styles inside the page, so a deploy can never leave someone with a blank or undecorated page.
- **Version.** `2026.12.22-14` is the build date and the number of the GitHub deploy run. It links to the exact commit.

## Project structure

```
shared/protocol.ts     every message and view type, used by both sides
worker/engine.ts       the rules, as pure functions
worker/projection.ts   what each viewer may see
worker/room.ts         the Durable Object: sockets, storage, alarms
worker/stats.ts        visitor and game totals
worker/index.ts        HTTP routes and rate limits
web/src/               the Preact site
test/                  tests
docs/ARCHITECTURE.md   how it fits together
```

## License

[AGPL-3.0](LICENSE). If you run a changed version for others, you must offer them its source. The link at the bottom of the front page does that, so point it at your own copy.
