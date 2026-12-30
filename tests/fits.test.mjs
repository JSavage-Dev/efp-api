// Short links for shared fits: public, same fit = same id, read back, bad input refused.
import fs from 'node:fs';import { DatabaseSync } from 'node:sqlite';import worker from './.worker_test.mjs';
const sq=new DatabaseSync(':memory:');sq.exec(fs.readFileSync('schema.sql','utf8'));
const DB={prepare(sql){let a=[];const st=sq.prepare(sql),o={bind(...x){a=x;return o},async all(){return{results:st.all(...a)}},async first(){return st.get(...a)},async run(){return{meta:{changes:Number(st.run(...a).changes)}}}};return o}};
const env={DB,SESSION_SECRET:'test'},ok=(c,m)=>console.log((c?'PASS':'FAIL')+' · '+m);
const call=(m,r,b,ip='1.2.3.4')=>worker.fetch(new Request('https://x/api/'+r,{method:m,headers:{'content-type':'application/json','CF-Connecting-IP':ip},body:b?JSON.stringify(b):undefined}),env);
const d='dY7BaoNAEIZfRf5TAyPMrklL55YH6KVXEVnqaJbGVVYjAfHdy9ZScmiv33wf869YIIbw6UMDgbZjPl38CEJwvULw5oPG7AzC5BZNjmX7nBubFwxC';
const a=await(await call('POST','fit',{d})).json();ok(a.ok&&/^[\w-]{10}$/.test(a.id),'a fit gets a 10-character id without signing in ('+a.id+')');
const b=await(await call('POST','fit',{d})).json();ok(b.id===a.id,'the same fit gets the same id');
const g=await(await call('GET','fit/'+a.id)).json();ok(g.ok&&g.d===d,'the fit reads back by its id');
ok((await call('GET','fit/zzzzzzzzzz')).status===404,'an unknown id says so');
ok((await call('POST','fit',{d:'<script>'})).status===400,'something that is not a packed fit is refused');
ok((await call('POST','fit',{d:'a'.repeat(16001)})).status===400,'too big is refused');
let last;for(let i=0;i<61;i++)last=await call('POST','fit',{d:'x'+i},'9.9.9.9');ok(last.status===429,'61st new fit in an hour from one address is refused');
ok(!JSON.stringify(sq.prepare('SELECT * FROM fits').all()).includes('9.9.9.9'),'the network address itself is not stored');
