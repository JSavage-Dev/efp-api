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
// data saved before cycles existed (old scope format) must move into cycle 7
sq.exec(`INSERT INTO dist (scope,a_key,b_key,a,b,ly,by_addr,by_name,updated) VALUES ('tribe:${AG}','x','y','X','Y',5,'0xAnn','Ann',1),('me:0xBob','p','q','P','Q',7,'0xBob','Bob',1)`);
await T.ensureTables(env);
ok(sq.prepare("SELECT COUNT(*) n FROM dist WHERE scope LIKE '%@"+P7+"'").get().n===2,'old rows moved into cycle 7');
let v=await T.tribeView(env,ann);ok(v.role==='leader'&&v.leader.how==='first','Ann (first in, still in) is leader');
ok((await T.tribeView(env,bob)).role==='member','Bob is a member');
ok(v.roster.length===3&&!v.roster.some(r=>r.name==='Dee'),'roster has 3, Dee (left) excluded');
ok((await T.tribeView(env,bob)).roster===undefined,'members do not get the roster');
ok((await put(bob,{a:'B1',b:'B2',ly:3,share:true}))==='ok','Bob shares a distance');
await T.tribeAction(req('POST',{action:'settings',settings:{seeDist:false,seeNames:false}}),env,ann);
let g=await get(cy);ok(g.dist.length===0&&g.you.limited.includes('seeDist'),'Cy (member) sees no tribe distances when hidden');
g=await get(bob);ok(g.dist.length===2&&g.dist.some(d=>d.a==='B1'),'Bob still sees his own share + his private one');
g=await get(ann);ok(g.dist.filter(d=>d.shared).length===2&&g.dist.some(d=>d.by_name==='Bob'),'leader sees everything with names');
try{await T.tribeAction(req('POST',{action:'officer',id:'c7',on:true}),env,bob);ok(false,'member blocked')}catch(e){ok(/leader/.test(e.message),'member cannot change roles')}
await T.tribeAction(req('POST',{action:'officer',id:'b7',on:true}),env,ann);
g=await get(bob);ok(g.you.role==='officer'&&g.dist.filter(d=>d.shared).length===2,'Bob as officer sees all');
await T.tribeAction(req('POST',{action:'settings',settings:{memberAdd:false}}),env,ann);
ok((await put(cy,{a:'C1',b:'C2',ly:4,share:true})).startsWith('ERR'),'member cannot add when memberAdd is off');
ok((await put(cy,{a:'C1',b:'C2',ly:4,share:false}))==='ok','member can still save privately');
ok((await put(cy,{a:'B1',b:'B2',share:true},'DELETE')).startsWith('ERR'),"member cannot delete others' entries");
ok((await put(bob,{a:'C1',b:'C2',ly:4,share:true}))==='ok','officer can add');
await T.tribeAction(req('POST',{action:'handoff',id:'b7'}),env,ann);
ok((await T.tribeView(env,bob)).role==='leader'&&(await T.tribeView(env,ann)).role==='officer','handoff: Bob leader, Ann officer');
// ---- shared system scans
const sysPut=(me,b,m='PUT')=>T.space('sys',req(m,b),env,me).then(()=>'ok',e=>'ERR '+e.message);
await T.tribeAction(req('POST',{action:'settings',settings:{memberAdd:true,seeDist:true,seeNames:true}}),env,bob);
const rev=(me,b)=>T.sysReview(req('POST',b),env,me).then(r=>r,e=>({err:e.message}));
let w=await T.space('sys',req('PUT',{sys:'O2N-4KT',data:{bodies:[{id:'S',type:'sun',name:'Star'}],ref:'S'},share:true}),env,cy);ok(w.pending===true,'member Cy shares a scan: it becomes a suggestion');
g=await get(cy);ok(g.systems.filter(x=>x.shared).length===0&&g.pending.length===1&&g.review.length===0,'Cy sees it waiting; the tribe copy is unchanged; members get no review list');
g=await get(bob);ok(g.review.length===1&&g.review[0].by_name==='Cy'&&g.review[0].data.bodies[0].name==='Star','leader sees it in the review list');
ok((await rev(cy,{id:g.review[0].id,action:'approve'})).err,'a member cannot approve');
let rr=await rev(bob,{id:g.review[0].id,action:'approve'});ok(rr.approved,'leader approves');
g=await get(ann);ok(g.systems.length===1&&g.systems[0].data.bodies[0].name==='Star'&&g.systems[0].by_name==='Cy'&&g.review.length===0,'approved scan is live, credited to Cy; review list empty');
ok((await sysPut(ann,{sys:'o2n-4kt',data:{bodies:[{id:'S',type:'sun',name:'Star'},{id:'P',type:'planet',ls:12}],ref:'S'},share:true}))==='ok','officer updates the same system directly (any capitalisation)');
g=await get(cy);ok(g.systems.length===1&&g.systems[0].data.bodies.length===2&&g.systems[0].by_name==='Ann','one document per system, newest save wins');
w=await T.space('sys',req('PUT',{sys:'O2N-4KT',data:{bodies:[]},share:true}),env,cy);g=await get(ann);rr=await rev(ann,{id:g.review[0].id,action:'reject'});
g=await get(cy);ok(rr.rejected&&g.pending.length===0&&g.systems[0].data.bodies.length===2,'officer rejects a suggestion: nothing changes');
await T.tribeAction(req('POST',{action:'settings',settings:{memberScanDirect:true}}),env,bob);
w=await T.space('sys',req('PUT',{sys:'DIRECT-1',data:{bodies:[{id:'S',type:'sun'}]},share:true}),env,cy);ok(!w.pending,'with "publish directly" on, a member scan goes live at once');
await T.tribeAction(req('POST',{action:'settings',settings:{memberScanDirect:false}}),env,bob);
await T.tribeAction(req('POST',{action:'settings',settings:{seeScans:false}}),env,bob);
g=await get(cy);ok(g.systems.filter(x=>x.shared&&x.by_name!=='Cy').length===0&&g.you.limited.includes('seeScans'),'scans hidden from members when the leader turns them off (own saves still show)');
ok((await get(ann)).systems.length===2,'officer still sees scans');
await T.tribeAction(req('POST',{action:'settings',settings:{seeScans:true,memberAdd:false}}),env,bob);
ok((await sysPut(cy,{sys:'NEW-1',data:{bodies:[]},share:true})).startsWith('ERR'),'member cannot add scans when adding is off');
ok((await sysPut(cy,{sys:'NEW-1',data:{bodies:[]},share:false}))==='ok','member can still save a scan privately online');
ok((await sysPut(cy,{sys:'O2N-4KT',share:true},'DELETE')).startsWith('ERR'),"member cannot delete a scan someone else last saved");
await T.tribeAction(req('POST',{action:'settings',settings:{memberAdd:true}}),env,bob);
// ---- cycle 8 starts: new characters, Cy founds the tribe first this time
sq.exec(`INSERT INTO cycles (pkg, first_seen) VALUES ('${P8}', ${Date.parse('2026-12-10')})`);
const cy8=who('Cy','c8',P8),ann8=who('Ann','a8',P8,'0xadmin');
g=await get(cy8);ok(g.you.role==='leader'&&g.you.carry&&g.you.carry.tribe&&g.dist.length===0,'cycle 8: Cy is leader, empty map, asked about carrying over: '+JSON.stringify(g.you.carry));
ok((await get(ann8)).you.carry===null||!(await get(ann8)).you.carry.tribe,'Ann (member now) is not asked about the tribe map');
let r=await T.carryOver(req('POST',{target:'tribe',choice:'carry'}),env,cy8);ok(r.copied===5,'carried 3 tribe distances + 2 scanned systems over');
g=await get(cy8);ok(g.dist.length===3&&g.systems.length===2&&!(g.you.carry&&g.you.carry.tribe),'cycle 8 now has them (scan too), prompt gone');
g=await get(cy8,true);ok(g.readOnly&&g.dist.length>=3,'last cycle still viewable read-only');
const ad=await T.admin('cycles',req('GET'),new URL('https://x/'),env,ann8);ok(ad.cycles.length===2&&ad.current===P8,'admin sees 2 cycles');
const ex=await T.admin('export',req('GET'),new URL('https://x/?cycle='+P7),env,ann8);ok(ex.systems.length===3&&ex.dist.length===5&&ex.tribeHistory.length===5&&ex.roles.length>=2,'export of cycle 7: '+ex.dist.length+' dist, '+ex.tribeHistory.length+' history, '+ex.roles.length+' roles');
try{await T.admin('clear',req('POST',{cycle:P8}),new URL('https://x/'),env,ann8);ok(false,'')}catch(e){ok(/current cycle/.test(e.message),'cannot clear the current cycle')}
await T.admin('clear',req('POST',{cycle:P7}),new URL('https://x/'),env,ann8);
ok(sq.prepare("SELECT COUNT(*) n FROM dist WHERE scope LIKE '%@"+P7+"'").get().n===0&&sq.prepare("SELECT COUNT(*) n FROM dist WHERE scope LIKE '%@"+P8+"'").get().n===3,'cleared cycle 7, cycle 8 untouched');
try{await T.admin('cycles',req('GET'),new URL('https://x/'),env,cy8);ok(false,'')}catch(e){ok(/Admins/.test(e.message),'non-admin refused')}
