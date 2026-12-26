# efp-api: the tribe server behind EVE Frontier Planner

This is the complete code of the Cloudflare Worker at `api.evefrontierplanner.com`, published so anyone
can check what it does with their data. The planner site itself (https://evefrontierplanner.com) is separate.

## What it does
- **Sign-in with EVE Vault.** You sign a short message in your wallet (nothing is spent or approved).
  The Worker checks the signature (ed25519, secp256r1 or zkLogin) and reads your character and tribe from Sui.
  It then gives your browser a session that lasts 12 hours. No passwords, nothing stored about the sign-in itself.
- **Tribe map data, end-to-end encrypted.** Light-year distances, the systems your nodes are in and scanned solar
  systems, shared with your tribe or kept private to you. Your browser locks them before they are sent; this server
  only ever stores locked copies it cannot open (see *End-to-end encryption* below).
- **Roles.** The tribe leader is the earliest member (by the chain's tribe-join history) still in the tribe,
  unless the leader hands the role on. The leader names officers and decides what members can see and do.
- **Game cycles.** Each cycle's data is kept apart; a new cycle starts empty (you can carry your old data over).

## What is stored (Cloudflare D1)
| Table | Contents |
|---|---|
| `dist`, `places`, `sysdetail` | one locked entry each (a distance, a node location, a scanned system), its lookup code, who saved it (wallet address + character name), when, and its scope |
| `sysprop` | members' locked scan suggestions waiting for an officer to approve or reject |
| `devices` | each browser's **public** key, its owner (wallet, character, tribe) and a label like "Chrome on Windows" |
| `scope_keys`, `keywraps` | which key each map uses, and that key locked separately for each browser allowed to open it |
| `roles`, `tribe_settings` | officer/leader choices and the leader's member settings, per tribe and cycle |
| `carry` | whether a player / tribe chose to carry data into a new cycle |
| `tribe_moves`, `chain_scan` | a copy of public Sui data: which character joined or left which tribe, and when |
| `cycles` | the world package id of each game cycle seen |
| `circles`, `circle_members` | **sharing groups** (called circles in the code; made on the website, not the game's): a name, an invite code, the master-map extras switch, and who is in each (wallet, character name, when they joined). No leader: people join with the invite link and only leave by themselves |
| `dist`, `sysdetail` with scope `master:…` | the **master map**: solar systems and star distances a player chose to show to everyone signed in. These are **not locked** (everyone has to be able to read them). Each shows 24 hours after it is shared unless the player pushes it now; the finder's name shows only if they opt in |

A row's **scope** is `tribe:<tribe id>@<cycle>` (shared with your tribe), `circle:<circle id>@<cycle>` (shared with a circle; locked like the tribe map, with a key only its members' browsers hold, changed when someone leaves), `master:<wallet>@<cycle>` (the open master map) or `me:<wallet>@<cycle>` (only you). Assemblies and bookmarks never go on the master map.

## End-to-end encryption
- Each browser makes its own key pair (P-256). The private half is created as non-exportable and never leaves the
  browser; only the public half is sent here.
- Each map (yours, your tribe's) has a random 256-bit key. It is stored here only *wrapped*: locked separately for each
  browser allowed to open it (ECDH + HKDF + AES-GCM). The server cannot unwrap it.
- Entries are locked with AES-GCM in the browser. To find "the same entry" again, the browser also sends a lookup code
  (an HMAC of the name with the map's key): the server can tell two saves are for the same thing, but not what it is.
- **New tribemates' browsers** get the tribe key automatically: any browser that already has it locks a copy for each
  new browser the server says is allowed (from the tribe membership on the chain). Your own new browsers get your
  private key the same way from your other browsers, or from a key backup file you saved.
- **When someone leaves the tribe**, or an officer removes a browser, that browser's copy is deleted and the next officer
  or leader to open the planner makes a new tribe key and re-locks the map with it.
- Data saved before encryption is re-locked automatically when its owner (or, for the tribe map, an officer or the
  leader) next opens the planner.

**What the server can still see:** who saved an entry and when, how many entries there are, tribe membership, roles,
settings, and which browsers each person uses. **What it can't see:** system names, distances, node names and
locations, scans.

**What you still have to trust:** the planner page itself does the locking, so a changed page could leak keys. This
Worker's code is public here; the encryption code in the page is in `LOCK` in the planner's script. Losing every
browser *and* your key backup loses your private map (the tribe map comes back from any tribemate).

## Who can see what
- **Other tribes: no.** Every read and write is limited to your own scope and your own tribe's scope, and your
  tribe comes from the chain at sign-in, not from anything your browser claims.
- **Your tribe:** officers and the leader see everything shared with the tribe; members see what the leader allows.
  Members' changes to shared solar-system scans are suggestions until an officer approves them (the leader can switch that off).
  Your own entries always show for you.
- **Starter tribes** (ids below 98000000, e.g. Clonebank 86) never share: everything stays private.
- **The site owner:** can see the database, but the map in it is locked: names, systems, distances and scans can't be
  read without a key only the tribe's browsers hold. The admin tools list cycles, export an old cycle (still locked)
  and clear it.
- **Unlocked saves are refused.** Every map only accepts locked entries.

## Endpoints
`POST /api/login` · `GET /api/me` · `GET /api/space[?cycle=previous]` · `PUT|DELETE /api/dist` · `PUT|DELETE /api/place` · `PUT|DELETE /api/sys` · `POST /api/sysreview`
· `GET|POST /api/tribe` · `POST /api/carry` · `GET|POST /api/keys` · `POST /api/rewrite` · `GET /api/tribe-founder` · `/api/admin/*` (admins only) · `GET /api/health`

## Per-person permissions and the activity log
- The leader can give one person settings of their own (`POST /api/tribe {action:'person', id, perms:{key:true|false|null}}`; `null` returns it to the default). Members start from the tribe's settings; officers start from "everything allowed", plus `review` (approve scans) and `bin` (removed entries).
- Every change to the tribe map, scan review, bin action and role or settings change is logged in `audit` with the action and the entry's lookup code only (never its contents), kept 90 days. `GET /api/audit?char=<id>` is for the leader; the browser turns lookup codes back into names from the entries it can unlock.

## Deploy
Cloudflare Workers Builds deploys this repo on every push to `main` (`npx wrangler deploy`, config in `wrangler.jsonc`).
See [SETUP.md](SETUP.md) for first-time setup. Settings: `SESSION_SECRET` (secret), `ADMIN_ADDRS` (comma-separated wallet addresses),
D1 binding `DB`. Optional: `SUI_GRAPHQL`, `WORLD_API`, `ORIGINS`, `WORLD_PKG`.

## Tests
```
node tests/run.mjs     # Node 22+; uses an in-memory SQLite stand-in for D1 and a fake chain
```
