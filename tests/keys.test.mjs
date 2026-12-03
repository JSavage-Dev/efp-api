import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import {_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const stmt=(sql)=>{let args=[];const st=sq.prepare(sql);const o={bind(...a){args=a;return o},async all(){return {results:st.all(...args)}},async first(){return st.get(...args)},async run(){const r=st.run(...args);return {meta:{changes:Number(r.changes)}}}};return o};
const DB={prepare:stmt,async batch(a){for(const x of a)await x.run();return []}};
const AG=98000659,ST=1000167,P7='0x7be18d6294e533bedd9a5d70a96ce8d9d4b87a7c74188ba65d3fe966bbed9d92',P8='0x8888';
// chain history per cycle: [char, from, to, time, name]
const H={[P7]:[['a7',ST,AG,'2026-09-30T13:00:00Z','Ann'],['b7',ST,AG,'2026-09-30T14:00:00Z','Bob'],['c7',ST,AG,'2026-10-01T09:00:00Z','Cy'],['d7',ST,AG,'2026-10-02T09:00:00Z','Dee'],['d7',AG,ST,'2026-10-20T09:00:00Z','Dee']],
         [P8]:[['c8',ST,AG,'2026-12-10T13:00:00Z','Cy'],['a8',ST,AG,'2026-12-10T15:00:00Z','Ann']]};
globalThis.fetch=async(u,o)=>{const q=JSON.parse(o.body),v=q.variables;let data;
 if(q.query.includes('events('))data={events:{pageInfo:{hasNextPage:false},nodes:[]}};
 else if(q.query.includes('transactions(')){const pkg=v.f.split('::')[0];data={transactions:{pageInfo:{hasNextPage:false,endCursor:'x'},nodes:(H[pkg]||[]).map((m,i)=>({digest:pkg+'t'+i,effects:{timestamp:m[3],objectChanges:{nodes:[{address:m[0],inputState:{asMoveObject:{contents:{json:{tribe_id:m[1]}}}},outputState:{asMoveObject:{contents:{type:{repr:pkg+'::character::Character'},json:{tribe_id:m[2],metadata:{name:m[4]}}}}}}]}}}))}}}
 else throw new Error('unexpected '+q.query.slice(0,60));return new Response(JSON.stringify({data}))};
const env={DB,ADMIN_ADDRS:'0xadmin'};
const who=(n,c,cy,addr)=>({address:addr||('0x'+n),character:n,characterId:c,tribeId:AG,tribe:'The Agency',scope:'tribe:'+AG,shared:true,cycle:cy});
const ann=who('Ann','a7',P7,'0xadmin'),bob=who('Bob','b7',P7),cy=who('Cy','c7',P7);
const req=(m,b)=>new Request('https://x/api/x',{method:m,body:b?JSON.stringify(b):undefined,headers:{'content-type':'application/json'}});
const get=async(me,c)=>T.space('space',req('GET'),env,me,new URL('https://x/api/space'+(c?'?cycle=previous':'')));
const put=async(me,b,m='PUT')=>T.space('dist',req(m,b),env,me).then(()=>'ok',e=>'ERR '+e.message);
const ok=(c,m)=>console.log((c?'PASS':'FAIL')+' · '+m);
import crypto from 'node:crypto';
await T.ensureTables(env);
const rnd=n=>crypto.randomBytes(n).toString('hex'),PUB=()=>Buffer.concat([Buffer.from([4]),crypto.randomBytes(64)]).toString('base64');
const kq=(dev,m,b)=>new Request('https://x/api/keys',{method:m,body:b?JSON.stringify(b):undefined,headers:{'content-type':'application/json','x-efp-device':dev}});
const view=(me,dev)=>T.keysView(kq(dev,'GET'),env,me),act=(me,dev,b)=>T.keysAction(kq(dev,'POST',b),env,me).catch(e=>({err:e.message}));
const reg=(me,dev)=>act(me,dev,{action:'register',device:dev,pub:PUB(),label:'Chrome'});
const dee=who('Dee','d7',P7);
const A=rnd(16),B=rnd(16),C=rnd(16),D=rnd(16),A2=rnd(16);
// Dee left the tribe on the chain; pretend her browser still claims the tribe (as it did when she was in)
let v=await reg(ann,A);ok(v.device===A&&v.scopes.tribe.current===null,'Ann registers a browser; no tribe key yet');
const TK=rnd(8);v=await act(ann,A,{action:'create',which:'tribe',kid:TK,chk:rnd(16),wrap:'QUFB'});ok(v.scopes.tribe.current===TK&&v.wraps.some(w=>w.kid===TK),'Ann makes the tribe key, locked for her browser');
ok((await act(bob,B,{action:'create',which:'tribe',kid:rnd(8),chk:rnd(16),wrap:'QkJC'})).err,"a second key can't be made while one exists (and unregistered browsers are refused)");
await reg(bob,B);await reg(cy,C);
v=await view(ann,A);ok(v.grants.filter(g=>g.kid===TK).map(g=>g.device).sort().join()===[B,C].sort().join(),'Ann is asked to pass the key to Bob and Cy');
ok((await view(bob,B)).grants.length===0&&!(await view(bob,B)).wraps.length,'Bob holds nothing yet, so he passes nothing on');
await act(ann,A,{action:'grant',wraps:[{kid:TK,device:B,wrap:'Qg=='},{kid:TK,device:C,wrap:'Qw=='}]});
ok((await view(bob,B)).wraps.some(w=>w.kid===TK&&w.wrap==='Qg=='),'Bob now has his own locked copy');
// outsiders: a browser of someone in another tribe can never be given the key
const eve={...who('Eve','e9',P7,'0xeve'),tribeId:98000777,scope:'tribe:98000777'};const E=rnd(16);await reg(eve,E);
await act(ann,A,{action:'grant',wraps:[{kid:TK,device:E,wrap:'RQ=='}]});
ok(!sq.prepare('SELECT 1 FROM keywraps WHERE device=?').get(E),"a browser outside the tribe can't be given the tribe key");
ok((await act(cy,A,{action:'grant',wraps:[]})).err,"someone else's browser id is refused");
// Dee's browser held the key while she was in; she has since left on the chain
sq.prepare('INSERT INTO devices (id,addr,char_id,name,tribe,label,pub,created,seen) VALUES (?,?,?,?,?,?,?,?,?)').run(D,dee.address,'d7','Dee',AG,'old',PUB(),1,1);
sq.prepare('INSERT INTO keywraps (kid,device,wrap,created) VALUES (?,?,?,1)').run(TK,D,'RA==');
v=await view(cy,C);ok(!sq.prepare('SELECT 1 FROM keywraps WHERE device=?').get(D),"Dee left the tribe: her browser's copy is deleted");
ok(v.rotate===false&&(await view(ann,A)).rotate===true,'members are not asked to change the key; the leader is');
ok((await act(cy,C,{action:'rotate',kid:rnd(8),chk:rnd(16),wraps:[{device:C,wrap:'Qw=='}]})).err,'a member cannot change the tribe key');
// rows: one locked with the old key, one old unlocked row (from before encryption)
sq.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,kid,enc,by_addr,by_name,updated) VALUES (?,?,'','','',0,?,?,?,?,5)`).run('tribe:'+AG+'@'+P7,rnd(16),TK,'e1.'+TK+'.T0xE',bob.address,'Bob');
sq.prepare(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated) VALUES (?,?,?,?,?,?,?,?,6)`).run('tribe:'+AG+'@'+P7,'x','y','X','Y',5,cy.address,'Cy');
const NK=rnd(8);v=await act(ann,A,{action:'rotate',kid:NK,chk:rnd(16),wraps:[{device:A,wrap:'TkE='},{device:B,wrap:'TkI='},{device:C,wrap:'TkM='},{device:E,wrap:'TkU='}]});
ok(v.scopes.tribe.current===NK&&!v.rotate&&v.scopes.tribe.kids.length===2,'leader changes the key: new key current, old one kept while rows still use it');
ok(!sq.prepare('SELECT 1 FROM keywraps WHERE device=? AND kid=?').get(E,NK)&&sq.prepare('SELECT 1 FROM keywraps WHERE device=? AND kid=?').get(C,NK),'the new key went to tribemates only');
const rows=sq.prepare("SELECT id,a FROM dist WHERE scope=?").all('tribe:'+AG+'@'+P7),old=rows.find(r=>r.a==='X'),lk=rows.find(r=>r.a==='');
let rw=await T.rewrite(req('POST',{items:[{table:'dist',id:old.id,k:rnd(16),enc:'e1.'+NK+'.WFk='}]}),env,bob);ok(rw.skipped===1,"a member can't re-lock someone else's row");
rw=await T.rewrite(req('POST',{items:[{table:'dist',id:old.id,k:rnd(16),enc:'e1.'+TK+'.WFk='}]}),env,ann);ok(rw.skipped===1,'re-locking must use the current key');
rw=await T.rewrite(req('POST',{items:[{table:'dist',id:old.id,k:rnd(16),enc:'e1.'+NK+'.WFk='},{table:'dist',id:lk.id,k:rnd(16),enc:'e1.'+NK+'.TkV3'}]}),env,ann);
ok(rw.done===2,'leader re-locks both rows with the new key');
const left=sq.prepare("SELECT a,b,ly,kid FROM dist WHERE scope=?").all('tribe:'+AG+'@'+P7);
ok(left.every(r=>r.a===''&&r.b===''&&r.ly===0&&r.kid===NK),'nothing readable is left in the table: '+JSON.stringify(left));
ok(!sq.prepare('SELECT 1 FROM scope_keys WHERE kid=?').get(TK)&&!sq.prepare('SELECT 1 FROM keywraps WHERE kid=?').get(TK),'the old key is gone once nothing uses it');
// a plain (unlocked) save is refused
ok(await T.space('dist',req('PUT',{a:'P',b:'Q',ly:3,share:true}),env,ann).then(()=>false,e=>/locked/.test(e.message)),'saving unlocked data is refused');
ok(await T.space('dist',req('PUT',{k:rnd(16),enc:'e1.'+TK+'.QQ==',share:true}),env,ann).then(()=>false,e=>/key changed/.test(e.message)),'saving with an old key is refused');
ok(await T.space('dist',req('PUT',{a:'P',b:'Q',ly:3,share:false}),env,bob).then(()=>false,e=>/locked/.test(e.message)),'an unlocked save is refused even on a map with no key yet');
// own browsers: a second browser gets your private key from your first; removing a browser
await act(ann,A,{action:'create',which:'me',kid:rnd(8),chk:rnd(16),wrap:'TUU='});await reg(ann,A2);
v=await view(ann,A);ok(v.grants.some(g=>g.device===A2)&&v.devices.length===2,"Ann's new browser waits for her keys; she sees both browsers");
ok((await act(ann,A,{action:'revoke',device:A})).err,"can't remove the browser you are using");
v=await act(ann,A,{action:'revoke',device:A2});ok(v.devices.length===1,'Ann removes her second browser');
v=await act(ann,A,{action:'revoke',device:C});ok(!sq.prepare('SELECT 1 FROM keywraps WHERE device=?').get(C)&&v.rotate===true,"leader removes Cy's browser from the tribe key: key change asked for");
v=await view(ann,A);ok(v.rotateTo&&!v.rotateTo.some(x=>x.device===C)&&v.rotateTo.some(x=>x.device===B),'the next key goes to Bob but not to the removed browser');
console.log('stored for Bob (all the server has):',JSON.stringify((await view(bob,B)).wraps));
