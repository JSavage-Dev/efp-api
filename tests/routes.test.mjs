// Every request the planner makes must get past the Worker's front door (a handler that isn't on the allowed list answers 404).
import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import worker,{_test as T} from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const DB={prepare(sql){let a=[];const st=sq.prepare(sql),o={bind(...x){a=x;return o},async all(){return{results:st.all(...a)}},async first(){return st.get(...a)},async run(){return{meta:{changes:Number(st.run(...a).changes)}}}};return o},async batch(l){for(const x of l)await x.run();return[]}};
globalThis.fetch=async(u,o)=>{const q=JSON.parse(o.body).query;return new Response(JSON.stringify({data:q.includes('events(')?{events:{pageInfo:{hasNextPage:false},nodes:[]}}:{transactions:{pageInfo:{hasNextPage:false,endCursor:'x'},nodes:[]}}}))};
const env={DB,SESSION_SECRET:'test'},ok=(c,m)=>console.log((c?'PASS':'FAIL')+' · '+m);
const token=await T.signToken({a:'0x'+'1'.repeat(64),c:'c1',n:'Ann',t:98000659,tn:'The Agency',s:'tribe:98000659',cy:'0x8888',exp:Date.now()+1e6},'test');
const call=(m,r,signedIn=true)=>worker.fetch(new Request('https://x/api/'+r,{method:m,headers:{'content-type':'application/json',...(signedIn?{authorization:'Bearer '+token}:{})},body:m==='GET'?undefined:'{}'}),env);
for(const r of ['stock','claim','audit','space','tribe','keys','trash','circle'])ok((await call('GET',r,false)).status===401,r+' needs a sign-in');
for(const [m,r] of [['GET','space'],['GET','tribe'],['GET','keys'],['GET','stock'],['GET','circle']]){const x=await call(m,r),j=await x.json();ok(x.status===200&&j.ok,`${m} ${r} works when signed in (${x.status} ${j.error||'ok'})`)}
for(const [m,r] of [['PUT','stock'],['DELETE','stock'],['POST','claim'],['PUT','claim'],['GET','audit'],['POST','trash']]){const j=await(await call(m,r)).json();ok(j.error!=='Not found',`${m} ${r} reaches its handler (${j.error||'ok'})`)}
ok((await call('GET','nonsense')).status===404,'unknown requests are still refused');
