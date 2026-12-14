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
// ---- the 30-day bin
const now=Date.now(),SC='tribe:'+AG+'@'+P7;
const sput=(me,route,b,m='PUT')=>T.space(route,req(m,b),env,me).then(r=>r,e=>({err:e.message}));
const KID=rnd(8);sq.prepare('INSERT INTO scope_keys (scope,kid,current,chk,created) VALUES (?,?,1,?,1)').run(SC,KID,rnd(16));
const enc=t=>'e1.'+KID+'.'+Buffer.from(t).toString('base64');
const K1=rnd(16);
let r=await sput(bob,'dist',{share:true,k:K1,kid:KID,enc:enc('bob 100ly')});ok(r.ok,'Bob shares a distance');
sq.prepare('UPDATE dist SET updated=? WHERE a_key=?').run(now-2*3600e3,K1);
r=await sput(bob,'dist',{share:true,k:K1,kid:KID,enc:enc('bob junk')});ok(r.ok,'two hours later Bob overwrites it with junk');
r=await sput(bob,'dist',{share:true,k:K1,kid:KID,enc:enc('bob junk 2')});ok(sq.prepare('SELECT COUNT(*) n FROM trash').get().n===1,'the old version is kept once (quick re-saves are one change)');
r=await sput(bob,'dist',{share:true,k:K1},'DELETE');ok(r.removed===1&&sq.prepare("SELECT COUNT(*) n FROM trash WHERE what='removed'").get().n===1,'then he removes it: kept in the bin too');
ok((await T.trashRoute(req('GET'),env,bob).catch(e=>({err:e.message}))).err,"a member can't see the bin");
let tv=await T.trashRoute(req('GET'),env,ann);ok(tv.items.length===2&&tv.items.every(i=>i.enc&&!i.a),'the leader sees 2 binned entries, still locked: '+tv.items.map(i=>i.what+' by '+i.gone_name).join(', '));
const orig=tv.items.find(i=>i.what==='changed');
tv=await T.trashRoute(req('POST',{id:orig.id}),env,ann);
const back=sq.prepare('SELECT enc,by_name FROM dist WHERE a_key=?').get(K1);ok(back&&back.enc===enc('bob 100ly')&&back.by_name==='Bob','undo brings back the original, still credited to Bob');
ok(tv.items.length===1,'and it leaves the bin');
tv=await T.trashRoute(req('POST',{id:tv.items[0].id,action:'forget'}),env,ann);ok(tv.items.length===0,'an entry can be cleared from the bin');
// private entries never go in the bin
const MK=rnd(8);sq.prepare('INSERT INTO scope_keys (scope,kid,current,chk,created) VALUES (?,?,1,?,1)').run('me:'+bob.address+'@'+P7,MK,rnd(16));const PK=rnd(16),pe='e1.'+MK+'.QQ==';
await sput(bob,'dist',{k:PK,kid:MK,enc:pe});sq.prepare('UPDATE dist SET updated=1 WHERE a_key=?').run(PK);await sput(bob,'dist',{k:PK},'DELETE');ok(sq.prepare('SELECT COUNT(*) n FROM trash').get().n===0,'private entries are not binned');
// old binned rows past 30 days are purged on the next write
sq.prepare("INSERT INTO trash (tbl,scope,k,kid,enc,what,at) VALUES ('dist',?,?,?,?,'removed',?)").run(SC,rnd(16),KID,enc('ancient'),now-40*864e5);
await sput(bob,'dist',{share:true,k:K1},'DELETE');ok(sq.prepare("SELECT COUNT(*) n FROM trash WHERE enc=?").get(enc('ancient')).n===0,'entries older than 30 days are cleared');
