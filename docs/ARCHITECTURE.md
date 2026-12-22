# Architecture

```
browser ──HTTP──▶ Worker (index.ts) ──RPC──▶ Room (one Durable Object per code)
        ◀──────────── WebSocket ───────────▶   engine.ts      rules
                                               projection.ts  who sees what
```

The server decides everything. A client sends an **intent**, the room checks it, updates the game, and sends every connected viewer their own filtered copy of the state.

## Messages

All types are in [`shared/protocol.ts`](../shared/protocol.ts).

| Route | Purpose |
| --- | --- |
| `POST /api/rooms` | Opens a room. Returns `{ code, hostToken }` |
| `POST /api/rooms/:code/join` | `{ name }` in, `{ playerId, playerToken }` out |
| `GET /api/rooms/:code/ws?token=` | WebSocket for a player or the host |

Client to server: `{ id, intent }`, where `intent` is one of `PlayerIntent` or `HostIntent`.

Server to client:

- `state`: the whole view for this viewer. There are no partial updates, so a client can never drift out of step.
- `ack` or `error`: the answer to one intent, matched by `id`.

Close codes tell a client not to reconnect: `4001` opened elsewhere, `4002` removed, `4401` bad token, `4404` room gone.

## Phases

```
LOBBY → ROLE_REVEAL → DAY_DISCUSSION → VOTE → BANISH_REVEAL → NIGHT → DAWN_REVEAL ─┐
                           ▲              ↺ revote    │ win?                 win?   │
                           └──────────────────────────┼─────────────────────────────┘
                                                      ▼
                                                  GAME_OVER → LOBBY (rematch)
```

Every running phase has a deadline, including the ones that wait for the host. If the host vanishes, the game still finishes.

## Keeping secrets

- `project()` builds each view field by field from nothing. A new secret in `GameState` stays hidden until someone adds it there on purpose.
- Tests swap the secrets a viewer must not know and require byte-identical output. This also catches indirect leaks, such as gaps in log numbering.
- Tokens are stored apart from the game state, so no projection mistake can expose them.
- A view is only sent when it changed, so Faithful clients see no traffic when a Traitor acts.
- The host token travels in the URL fragment of the host link, which browsers never send to a server. Request logging is off, because the WebSocket URL contains a token.

A TV (`/tv/CODE`) connects without a token, and only while the host allows it. It is its own kind of viewer: `project()` gives it no seat and no host view, and `reduce()` refuses anything it sends. Anyone with the room code can open one, which is fine because it only shows what every player already sees. At most three can be connected.

## Time and durability

- One alarm per room serves both the phase timer and the 24-hour expiry.
- The room also checks the clock before handling any intent, so a late vote is refused even if the alarm has not fired yet.
- Clients get the server's end time and its current time, and count down from the difference between the clocks.
- State is saved on every change. After hibernation or a restart the constructor reloads it, and each socket carries its identity as an attachment.

## Limits

Per IP address, or per /64 for IPv6: 5 new rooms, 30 joins and 120 connections a minute. Cloudflare counts these per location, so they are a brake on abuse and not an exact quota. Each socket may send 60 messages in 10 seconds.
