# Tribe sign-in server: setup

The Worker `efp-api` checks wallet signatures, reads each player's character and tribe from Sui,
and stores shared map data in the D1 database `efp-tribe-data`, tagged per tribe
(or per person for starter-tribe players). It lives at api.evefrontierplanner.com.

Already done: Worker created, SESSION_SECRET added, custom domain api.evefrontierplanner.com,
database efp-tribe-data created with its tables (dist, places).

## Updating the code (whenever Claude sends a new efp_api_worker.js)
1. Workers & Pages > efp-api > **Edit code**.
2. Open `worker.js`, Ctrl+A, Delete, paste the whole new file, **Deploy**.
   (Paste into worker.js itself - don't add new files next to it.)

## Connect the database (once)
1. efp-api > **Settings** > **Bindings** > **Add binding** > **D1 database**.
2. Variable name: `DB` (exactly, capitals). Database: `efp-tribe-data`. Save / Deploy.

## Make yourself admin (once)
Lets you list, export and clear old game cycles (card 5 on signin_test).
1. Sign in on https://evefrontierplanner.com/signin_test and copy your **Wallet** address from card 2.
2. efp-api > **Settings** > **Variables and Secrets** > **Add**. Type: **Text**. Name: `ADMIN_ADDRS`.
   Value: your wallet address (several admins: separate with commas). **Deploy**.

## Admin sandbox (for trying the leader / officer / member views)
Once ADMIN_ADDRS is set, sign in on planner_test: an "Admin sandbox" bar appears in the distances section.
Pick "as leader", "as officer" or "as member" to act inside a pretend "Sandbox tribe" with made-up members
and sample data. Nothing there touches your real tribe. "Reset sandbox" puts it back; "off" returns you to your tribe.

## Game cycles, leaders and roles (automatic)
- Each game cycle runs on its own world package; map data, roles and tribe history are kept per cycle.
- When a new cycle starts, nothing is copied: each player (and each tribe's leader, for the tribe map)
  chooses "carry over" or "start fresh". The old cycle stays archived until you export and clear it.
- Tribe leader = the earliest member (by the chain's join history) still in the tribe, unless the leader
  hands the role to someone else on the site. The leader names officers and chooses what members see.
- New tables (cycles, roles, tribe_settings, carry, tribe_moves, chain_scan) are created by the Worker itself.

## Check
- https://api.evefrontierplanner.com/api/health shows {"ok":true,"db":true}
  (db:false means the binding in step "Connect the database" is missing).
- https://evefrontierplanner.com/signin_test - sign in, then use "3 - Tribe storage test".
