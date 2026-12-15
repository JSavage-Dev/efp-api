import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import {_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const DB={prepare(sql){let args=[];const st=sq.prepare(sql);const o={bind(...a){args=a;return o},async all(){return {results:st.all(...args)}},async first(){return st.get(...args)},async run(){const r=st.run(...args);return {meta:{changes:Number(r.changes)}}},_run(){st.run(...args)}};return o},async batch(a){a.forEach(x=>x._run());return []}};
let pass=0,fail=0;const ok=(c,m)=>{if(c){pass++;console.log('PASS · '+m)}else{fail++;console.log('FAIL · '+m)}};
const env={DB,SESSION_SECRET:'x'.repeat(40)};await T.ensureTables(env);
// ---- a fake Cycle 8 chain (entity model) plus leftover Cycle 7 objects
const C8='0x'+'b7e1'.padEnd(64,'0'),C7='0x7be1'.padEnd(66,'0'),AG=98000659,ST=1000167;
const W1='0x'+'1'.repeat(64),W2='0x'+'2'.repeat(64),W3='0x'+'3'.repeat(64),E1='0x'+'e1'.repeat(32),E3='0x'+'e3'.repeat(32);
const comp=(inner,t)=>({value:{__typename:'MoveValue',type:{repr:'0x6939::component::Component<'+t+'>'},json:{version:1,inner,name:null}}});
const owned={
 [W1]:[{contents:{type:{repr:C7+'::character::PlayerProfile'},json:{character_id:'0xold1'}}},{contents:{type:{repr:'0x6939::access_cap::AccessCap'},json:{entity:'0xffee',transferable:true}}},{contents:{type:{repr:'0x6939::access_cap::AccessCap'},json:{entity:E1,transferable:false}}}],
 [W2]:[{contents:{type:{repr:C7+'::character::PlayerProfile'},json:{character_id:'0xold2'}}}],
 [W3]:[{contents:{type:{repr:'0x6939::access_cap::AccessCap'},json:{entity:E3,transferable:false}}}]};
const ents={[E1]:[comp({tribe_id:AG,owner:W1},C8+'::identity::Identity'),comp({name:'James Savage',description:'',url:''},'0x2feb::metadata::Metadata')],
 [E3]:[comp({tribe_id:AG,owner:W1},C8+'::identity::Identity')],'0xffee':[]};
const objs={'0xold1':{type:{repr:C7+'::character::Character'},json:{tribe_id:AG,metadata:{name:'James Savage'}}},'0xold2':{type:{repr:C7+'::character::Character'},json:{tribe_id:AG,metadata:{name:'Nickle Eye'}}}};
const ev={CharacterCreated:[['0xa',ST,'2026-12-15T10:00:00Z'],['0xb',AG,'2026-12-15T10:00:01Z'],['0xc',AG,'2026-12-15T10:00:02Z']],CharacterUpdated:[['0xa',AG,'2026-12-15T11:00:00Z'],['0xc',ST,'2026-12-15T12:00:00Z']]};
globalThis.fetch=async(u,o)=>{if(!o||!o.body)return new Response('',{status:404});const q=JSON.parse(o.body),v=q.variables;let data;
 if(q.query.includes('address(address:$o)'))data={address:{objects:{pageInfo:{hasNextPage:false},nodes:owned[v.o]||[]}}};
 else if(q.query.includes('dynamicFields'))data={object:{dynamicFields:{nodes:ents[v.id]||[]}}};
 else if(q.query.includes('asMoveObject'))data={object:{asMoveObject:{contents:objs[v.id]}}};
 else if(q.query.includes('events(')){const k=v.t.split('::').pop(),ok8=v.t.startsWith(C8+'::identity::');data={events:{pageInfo:{hasNextPage:false,endCursor:'z'},nodes:ok8?(ev[k]||[]).map(([c,t,at],i)=>({timestamp:at,contents:{json:{character_id:c,tribe_id:t}},transaction:{digest:k+i}})):[]}}}
 return new Response(JSON.stringify({data}))};
let w=await T.lookupCharacter(W1,env);
ok(w.kind==='identity'&&w.cycle===C8&&w.characterId===E1&&w.tribeId===AG&&w.name==='James Savage','a Cycle 8 wallet signs in as its Cycle 8 character: '+JSON.stringify({cycle:w.cycle.slice(0,8),tribe:w.tribeId,name:w.name}));
w=await T.lookupCharacter(W2,env);ok(w.kind==='character'&&w.cycle===C7&&w.name==='Nickle Eye','a wallet with only Cycle 7 objects still signs in as before');
let e=await T.lookupCharacter(W3,env).catch(x=>x);ok(e instanceof Error,"a pass whose character belongs to another wallet is ignored");
await T.noteCycle(env,{cycle:C8,kind:'identity'});
const sc=await T.scanHistory(env,C8,10);ok(sc.complete,'Cycle 8 join history read from identity events');
const ros=(await T.roster(env,C8,AG)).map(r=>r.character_id).sort();
ok(JSON.stringify(ros)===JSON.stringify(['0x'+'a'.padStart(64,'0'),'0x'+'b'.padStart(64,'0')]),'roster: Bob made in the tribe, Ann joined later, Cy left: '+ros.map(r=>r.slice(-1)).join(','));
console.log(`${pass} passed, ${fail} failed`);
