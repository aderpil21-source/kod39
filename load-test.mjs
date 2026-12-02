// Isolated HTTP rehearsal for 500 independent browsers; never touches a live event.
import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {once} from 'node:events';import {performance} from 'node:perf_hooks';
const data=fs.mkdtempSync(path.join(os.tmpdir(),'kod39-load-')),port=18940,origin='http://127.0.0.1:'+port,password='local-500-browser-test-password';
const child=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',DATA_DIR:data,ADMIN_PASSWORD:password,PUBLIC_URL:origin},stdio:['ignore','pipe','pipe']});child.stderr.on('data',()=>{});
const statistics=[];
async function batch(name,tasks){const t=performance.now(),latencies=[];const results=await Promise.all(tasks.map(async task=>{const started=performance.now();try{return await task()}finally{latencies.push(performance.now()-started)}}));latencies.sort((a,b)=>a-b);statistics.push({name,requests:tasks.length,elapsed_ms:Math.round(performance.now()-t),p95_ms:Math.round(latencies[Math.floor(latencies.length*.95)]),max_ms:Math.round(latencies.at(-1))});return results}
async function request(route,cookie,body,admin=false){const response=await fetch(origin+route,{method:body?'POST':'GET',signal:AbortSignal.timeout(20000),headers:{...(cookie?{cookie}:{}),...(body?{origin,'content-type':'application/json'}:{}),...(admin?{'x-admin-password':password}:{})},...(body?{body:JSON.stringify(body)}:{})});const value=await response.json();assert.equal(response.status,200,JSON.stringify(value));return{value,cookie:response.headers.get('set-cookie')?.split(';')[0]}}
const command=(action,extra={})=>request('/api/admin',undefined,{action,...extra},true);
try{
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Load-test server did not start')),10000);child.stdout.on('data',c=>{if(c.toString().includes('ready')){clearTimeout(timer);resolve()}});child.once('exit',c=>{clearTimeout(timer);reject(Error('Server exited '+c))})});
 const people=await batch('500 simultaneous joins',Array.from({length:500},()=>()=>request('/api/state')));assert.equal(new Set(people.map(p=>p.cookie)).size,500);
 for(let round=0;round<4;round++){
  if(round===0)await command('ready');else await command('next');const state=(await command('open')).value;
  const tasks=people.flatMap((p,i)=>[()=>request('/api/vote',p.cookie,{session:state.session,round,choice:i<200?0:i<350?1:2}),()=>request('/api/state',p.cookie)]);
  await batch('Round '+(round+1)+': 500 votes plus 500 polls',tasks);
  const s=(await request('/api/state')).value;assert.equal(s.total,500);assert.equal(s.counts,null);await command('close');const applied=(await command('apply')).value;assert.deepEqual(applied.counts,[200,150,150]);
 }
 assert.equal((await command('next')).value.phase,'FINISHED');
 const content=await fetch(origin+'/api/content',{headers:{'accept-encoding':'gzip'}});assert.equal(content.headers.get('content-encoding'),'gzip');assert.equal((await content.json()).programCatalog.length,23);
 const mobile=await fetch(origin+'/assets/cat-student-mobile.webp');assert.equal(mobile.status,200);assert.equal(mobile.headers.get('content-type'),'image/webp');assert((await mobile.arrayBuffer()).byteLength<60000);
 const finish=(await request('/api/state')).value;assert.equal(finish.history.length,4);assert(finish.history.every(h=>h.counts.reduce((a,b)=>a+b,0)===500));
 console.log(JSON.stringify({passed:true,participants:500,accepted_votes:2000,statistics,scope:'Local Node process. Amvera CPU quota, public network and auditorium Wi-Fi are not covered.'},null,2));
}finally{if(child.exitCode===null){const exited=once(child,'exit');child.kill();await exited}fs.rmSync(data,{recursive:true,force:true})}
