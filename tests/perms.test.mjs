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
const P7v=P7;
let v=await T.tribeView(env,ann);ok(v.role==='leader','Ann leads');
// Bob officer, Cy member
await T.tribeAction(req('POST',{action:'officer',id:'b7',on:true}),env,ann);
ok((await put(cy,{a:'C1',b:'C2',ly:4,share:true}))==='ok','member Cy adds by default');
// per person: Cy may not add
await T.tribeAction(req('POST',{action:'person',id:'c7',perms:{memberAdd:false,seeDist:false}}),env,ann);
ok((await put(cy,{a:'C3',b:'C4',ly:4,share:true})).startsWith('ERR'),'Cy blocked from adding (own setting)');
let g=await get(cy);ok(g.dist.filter(d=>d.shared&&!d.mine).length===0&&g.you.limited.includes('seeDist'),'Cy no longer sees others\' distances');
ok(g.you.settings&&g.you.settings.people===undefined,'members never see the per-person list');
// tribe setting change keeps the per-person ones
await T.tribeAction(req('POST',{action:'settings',settings:{seeNames:false}}),env,ann);
ok((await put(cy,{a:'C5',b:'C6',ly:4,share:true})).startsWith('ERR'),'per-person setting survives a tribe settings change');
// officer: allowed everything until the leader turns something off for them
ok((await put(bob,{a:'B1',b:'B2',ly:3,share:true}))==='ok','officer Bob adds');
g=await get(bob);ok(g.dist.some(d=>d.by_name==='Cy'),'officer sees names even with seeNames off for members');
await T.tribeAction(req('POST',{action:'person',id:'b7',perms:{seeNames:false,review:false,memberEditOthers:false}}),env,ann);
g=await get(bob);ok(!g.dist.some(d=>d.by_name==='Cy'),'officer Bob: names hidden for him now');
const cyK=sq.prepare("SELECT a_key FROM dist WHERE by_addr='0xCy' AND scope LIKE 'tribe:%'").get().a_key,delRaw=me=>space0('dist',new Request('https://x/api/dist',{method:'DELETE',body:JSON.stringify({k:cyK,share:true}),headers:{'content-type':'application/json'}}),env,me).then(r=>'ok '+r.removed,e=>'ERR '+e.message);
ok((await delRaw(bob)).startsWith('ERR'),"officer Bob can't remove Cy's entry any more");
try{await T.sysReview(req('POST',{id:1,action:'reject'}),env,bob);ok(false,'review blocked')}catch(e){ok(/review/i.test(e.message),'officer Bob lost scan reviews: '+e.message)}
v=await T.tribeView(env,bob);ok(v.mine&&v.mine.review===false&&v.people&&v.people.b7,'Bob sees his own limits');
// clear one setting back
await T.tribeAction(req('POST',{action:'person',id:'b7',perms:{memberEditOthers:null}}),env,ann);
ok((await delRaw(bob))==='ok 1','null puts it back: Bob removes again');
// members can't be given officer extras
await T.tribeAction(req('POST',{action:'person',id:'c7',perms:{review:true}}),env,ann);
try{await T.sysReview(req('POST',{id:1,action:'reject'}),env,cy);ok(false,'x')}catch(e){ok(/officers/i.test(e.message),'members still cannot review')}
try{await T.tribeAction(req('POST',{action:'person',id:'a7',perms:{seeDist:false}}),env,ann);ok(false,'x')}catch(e){ok(/leader/.test(e.message),'leader has no limits')}
try{await T.tribeAction(req('POST',{action:'person',id:'c7',perms:{memberAdd:true}}),env,bob);ok(false,'x')}catch(e){ok(/leader/.test(e.message),'only the leader sets them')}
// the log
const au=async(me,c)=>T.auditRoute(req('GET'),env,me,new URL('https://x/api/audit'+(c?'?char='+c:'')));
let a=await au(ann,'c7');ok(a.items.length>=1&&a.items.every(x=>x.char_id==='c7')&&a.items.some(x=>x.act==='added'&&x.tbl==='dist'),'log: Cy added a distance');
ok(a.items.every(x=>!('enc' in x)),'log holds no contents');
a=await au(ann,'b7');ok(a.items.some(x=>x.act==='removed'),'log: Bob removed an entry');
a=await au(ann,'a7');ok(a.items.some(x=>x.act==='changed permissions of'&&x.extra==='Bob')&&a.items.some(x=>x.act==='made officer'),'log: leader actions');
ok((await au(ann)).counts.length>=3,'counts per person');
try{await au(bob,'c7');ok(false,'x')}catch(e){ok(/leader/.test(e.message),'only the leader reads the log')}
const n0=sq.prepare('SELECT COUNT(*) n FROM audit').get().n;await put(cy,{a:'P1',b:'P2',ly:1,share:false});ok(sq.prepare('SELECT COUNT(*) n FROM audit').get().n===n0,'private saves are not logged');
