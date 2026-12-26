// Circles (groups of friends with their own locked map) and the master map (open to everyone signed in, 24 hours late)
import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import crypto from 'node:crypto';import {_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const stmt=(sql)=>{let args=[];const st=sq.prepare(sql);const o={bind(...a){if(/LIKE\s*\?/.test(sql)&&a.some(x=>typeof x==='string'&&x.includes('%')&&x.length>50))throw new Error('D1_ERROR: LIKE or GLOB pattern too complex');args=a;return o},async all(){return {results:st.all(...args)}},async first(){return st.get(...args)},async run(){const r=st.run(...args);return {meta:{changes:Number(r.changes)}}}};return o};
const DB={prepare:stmt,async batch(a){for(const x of a)await x.run();return []}};
globalThis.fetch=async(u,o)=>{const q=JSON.parse(o.body).query;return new Response(JSON.stringify({data:q.includes('events(')?{events:{pageInfo:{hasNextPage:false},nodes:[]}}:{transactions:{pageInfo:{hasNextPage:false,endCursor:'x'},nodes:[]}}}))};
const env={DB};const CY='0x'+'8'.repeat(64),ok=(c,m)=>console.log((c?'PASS':'FAIL')+' · '+m);
const who=(n,c,tribe)=>({address:'0x'+n.toLowerCase(),character:n,characterId:c,tribeId:tribe||1000167,tribe:'x',scope:'private',shared:false,cycle:CY});
const ann=who('Ann','a8'),bob=who('Bob','b8'),cy=who('Cy','c8');
const req=(m,b,u)=>new Request(u||'https://x/api/x',{method:m,body:b?JSON.stringify(b):undefined,headers:{'content-type':'application/json'}});
const circ=(me,m,b)=>T.circleRoute(req(m,b),env,me).then(r=>r,e=>({err:e.message}));
const devs={},PUB=Buffer.concat([Buffer.from([4]),crypto.randomBytes(64)]).toString('base64'),rnd=n=>crypto.randomBytes(n).toString('hex');
const kreq=(me,m,b)=>new Request('https://x/api/keys',{method:m,body:b?JSON.stringify(b):undefined,headers:{'content-type':'application/json','x-efp-device':devs[me.address]||=rnd(16)}});
const kv=async me=>{let v=await T.keysView(kreq(me,'GET'),env,me);if(!v.device)v=await T.keysAction(kreq(me,'POST',{action:'register',device:devs[me.address],pub:PUB}),env,me);return v};
const kact=(me,b)=>T.keysAction(kreq(me,'POST',b),env,me).then(r=>r,e=>({err:e.message}));
const sget=(me,g=true)=>T.space('space',req('GET'),env,me,new URL('https://x/api/space'+(g?'?groups=1':'')));
const sput=(me,route,b,m='PUT')=>T.space(route,req(m,b),env,me).then(r=>r,e=>({err:e.message}));
let NOW=Date.now();const realNow=Date.now;Date.now=()=>NOW;

await T.ensureTables(env);
// ---- circles
let r=await circ(ann,'POST',{action:'create',name:'Mining allies'});const C=r.created;ok(C&&r.circles.length===1&&r.circles[0].members.length===1,'Ann makes a circle');
const code=r.circles[0].code;
r=await circ(bob,'POST',{action:'join',id:C,code:'0'.repeat(24)});ok(r.err,'a wrong invite code is refused');
r=await circ(bob,'POST',{action:'join',id:C,code});ok(r.joined===C&&r.circles[0].members.length===2,'Bob joins with the link');
r=await circ(cy,'POST',{action:'extras',id:C,on:true});ok(r.err,'someone outside the circle cannot change it');
r=await circ(bob,'POST',{action:'extras',id:C,on:true});ok(r.circles[0].extras===true,'any member can switch the master map extras (no leader)');
r=await circ(bob,'POST',{action:'kick',id:C});ok(r.err,'there is no way to remove someone else');

// ---- the circle's key
let v=await kv(ann);ok(v.scopes['c:'+C]&&!v.scopes['c:'+C].current,'the circle has its own map key slot');
const K1=rnd(8);v=await kact(ann,{action:'create',which:'c:'+C,kid:K1,chk:rnd(16),wrap:'d3JhcA=='});ok(v.scopes&&v.scopes['c:'+C].current===K1,'Ann makes the circle key');
await kv(bob);await kv(cy);v=await kv(ann);
ok(v.grants.some(g=>g.kid===K1&&g.device===devs[bob.address])&&!v.grants.some(g=>g.device===devs[cy.address]),"Ann's browser is asked to pass the key to Bob's browser, not Cy's");
await kact(ann,{action:'grant',wraps:[{kid:K1,device:devs[bob.address],wrap:'d3JhcA=='},{kid:K1,device:devs[cy.address],wrap:'d3JhcA=='}]});
ok(sq.prepare('SELECT COUNT(*) n FROM keywraps WHERE kid=?').get(K1).n===2,'the copy for Cy (not a member) is refused');

// ---- sharing to the circle
r=await sput(ann,'dist',{k:rnd(16),enc:'e1.'+K1+'.QUJD',to:'c:'+C});ok(r.ok,'Ann shares a distance with the circle');
r=await sput(cy,'dist',{k:rnd(16),enc:'e1.'+K1+'.QUJD',to:'c:'+C});ok(r.err,'Cy cannot write to a circle she is not in');
let g=await sget(bob);ok(g.dist.length===1&&g.dist[0].to==='c:'+C&&g.circles.length===1,'Bob sees it, marked as from the circle');
g=await sget(cy);ok(g.dist.length===0,'Cy does not');
g=await sget(bob,false);ok(g.dist.length===0&&!g.circles,'pages that do not ask for groups see nothing new');
r=await sput(ann,'dist',{k:rnd(16),enc:'e1.'+K1+'.QUJD',to:'c:'+C,share:true});ok(r.err,'one place per save');

// ---- leaving
r=await circ(bob,'POST',{action:'leave',id:C});ok(r.circles.length===0,'Bob leaves by himself');
ok(sq.prepare('SELECT COUNT(*) n FROM keywraps WHERE kid=? AND device=?').get(K1,devs[bob.address]).n===0,"Bob's browser loses the circle key");
v=await kv(ann);ok(v.rotateCircles.length===1&&v.rotateCircles[0].which==='c:'+C&&v.rotateCircles[0].to.every(t=>t.device!==devs[bob.address]),"Ann's browser is asked to change the key, for members only");
const K2=rnd(8);v=await kact(ann,{action:'rotate',which:'c:'+C,kid:K2,chk:rnd(16),wraps:[{device:devs[ann.address],wrap:'d3JhcA=='},{device:devs[bob.address],wrap:'d3JhcA=='}]});
ok(v.scopes['c:'+C].current===K2&&sq.prepare('SELECT COUNT(*) n FROM keywraps WHERE kid=?').get(K2).n===1,'any member changes it; no copy for Bob');
g=await sget(ann);ok(g.dist.length===1,'what was shared stays');
r=await circ(ann,'POST',{action:'newlink',id:C});ok(r.circles[0].code!==code,'a new invite link replaces the old one');
r=await circ(bob,'POST',{action:'join',id:C,code});ok(r.err,'the old link stops working');
r=await circ(ann,'POST',{action:'leave',id:C});
ok(!sq.prepare('SELECT COUNT(*) n FROM circles').get().n&&!sq.prepare("SELECT COUNT(*) n FROM dist WHERE scope LIKE 'circle:%'").get().n&&!sq.prepare("SELECT COUNT(*) n FROM scope_keys WHERE scope LIKE 'circle:%'").get().n,'the last one out removes the circle, its map and its keys');

// ---- master map
r=await sput(ann,'sys',{to:'master',sys:'UV3|911',data:{suns:1}});ok(r.ok&&r.showsAt===NOW+864e5,'Ann shares a system to the master map: it shows in 24 hours');
g=await sget(bob);ok(g.master.systems.length===0,'Bob cannot see it yet');
g=await sget(ann);ok(g.master.systems.length===1&&g.master.systems[0].waiting===NOW+864e5,'Ann sees her own, with when it will show');
NOW+=864e5+1;g=await sget(bob);ok(g.master.systems.length===1&&g.master.systems[0].by_name==='A player'&&g.master.systems[0].data.suns===1,'a day later Bob sees it, finder hidden');
r=await sput(ann,'sys',{to:'master',sys:'UV3|911',data:{suns:2},named:true});
g=await sget(bob);ok(g.master.systems[0].data.suns===1,'a newer scan waits its own 24 hours; the old one stays up');
r=await sput(ann,'sys',{to:'master',sys:'UV3|911'},'DELETE');g=await sget(bob);ok(r.kept&&g.master.systems[0].data.suns===1,'stopping keeps what is out; the waiting update never goes');
NOW+=864e5+1;g=await sget(bob);ok(g.master.systems[0].data.suns===1,'(and stays gone)');
r=await sput(ann,'sys',{to:'master',sys:'UV3|911',data:{suns:3},named:true,now:true});g=await sget(bob);ok(g.master.systems[0].data.suns===3&&g.master.systems[0].by_name==='Ann','"push it now" shows straight away, with her name when she opts in');
r=await sput(bob,'sys',{to:'master',sys:'UV3|911',data:{suns:9},now:true});g=await sget(cy);ok(g.master.systems.length===2,'each finder has their own copy: Bob cannot overwrite Ann');
r=await sput(ann,'place',{to:'master',label:'x'});ok(r.err,'assemblies never go on the master map');
r=await sput(ann,'dist',{to:'master',a:'A',b:'B',ly:12});NOW+=864e5+1;g=await sget(cy);ok(g.master.dist.length===1&&g.master.dist[0].ly===12,'star distances can go on it too');
r=await sput(ann,'sys',{to:'master',sys:'Fresh'});r=await sput(ann,'sys',{to:'master',sys:'Fresh'},'DELETE');ok(r.removed===1,'stopping before it shows: it never goes out');
r=await sput({...ann,sandbox:'leader'},'sys',{to:'master',sys:'S',now:true});ok(r.err,'the sandbox stays off the master map');
Date.now=realNow;
