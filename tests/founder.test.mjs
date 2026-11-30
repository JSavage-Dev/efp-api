import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import {_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const DB={prepare(sql){let args=[];const st=sq.prepare(sql);const o={bind(...a){args=a;return o},async all(){return {results:st.all(...args)}},async first(){return st.get(...args)},async run(){const r=st.run(...args);return {meta:{changes:Number(r.changes)}}},_run(){st.run(...args)}};return o},async batch(a){a.forEach(x=>x._run());return []}};
// a fake chain: 7 characters, Agency = 98000659; Ann founds it, Bob joins, Ann leaves later, Cy joins
const AG=98000659,ST=1000167,P='0xabc123';
const chars={'0xa':['Ann',ST],'0xb':['Bob',ST],'0xc':['Cy',ST],'0xd':['Dee',ST],'0xe':['Eve',ST],'0xf':['Fox',ST],'0x9':['Gus',ST]};
const created=Object.keys(chars).map((k,i)=>({timestamp:'2026-10-0'+(1+i%5)+'T10:00:0'+i+'Z',contents:{json:{character_id:k,tribe_id:ST}},transaction:{digest:'c'+k}}));
const moves=[['0xa',ST,AG,'2026-10-10T12:00:00Z'],['0xb',ST,AG,'2026-10-11T09:00:00Z'],['0xd',ST,99000001,'2026-10-11T10:00:00Z'],['0xc',ST,AG,'2026-10-12T09:00:00Z'],['0xa',AG,99000001,'2026-11-20T09:00:00Z']];
const cur={};moves.forEach(m=>cur[m[0]]=m[2]);
let calls=0;
globalThis.fetch=async(u,o)=>{calls++;const q=JSON.parse(o.body),v=q.variables;let data;
 const pg=(arr,a,n=2)=>{const i=a?+a:0;return {pageInfo:{hasNextPage:i+n<arr.length,endCursor:String(i+n)},nodes:arr.slice(i,i+n)}};
 if(q.query.includes('events(')){if(v.t!==P+'::character::CharacterCreatedEvent')throw 0;data={events:pg(created,v.a)}}
 else if(q.query.includes('transactions(')){if(v.f!==P+'::character::update_tribe')throw 0;data={transactions:pg(moves.map((m,i)=>({digest:'t'+i,effects:{timestamp:m[3],objectChanges:{nodes:[{address:m[0],inputState:{asMoveObject:{contents:{json:{tribe_id:m[1]}}}},outputState:{asMoveObject:{contents:{type:{repr:P+'::character::Character'},json:{tribe_id:m[2],metadata:{name:chars[m[0]][0]}}}}}},{address:'0xacl',inputState:null,outputState:{asMoveObject:{contents:{type:{repr:P+'::access::AdminACL'},json:{}}}}}]}}})),v.a)}}
 else if(q.query.includes('type{repr}}}}}')&&!q.query.includes('json'))data={object:{asMoveObject:{contents:{type:{repr:P+'::character::Character'}}}}};
 else {const c=chars[v.id];data={object:{asMoveObject:{contents:{json:{tribe_id:cur[v.id]||c[1],metadata:{name:c[0]}}}}}}}
 return new Response(JSON.stringify({data}))};
const env={DB};const me={address:'0xb0b',characterId:'0xb',tribeId:AG,cycle:P};const url=new URL('https://x/api/tribe-founder');
await T.ensureTables(env);
for(let i=1;i<=3;i++){const r=await T.tribeFounder(url,env,me);console.log('call',i,'complete',r.scan.complete,'| founder',r.founder&&r.founder.name,r.founder&&r.founder.stillIn,'| leaderGuess',r.leaderGuess&&r.leaderGuess.name,'| joined',r.joinedTotal,'left',r.leftTotal,'|',r.warning||'');if(r.scan.complete)break}
try{await T.tribeFounder(new URL('https://x/api/tribe-founder?tribe=99000001'),env,me)}catch(e){console.log('other tribe ->',e.message)}
console.log('fetch calls',calls);
