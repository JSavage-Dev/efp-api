import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import W,{_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const stmt=(sql)=>{let args=[];const st=sq.prepare(sql);const o={bind(...a){args=a;return o},async all(){return {results:st.all(...args)}},async first(){return st.get(...args)},async run(){const r=st.run(...args);return {meta:{changes:Number(r.changes)}}}};return o};
import crypto from 'node:crypto';
const DB={prepare:stmt,async batch(a){for(const x of a)await x.run();return []}};
const P7='0x7be18d6294e533bedd9a5d70a96ce8d9d4b87a7c74188ba65d3fe966bbed9d92';
globalThis.fetch=async()=>new Response(JSON.stringify({data:{events:{pageInfo:{hasNextPage:false},nodes:[]},transactions:{pageInfo:{hasNextPage:false,endCursor:'x'},nodes:[]}}}));
const env={DB,ADMIN_ADDRS:'0xadmin',SESSION_SECRET:'s'.repeat(40)};
const ok=(c,m)=>console.log((c?'PASS':'FAIL')+' · '+m);
const tok=async a=>T.signToken({a,c:'c-'+a,n:'Name '+a,t:98000659,tn:'The Agency',s:'tribe:98000659',cy:P7,si:Date.now(),exp:Date.now()+3600000},env.SESSION_SECRET);
const ADM=await tok('0xadmin'),OUT=await tok('0xother');
const devs={},rnd=n=>crypto.randomBytes(n).toString('hex'),PUB=()=>Buffer.concat([Buffer.from([4]),crypto.randomBytes(64)]).toString('base64');
const call=async(path,{as,m='GET',b,t=ADM,dev}={})=>{const h={Authorization:'Bearer '+t,'content-type':'application/json'};if(as)h['x-efp-sandbox']=as;if(dev)h['x-efp-device']=dev;
 const r=await W.fetch(new Request('https://x/api/'+path,{method:m,headers:h,body:b?JSON.stringify(b):undefined}),env);return r.json()};
const me=as=>call('me',{as});
let v=await me('as:new');ok(v.address==='sbx:new'&&v.character==='Sandbox Newcomer'&&v.tribeId===1,'the admin can act as a made-up player (own pretend wallet)');
v=await call('me',{as:'as:new',t:OUT});ok(v.address==='0xother','a non-admin sending the same header is just themselves');
v=await call('me',{as:'as:nobody'});ok(v.address==='0xadmin','an unknown player name is ignored');
let t=await call('tribe',{as:'as:lead'});ok(t.role==='leader','Sandbox Founder is the leader (first to join)');
t=await call('tribe',{as:'as:off'});ok(t.role==='officer','Sandbox Officer starts as an officer');
t=await call('tribe',{as:'as:new'});ok(t.role==='member','Sandbox Newcomer is a member');
t=await call('tribe',{as:'as:lead',m:'POST',b:{action:'handoff',id:'sbx:m1'}});
ok((await call('tribe',{as:'as:m1'})).role==='leader'&&(await call('tribe',{as:'as:lead'})).role==='officer','a hand-off really happens between made-up players');
// keys: each player has their own browser key; the key is passed on between them
const reg=async(as)=>{const d=devs[as]=rnd(16);return call('keys',{as,m:'POST',dev:d,b:{action:'register',device:d,pub:PUB()}})};
await reg('as:m1');const TK=rnd(8);v=await call('keys',{as:'as:m1',m:'POST',dev:devs['as:m1'],b:{action:'create',which:'tribe',kid:TK,chk:rnd(16),wrap:'QQ=='}});
ok(v.scopes&&v.scopes.tribe.current===TK,'a made-up player makes the sandbox tribe key');
await reg('as:new');await reg('leader');
v=await call('keys',{as:'as:m1',dev:devs['as:m1']});const g=v.grants.map(x=>x.device);
ok(g.includes(devs['as:new'])&&g.includes(devs['leader']),'the newcomer and your own sandbox browser are waiting for it');
await call('keys',{as:'as:m1',m:'POST',dev:devs['as:m1'],b:{action:'grant',wraps:[{kid:TK,device:devs['as:new'],wrap:'Tg=='}]}});
ok((await call('keys',{as:'as:new',dev:devs['as:new']})).wraps.some(w=>w.kid===TK),'the newcomer gets their copy');
// the newcomer leaves: their copy goes, the key change is asked for, and they see no tribe
v=await call('admin/sandbox-people',{m:'POST',b:{id:'new',inTribe:false}});ok(v.people.find(p=>p.id==='new').inTribe===false,'the admin makes the newcomer leave');
v=await call('keys',{as:'as:m1',dev:devs['as:m1']});ok(v.rotate===true&&!v.grants.some(x=>x.device===devs['as:new']),'the leader is asked to change the key; the leaver is not offered it');
ok(!sq.prepare('SELECT 1 FROM keywraps WHERE device=?').get(devs['as:new']),"the leaver's copy is deleted");
v=await me('as:new');ok(v.shared===false&&!v.tribeId,'the leaver is in no shared tribe');
t=await call('tribe',{as:'as:lead'});ok(!/Newcomer/.test(JSON.stringify(t.roster||[])),'the leaver is off the roster');
await call('admin/sandbox-people',{m:'POST',b:{id:'new',inTribe:true}});ok((await me('as:new')).shared===true,'and can rejoin');
ok((await call('admin/sandbox-people',{t:OUT})).ok===false,'only admins can move made-up players');
// reset clears the made-up players' browsers and keys
await call('admin/sandbox-reset',{as:'leader',m:'POST'});
ok(!sq.prepare("SELECT 1 FROM devices WHERE addr LIKE 'sbx:%'").get()&&!sq.prepare("SELECT 1 FROM scope_keys WHERE scope LIKE 'tribe:1@%'").get(),'reset removes the made-up players\' browsers and the sandbox keys');
ok((await call('tribe',{as:'as:lead'})).role==='leader','and puts roles back (Founder leads again)');
// CORS lets the planner send its browser-key header from the site
const pre=await W.fetch(new Request('https://x/api/keys',{method:'OPTIONS',headers:{Origin:'https://evefrontierplanner.com','Access-Control-Request-Headers':'x-efp-device'}}),env);
ok(/x-efp-device/.test(pre.headers.get('Access-Control-Allow-Headers')||''),'the site may send the browser-key header (cross-site)');
