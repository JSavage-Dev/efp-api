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
// the browser locks map contents before saving (end-to-end encryption); this stands in for it: a key id per map,
// lookup codes from the name, contents packed with that key id (the server never sees a real key either way)
import crypto from 'node:crypto';
const devs={},PUB=Buffer.concat([Buffer.from([4]),crypto.randomBytes(64)]).toString('base64'),rnd=n=>crypto.randomBytes(n).toString('hex');
const kreq=(me,m,b)=>new Request('https://x/api/keys',{method:m,body:b?JSON.stringify(b):undefined,headers:{'content-type':'application/json','x-efp-device':devs[me.address]||=rnd(16)}});
async function keys(me){let v=await T.keysView(kreq(me,'GET'),env,me);if(!v.device)v=await T.keysAction(kreq(me,'POST',{action:'register',device:devs[me.address],pub:PUB}),env,me);
 for(const w of ['me','tribe'])if(v.scopes[w]&&!v.scopes[w].current)v=await T.keysAction(kreq(me,'POST',{action:'create',which:w,kid:rnd(8),chk:rnd(16),wrap:'d3JhcA=='}),env,me);return v}
const idx=(kid,t,n)=>crypto.createHmac('sha256',kid).update(t+':'+String(n).trim().toLowerCase()).digest('hex').slice(0,32);
const pack=(kid,o)=>'e1.'+kid+'.'+Buffer.from(JSON.stringify(o)).toString('base64');
const unpack=r=>{if(r&&r.enc){Object.assign(r,JSON.parse(Buffer.from(r.enc.split('.')[2],'base64').toString()))}return r};
const space0=T.space;
T.space=async(route,rq,e,me,url)=>{
 if(route==='space'){const g=await space0(route,rq,e,me,url);['dist','places','systems','pending','review'].forEach(k=>(g[k]||[]).forEach(unpack));return g}
 const b=await rq.json().catch(()=>({})),v=await keys(me),kid=v.scopes[b.share?'tribe':'me']?.current||rnd(8),del=rq.method==='DELETE';
 let o;if(route==='dist'){const [x,y]=[b.a,b.b].sort((p,q)=>p.toLowerCase()<q.toLowerCase()?-1:1);o={k:idx(kid,'d',x+'|'+y),enc:del?undefined:pack(kid,{a:x,b:y,ly:b.ly})}}
 else if(route==='place')o={k:idx(kid,'p',b.label),enc:del?undefined:pack(kid,{label:b.label,sys:b.sys,ls:b.ls})};
 else o={k:idx(kid,'s',b.sys),enc:del?undefined:pack(kid,{sys:b.sys,data:b.data||{}})};
 return space0(route,new Request(rq.url,{method:rq.method,body:JSON.stringify({...o,share:b.share}),headers:{'content-type':'application/json'}}),e,me,url)};


await T.ensureTables(env);
await T.tribeView(env,ann);await T.tribeAction(req('POST',{action:'officer',id:'b7',on:true}),env,ann);
await keys(ann);const kid=(await T.keysView?null:null);
const cur=sq.prepare("SELECT kid FROM scope_keys WHERE scope LIKE 'tribe:%' AND current=1").get();
const K=cur?cur.kid:null;
const st=(me,m,b)=>T.stockRoute(req(m,b),env,me).then(r=>r,e=>({err:e.message}));
const cl=(me,m,b)=>T.claimRoute(req(m,b),env,me).then(r=>r,e=>({err:e.message}));
let r=await st(ann,'PUT',{k:'base',kid:K,enc:'E1',audience:['c7'],expire_days:3});ok(r.ok&&r.id,'leader shares stock with Cy only: '+JSON.stringify(r));
let g=await st(cy,'GET');ok(g.stock.length===1&&g.stock[0].audience===undefined,'Cy sees it (audience hidden from her)');
g=await st(bob,'GET');ok(g.stock.length===0,'officer Bob is not in the audience');
r=await st(ann,'PUT',{k:'base',kid:K,enc:'E1',audience:'officers'});g=await st(bob,'GET');ok(g.stock.length===1,'officers audience: Bob sees it');
g=await st(cy,'GET');ok(g.stock.length===0,'member Cy no longer');
await st(ann,'PUT',{k:'base',kid:K,enc:'E1',audience:'tribe'});
const sid=(await st(cy,'GET')).stock[0].id;
r=await cl(cy,'POST',{stock_id:sid,kid:K,enc:'C1'});ok(r.ok&&r.id,'Cy reserves');const cid=r.id;
r=await cl(bob,'POST',{stock_id:sid,kid:K,enc:'C2'});ok(r.ok,'Bob reserves too');const bid=r.id;
ok((await cl(ann,'POST',{stock_id:sid,kid:K,enc:'C3'})).err,'owner cannot reserve own stock');
g=await st(ann,'GET');ok(g.claims.length===2,'owner sees both reservations');
ok((await cl(bob,'PUT',{id:cid,state:'taken'})).err,"Bob can't mark Cy's claim");
ok((await cl(cy,'PUT',{id:cid,state:'taken'})).ok,'Cy marks hers taken');
r=await st(ann,'PUT',{k:'base',kid:K,enc:'E2',audience:'tribe'});ok(r.cleared===1,'owner update clears the taken claim, keeps open ones');
g=await st(cy,'GET');ok(g.claims.length===1&&g.claims[0].id===bid&&g.stock[0].enc==='E2','fresh stock, Bob\'s claim stays');
ok((await cl(cy,'DELETE',{id:bid})).err,"Cy can't remove Bob's claim");
ok((await cl(ann,'DELETE',{id:bid})).ok,'owner clears a claim');
// per-person: Cy can't see stock
await T.tribeAction(req('POST',{action:'person',id:'c7',perms:{seeStock:false}}),env,ann);
g=await st(cy,'GET');ok(g.stock.length===0,'seeStock off for Cy hides it');
// expiry
r=await cl(bob,'POST',{stock_id:sid,kid:K,enc:'C4'});sq.prepare('UPDATE claims SET expires=1 WHERE id=?').run(r.id);g=await st(ann,'GET');ok(!g.claims.some(c=>c.id===r.id),'expired claims disappear');
ok((await st(cy,'PUT',{k:'x',kid:'bogus',enc:'E',audience:'tribe'})).err,'stale key refused');
r=await st(ann,'DELETE',{k:'base'});ok(r.removed===1&&sq.prepare('SELECT COUNT(*) n FROM claims').get().n===0,'stop sharing removes stock and claims');
const a=await T.auditRoute(req('GET'),env,ann,new URL('https://x/api/audit?char=c7'));ok(a.items.some(x=>x.act==='reserved from stock of')&&a.items.some(x=>x.act==='took reserved items from'),'log: reservations');
