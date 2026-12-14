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
// ---- recovery phrase, start-fresh, and copy counts
const A=rnd(16),A2=rnd(16),B=rnd(16),R=rnd(16);
await reg(ann,A);await reg(bob,B);
const TK=rnd(8),MK=rnd(8);
await act(ann,A,{action:'create',which:'tribe',kid:TK,chk:rnd(16),wrap:'QUFB'});
let v=await act(ann,A,{action:'create',which:'me',kid:MK,chk:rnd(16),wrap:'QUFB'});
ok(v.role==='leader'&&(await view(bob,B)).role==='member','Ann leads, Bob is a member');
ok(v.scopes.tribe.copies===1&&v.scopes.me.copies===1&&!v.recovery,'one browser holds each key, no recovery phrase yet');
const salt=crypto.randomBytes(16).toString('base64'),blob=crypto.randomBytes(200).toString('base64');
ok((await act(ann,A,{action:'recovery-set',device:R,pub:'bad',salt,blob})).err,'bad recovery data is refused');
v=await act(ann,A,{action:'recovery-set',device:R,pub:PUB(),salt,blob});
ok(v.recovery&&v.recovery.set&&!v.devices.some(d=>d.id===R),'recovery phrase set; it is not listed among your browsers');
ok(v.grants.filter(g=>g.device===R).map(g=>g.kid).sort().join()===[TK,MK].sort().join(),'your browser is asked to pass both keys to the recovery copy');
ok(!(await view(bob,B)).grants.some(g=>g.device===R),"Bob holds nothing, so he isn't asked");
await act(ann,A,{action:'grant',wraps:[{kid:TK,device:R,wrap:'UlQ='},{kid:MK,device:R,wrap:'Uk0='}]});
v=await view(ann,A);ok(v.scopes.tribe.copies===2&&v.scopes.tribe.recovery&&v.scopes.me.recovery,'two copies now: the browser and the recovery phrase');
const g=await act(ann,A2,{action:'recovery-get'});ok(g.err,'an unregistered browser cannot fetch it');
await reg(ann,A2);const gg=await act(ann,A2,{action:'recovery-get'});
ok(gg.recovery&&gg.recovery.blob===blob&&gg.recovery.salt===salt&&gg.recovery.wraps.length===2,'a new browser of yours fetches the locked copy and its two key copies');
ok((await act(bob,B,{action:'recovery-get'})).err,'Bob has no recovery copy (and cannot get Ann\'s)');
const v2=await act(ann,A2,{action:'grant',wraps:[{kid:TK,device:A2,wrap:'QTI='},{kid:MK,device:A2,wrap:'QTJt'}]});
ok(v2.wraps.length===2,'the new browser stores its own copies (unlocked)');
// start fresh
const C2=rnd(16);await reg(bob,C2);
ok((await act(ann,A2,{action:'restart',which:'tribe'})).err,"can't start fresh from a browser that can open the map");
const N=rnd(16);await reg(ann,N);
let r=await act(ann,N,{action:'restart',which:'tribe'});ok(r.err&&/last 7 days/.test(r.err),'refused while a browser that holds the key was used lately: '+r.err);
sq.prepare("UPDATE devices SET seen=1 WHERE addr=?").run(ann.address);
// the recovery copy counts as recent only while its owner keeps signing in (view refreshes it); simulate Ann gone for weeks:
r=await T.keysAction(kq(N,'POST',{action:'restart',which:'tribe'}),env,{...bob}).catch(e=>({err:e.message}));
ok(r.err,"a member can't start the tribe map fresh");
sq.prepare("UPDATE devices SET seen=1 WHERE addr=?").run(ann.address);
const rq=kq(N,'POST',{action:'restart',which:'tribe'});
// call keysAction directly; its view refreshes the recovery copy afterwards, but the check runs first
sq.prepare("DELETE FROM recovery").run();
r=await T.keysAction(rq,env,ann).catch(e=>({err:e.message}));
ok(!r.err&&r.scopes.tribe.current===null,'every holder unused for over 7 days: the leader starts the tribe map fresh');
const NK=rnd(8);r=await act(ann,N,{action:'create',which:'tribe',kid:NK,chk:rnd(16),wrap:'Tk4='});ok(r.scopes.tribe.current===NK,'a new tribe key is made');
ok(sq.prepare('SELECT COUNT(*) n FROM scope_keys WHERE kid=?').get(TK).n===1,'the old key is kept (an old browser that turns up can still re-lock its entries)');
r=await act(ann,N,{action:'restart',which:'me'});ok(!r.err&&r.scopes.me.current===null,'your private map can be started fresh any time from a browser without its key');
