// Runs the tests against a copy of worker.js that also exports its internals for testing.
// Usage: node tests/run.mjs        (needs Node 22+ for node:sqlite)
import fs from 'node:fs';import {spawnSync} from 'node:child_process';import path from 'node:path';import url from 'node:url';
const here=path.dirname(url.fileURLToPath(import.meta.url)),root=path.join(here,'..');
const src=fs.readFileSync(path.join(root,'worker.js'),'utf8');
// expose every top-level function to the tests (worker.js itself only exports the Worker)
const names=[...new Set([...src.matchAll(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)/gm)].map(m=>m[1]))];
fs.writeFileSync(path.join(here,'.worker_test.mjs'),src+'\nexport const _test = { '+names.join(', ')+' };\n');
process.chdir(root);
let failed=0;   // each test in its own process (the worker keeps per-process state)
for(const t of fs.readdirSync(here).filter(f=>f.endsWith('.test.mjs'))){console.log('\n# '+t);const r=spawnSync(process.execPath,['--no-warnings',path.join(here,t)],{stdio:'pipe',encoding:'utf8'});
 process.stdout.write(r.stdout);if(r.status||/FAIL/.test(r.stdout)){failed++;process.stdout.write(r.stderr)}}
console.log(failed?`\n${failed} test file(s) failed`:'\nall passed');process.exit(failed?1:0)
