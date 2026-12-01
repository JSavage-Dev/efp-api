# efp-api: the tribe server behind EVE Frontier Planner

This is the complete code of the Cloudflare Worker at `api.evefrontierplanner.com`, published so anyone
can check what it does with their data. The planner site itself (https://evefrontierplanner.com) is separate.

## What it does
- **Sign-in with EVE Vault.** You sign a short message in your wallet (nothing is spent or approved).
  The Worker checks the signature (ed25519, secp256r1 or zkLogin) and reads your character and tribe from Sui.
  It then gives your browser a session that lasts 12 hours. No passwords, nothing stored about the sign-in itself.
- **Tribe map data.** Light-year distances between systems and the systems your nodes are in, shared with
  your tribe or kept private to you.
- **Roles.** The tribe leader is the earliest member (by the chain's tribe-join history) still in the tribe,
  unless the leader hands the role on. The leader names officers and decides what members can see and do.
- **Game cycles.** Each cycle's data is kept apart; a new cycle starts empty (you can carry your old data over).

## What is stored (Cloudflare D1)
| Table | Contents |
|---|---|
| `dist` | system A, system B, light-years, who added it (wallet address + character name), when, and its scope |
| `places` | a node's label, its system and light-seconds, who added it, when, and its scope |
| `sysprop` | members' suggested scan changes waiting for an officer to approve or reject |
| `sysdetail` | one scanned solar system (suns, planets, belts, scan spots, readings in light-seconds), who saved it last, when, and its scope |
| `roles`, `tribe_settings` | officer/leader choices and the leader's member settings, per tribe and cycle |
| `carry` | whether a player / tribe chose to carry data into a new cycle |
| `tribe_moves`, `chain_scan` | a copy of public Sui data: which character joined or left which tribe, and when |
| `cycles` | the world package id of each game cycle seen |

A row's **scope** is `tribe:<tribe id>@<cycle>` (shared with your tribe) or `me:<wallet>@<cycle>` (only you).

## Who can see what
- **Other tribes: no.** Every read and write is limited to your own scope and your own tribe's scope, and your
  tribe comes from the chain at sign-in, not from anything your browser claims.
- **Your tribe:** officers and the leader see everything shared with the tribe; members see what the leader allows.
  Members' changes to shared solar-system scans are suggestions until an officer approves them (the leader can switch that off).
  Your own entries always show for you.
- **Starter tribes** (ids below 98000000, e.g. Clonebank 86) never share: everything stays private.
- **The site owner:** honestly, the owner of the Cloudflare account can read the database, as with any hosted
  service. The admin tools in this code list cycles, export an old cycle and clear it. Planned: limit admin views to
  row counts, an access log for tribe leaders, and end-to-end encryption of tribe data so the server only holds
  data it cannot read.

## Endpoints
`POST /api/login` · `GET /api/me` · `GET /api/space[?cycle=previous]` · `PUT|DELETE /api/dist` · `PUT|DELETE /api/place` · `PUT|DELETE /api/sys` · `POST /api/sysreview`
· `GET|POST /api/tribe` · `POST /api/carry` · `GET /api/tribe-founder` · `/api/admin/*` (admins only) · `GET /api/health`

## Deploy
Cloudflare Workers Builds deploys this repo on every push to `main` (`npx wrangler deploy`, config in `wrangler.jsonc`).
See [SETUP.md](SETUP.md) for first-time setup. Settings: `SESSION_SECRET` (secret), `ADMIN_ADDRS` (comma-separated wallet addresses),
D1 binding `DB`. Optional: `SUI_GRAPHQL`, `WORLD_API`, `ORIGINS`, `WORLD_PKG`.

## Tests
```
node tests/run.mjs     # Node 22+; uses an in-memory SQLite stand-in for D1 and a fake chain
```
