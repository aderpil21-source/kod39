import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {once} from 'node:events';import {qrMatrix,qrSVG} from './qr.mjs';
const catalog=JSON.parse(fs.readFileSync('public/catalog.json','utf8'));assert.equal(catalog.length,23);assert.equal(new Set(catalog.map(p=>p.code)).size,23);assert(catalog.every(p=>p.url.startsWith('https://zf-priem.ru/')&&Object.keys(p.prices).length&&p.sourceYear===2026));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'kod39-check-')),port=18939,origin='http://127.0.0.1:'+port,password=process.env.KOD39_TEST_PASSWORD||'test-operator-authorization-12345';let proc;
async function start(){proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',DATA_DIR:temp,ADMIN_PASSWORD:password,PUBLIC_URL:origin},stdio:['ignore','pipe','pipe']});proc.stderr.on('data',()=>{});await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Server did not start')),10000);proc.stdout.on('data',c=>{if(c.toString().includes('ready')){clearTimeout(timeout);resolve()}});proc.once('exit',c=>{clearTimeout(timeout);reject(Error('Server exited '+c))})})}
const call=async(route,data,cookie,admin=false)=>{const r=await fetch(origin+route,{method:data?'POST':'GET',headers:{...(data?{'content-type':'application/json',origin}:{}),...(cookie?{cookie}:{}),...(admin?{'x-admin-password-encoded':encodeURIComponent(password)}:{})},...(data?{body:JSON.stringify(data)}:{})});const body=await r.json();return{status:r.status,body,cookie:r.headers.get('set-cookie')?.split(';')[0]}};
const cmd=(action,more={})=>call('/api/admin',{action,...more},undefined,true);
try{
 await start();for(const route of ['/','/portal.js','/catalog.json','/play','/admin','/screen','/assets/logo-brandbook.svg','/event/join-qr.svg'])assert.equal((await fetch(origin+route)).status,200,route);
 for(const site of ['https://kod-39.ru','https://www.kod-39.ru','https://aderpil21-source.github.io']){const health=await fetch(origin+'/health',{headers:{origin:site}});assert.equal(health.status,200);assert.equal(health.headers.get('access-control-allow-origin'),site);assert.equal((await health.json()).ok,true)}const foreignHealth=await fetch(origin+'/health',{headers:{origin:'https://other.invalid'}});assert.equal(foreignHealth.headers.get('access-control-allow-origin'),null);
 const alias=await fetch('http://localhost:'+port+'/api/admin',{method:'POST',headers:{origin:'http://localhost:'+port,'content-type':'application/json','x-admin-password-encoded':encodeURIComponent(password)},body:JSON.stringify({action:'__check'})});assert.equal(alias.status,200);
 assert.equal((await call('/api/admin',{action:'ready'})).status,401);await cmd('ready');let state=(await cmd('open')).body;
 const votes=await Promise.all(Array.from({length:250},(_,i)=>call('/api/vote',{session:state.session,round:0,choice:i%3})));assert(votes.every(v=>v.status===200));assert.equal((await call('/api/state')).body.total,250);assert.equal((await call('/api/state')).body.counts,null);
 assert.equal((await call('/api/vote',{session:state.session,round:0,choice:2},votes[0].cookie)).status,409);
 const cross=await fetch(origin+'/api/admin',{method:'POST',headers:{origin:'https://other.invalid','content-type':'application/json','x-admin-password-encoded':encodeURIComponent(password)},body:JSON.stringify({action:'close'})});assert.equal(cross.status,403);
 await cmd('close');const applied=await Promise.all([cmd('apply'),cmd('apply')]);assert.equal(applied.filter(x=>x.status===200).length,1);assert.equal((await call('/api/state')).body.history.length,1);
 const media=Buffer.from('test-media-byte-range');const unauthorized=await fetch(origin+'/media/01-opening.mp4',{method:'PUT',headers:{'content-type':'video/mp4'},body:media});assert.equal(unauthorized.status,401);
 const uploaded=await fetch(origin+'/media/01-opening.mp4',{method:'PUT',headers:{'content-type':'video/mp4','x-admin-password-encoded':encodeURIComponent(password),origin},body:media});assert.equal(uploaded.status,200);assert.equal((await call('/api/state')).body.mediaAvailable[0],true);
 const partial=await fetch(origin+'/media/01-opening.mp4',{headers:{range:'bytes=0-3'}});assert.equal(partial.status,206);assert.equal(await partial.text(),'test');assert.equal(partial.headers.get('content-range'),'bytes 0-3/'+media.length);
 await cmd('next');await cmd('open');await cmd('close');await cmd('apply',{winner:1});
 const exit=once(proc,'exit');proc.kill();await exit;await start();state=(await call('/api/state')).body;assert.equal(state.history.length,2);assert.equal(state.round,1);assert.equal(state.mediaAvailable[0],true);
 for(let i=2;i<4;i++){await cmd('next');await cmd('open');await cmd('close');assert.equal((await cmd('apply')).status,400);await cmd('apply',{winner:i%3})}assert.equal((await cmd('next')).body.phase,'FINISHED');
 const badEncoding=await fetch(origin+'/api/admin',{method:'POST',headers:{'content-type':'application/json','x-admin-password-encoded':'%ZZ'},body:JSON.stringify({action:'__check'})});assert.equal(badEncoding.status,401);
 const content=await (await fetch(origin+'/api/content')).json();assert.equal(content.scenes.length,26);
 assert.equal(new Set(content.scenes.map(s=>s.file)).size,26);
 for(let choice=0;choice<3;choice++){
  await cmd('reset');await cmd('ready');
  for(let round=0;round<4;round++){
   await cmd('open');await cmd('close');await cmd('apply',{winner:choice});
   let reaction=(await cmd('reaction')).body;assert.equal(reaction.scene,content.rounds[round].reactionScenes[choice]);
   assert.equal(content.scenes[reaction.scene].dialogue,content.rounds[round].choices[choice][2]);
   assert.equal(reaction.mediaAction,'play');assert.equal(reaction.mediaPosition,0);
   const paused=(await cmd('pause')).body;assert.equal(paused.mediaAction,'pause');assert(paused.mediaPosition>=0);
   const resumed=(await cmd('play')).body;assert.equal(resumed.mediaAction,'play');assert.equal(resumed.mediaPosition,paused.mediaPosition);
   reaction=(await cmd('next')).body;
   if(round===3){assert.equal(reaction.phase,'FINISHED');assert.equal(reaction.scene,content.finaleScene)}
  }
 }
 console.log('PASS: 26 unique media slots; all 12 winning video reactions; finale selection; play/pause position preservation.');
 assert.equal(qrMatrix('https://example.ru/play').length,41);assert(qrSVG('https://example.ru/play').includes('<svg'));assert.throws(()=>qrMatrix('a'.repeat(135)));
 console.log('PASS: 23 catalogue entries; public routes; 250 concurrent HTTP ballots; duplicate prevention; authentication; cross-origin blocking; one-time result application; MP4 upload and byte ranges; 4 rounds; persistence across process restart.');
}finally{if(proc?.exitCode===null){const exit=once(proc,'exit');proc.kill();await exit}fs.rmSync(temp,{recursive:true,force:true})}
