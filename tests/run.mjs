// Runs the tests against a copy of worker.js that also exports its internals for testing.
// Usage: node tests/run.mjs        (needs Node 22+ for node:sqlite)
import fs from 'node:fs';import {spawnSync} from 'node:child_process';import path from 'node:path';import url from 'node:url';
const here=path.dirname(url.fileURLToPath(import.meta.url)),root=path.join(here,'..');
fs.writeFileSync(path.join(here,'.worker_test.mjs'),fs.readFileSync(path.join(root,'worker.js'),'utf8')+'\nexport const _test = { tribeFounder, tribeState, ensureTables, space, carryOver, tribeAction, tribeView, admin, blake2b, verifyPersonalMessage, signToken, checkToken, normAddr, uleb, concat, toHex, b64e, lookupCharacter, login };\n');
process.chdir(root);
let failed=0;   // each test in its own process (the worker keeps per-process state)
for(const t of fs.readdirSync(here).filter(f=>f.endsWith('.test.mjs'))){console.log('\n# '+t);const r=spawnSync(process.execPath,['--no-warnings',path.join(here,t)],{stdio:'pipe',encoding:'utf8'});
 process.stdout.write(r.stdout);if(r.status||/FAIL/.test(r.stdout)){failed++;process.stdout.write(r.stderr)}}
console.log(failed?`\n${failed} test file(s) failed`:'\nall passed');process.exit(failed?1:0)
