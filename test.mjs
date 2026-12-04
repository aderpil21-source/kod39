import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';import {once} from 'node:events';import {qrMatrix,qrSVG} from './qr.mjs';
const catalog=JSON.parse(fs.readFileSync('public/catalog.json','utf8'));assert.equal(catalog.length,23);assert.equal(new Set(catalog.map(p=>p.code)).size,23);assert(catalog.every(p=>p.url.startsWith('https://zf-priem.ru/')&&Object.keys(p.prices).length&&p.sourceYear===2026));
const temp=fs.mkdtempSync(path.join(os.tmpdir(),'kod39-check-')),port=18939,origin='http://127.0.0.1:'+port,password=process.env.KOD39_TEST_PASSWORD||'test-operator-authorization-12345';let proc;
async function start(){proc=spawn(process.execPath,['server.mjs'],{env:{...process.env,PORT:String(port),HOST:'127.0.0.1',DATA_DIR:temp,ADMIN_PASSWORD:password,PUBLIC_URL:origin},stdio:['ignore','pipe','pipe']});proc.stderr.on('data',()=>{});await new Promise((resolve,reject)=>{const timeout=setTimeout(()=>reject(Error('Server did not start')),10000);proc.stdout.on('data',c=>{if(c.toString().includes('ready')){clearTimeout(timeout);resolve()}});proc.once('exit',c=>{clearTimeout(timeout);reject(Error('Server exited '+c))})})}
const call=async(route,data,cookie,admin=false)=>{const r=await fetch(origin+route,{method:data?'POST':'GET',headers:{...(data?{'content-type':'application/json',origin}:{}),...(cookie?{cookie}:{}),...(admin?{'x-admin-password-encoded':encodeURIComponent(password)}:{})},...(data?{body:JSON.stringify(data)}:{})});const body=await r.json();return{status:r.status,body,cookie:r.headers.get('set-cookie')?.split(';')[0]}};
const cmd=(action,more={})=>call('/api/admin',{action,...more},undefined,true);
try{
 await start();
 const screenLease=(id,action,site=origin)=>fetch(origin+'/api/screen-audio',{method:'POST',headers:{origin:site,'content-type':'application/json'},body:JSON.stringify({id,action})});
 const screens=Array.from({length:20},(_,i)=>'12345678-1234-1234-1234-'+String(i).padStart(12,'0'));
 const claims=await Promise.all(screens.map(async id=>({id,...await(await screenLease(id,'claim')).json()})));assert.equal(claims.filter(x=>x.granted).length,1);const owner=claims.find(x=>x.granted).id,other=screens.find(id=>id!==owner);
 assert.equal((await(await screenLease(owner,'renew')).json()).granted,true);await screenLease(other,'release');assert.equal((await(await screenLease(other,'claim')).json()).granted,false);assert.equal((await screenLease(owner,'release','https://foreign.invalid')).status,403);await screenLease(owner,'release');assert.equal((await(await screenLease(other,'claim')).json()).granted,true);await screenLease(other,'release');
 console.log('PASS: one sound owner across simultaneous screens; renewal; foreign release denied; safe ownership transfer.');
 for(const route of ['/','/portal.js','/catalog.json','/play','/admin','/screen','/assets/logo-brandbook.svg','/event/join-qr.svg'])assert.equal((await fetch(origin+route)).status,200,route);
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
 for(let i=2;i<4;i++){await cmd('next');await cmd('open');await cmd('close');assert.equal((await cmd('apply')).status,400);await cmd('apply',{winner:i%3})}assert.equal((await cmd('next')).body.scene,8);
 const badEncoding=await fetch(origin+'/api/admin',{method:'POST',headers:{'content-type':'application/json','x-admin-password-encoded':'%ZZ'},body:JSON.stringify({action:'__check'})});assert.equal(badEncoding.status,401);
 const content=await (await fetch(origin+'/api/content')).json();assert.equal(content.scenes.length,13);
 assert.equal(new Set(content.scenes.map(s=>s.file)).size,13);
 await cmd('media',{scene:0});let paused=(await cmd('pause')).body;assert.equal(paused.mediaAction,'pause');assert(paused.mediaPosition>=0);
 const resumed=(await cmd('play')).body;assert.equal(resumed.mediaPosition,paused.mediaPosition);await cmd('resume');
 for(let choice=0;choice<3;choice++){
  await cmd('reset');await cmd('ready');
  for(let round=0;round<4;round++){
   await cmd('open');await cmd('close');await cmd('apply',{winner:choice});
   const reaction=(await cmd('reaction')).body,card=content.rounds[round].reactionCards[choice];
   assert.equal(reaction.scene,content.rounds[round].scene);assert.equal(card.body,content.rounds[round].choices[choice][2]);
   assert(card.image.startsWith('/assets/cat-reaction-'));assert.equal(reaction.mediaAction,'pause');
   assert.equal((await call('/api/admin',{action:'play'},undefined,true)).status,400);
   const next=(await cmd('next')).body;if(round===3){assert.equal(next.phase,'MEDIA');assert.equal(next.scene,8);assert.equal(next.mediaAction,'play')}
  }
 }
 const {DatabaseSync}=await import('node:sqlite');const legacyDB=new DatabaseSync(path.join(temp,'event.sqlite'));
 const legacy=JSON.parse(legacyDB.prepare('SELECT state FROM event_state WHERE id=1').get().state);legacy.phase='MEDIA';legacy.scene=25;
 legacyDB.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1').run(JSON.stringify(legacy));legacyDB.close();
 const migrated=(await call('/api/state')).body;assert.equal(migrated.phase,'REACTION');assert.equal(migrated.scene,content.rounds[3].scene);assert.equal(migrated.history.length,4);
 assert.equal((await cmd('next')).body.scene,8);
 for(const round of content.rounds)for(const card of round.reactionCards)assert(fs.existsSync('public'+card.image));
 assert(fs.existsSync('public'+content.finaleReaction.image));
 console.log('PASS: 13 programme slots; all 12 image reactions; image finale; media play/pause; reaction phases do not start video.');
 assert.equal(qrMatrix('https://example.ru/play').length,41);assert(qrSVG('https://example.ru/play').includes('<svg'));assert.throws(()=>qrMatrix('a'.repeat(135)));
 await cmd('reset');const intro=(await cmd('media',{scene:3})).body;
 assert.equal(intro.phase,'MEDIA');assert.equal((await call('/api/intro-ended',{session:intro.session,mediaUpdatedAt:intro.mediaUpdatedAt})).body.phase,'MEDIA');
 const fixtureDB=new DatabaseSync(path.join(temp,'event.sqlite'));
 let fixture=JSON.parse(fixtureDB.prepare('SELECT state FROM event_state WHERE id=1').get().state);fixture.mediaUpdatedAt=Date.now()-20100;
 fixtureDB.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1').run(JSON.stringify(fixture));
 const scan=(await call('/api/intro-ended',{session:fixture.session,mediaUpdatedAt:fixture.mediaUpdatedAt,endedAt:Date.now()})).body;
 assert.equal(scan.phase,'SCAN');assert(scan.scanEndsAt-Date.now()>119000);assert.equal((await call('/api/intro-ended',{session:fixture.session,mediaUpdatedAt:fixture.mediaUpdatedAt})).body.scanEndsAt,scan.scanEndsAt);
 fixture=JSON.parse(fixtureDB.prepare('SELECT state FROM event_state WHERE id=1').get().state);fixture.scanEndsAt=Date.now()-1;fixtureDB.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1').run(JSON.stringify(fixture));fixtureDB.close();assert.equal((await call('/api/state')).body.phase,'READY');
 console.log('PASS: intro-ended guard; shared 120-second QR timer; duplicate completion does not restart timer; expiry prepares question without opening voting.');
 const participantA=await call('/api/state?participant=1');assert(participantA.cookie);await call('/api/state?participant=1',undefined,participantA.cookie);await call('/api/state');await call('/api/state?participant=1');await new Promise(r=>setTimeout(r,1050));const presence=(await call('/api/state')).body.participants;assert.equal(presence.joined,2);assert.equal(presence.active,2);
 const startEarly=(await cmd('media',{scene:3})).body;const {DatabaseSync:PresenceDB}=await import('node:sqlite');const presenceDB=new PresenceDB(path.join(temp,'event.sqlite'));let presenceFixture=JSON.parse(presenceDB.prepare('SELECT state FROM event_state WHERE id=1').get().state);presenceFixture.phase='SCAN';presenceFixture.scanEndsAt=Date.now()+120000;presenceDB.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1').run(JSON.stringify(presenceFixture));const beforeEarly=(await call('/api/state')).body;assert.equal((await cmd('ready')).body.phase,'READY');assert.equal((await call('/api/state')).body.session,beforeEarly.session);assert.deepEqual((await call('/api/state')).body.history,beforeEarly.history);presenceDB.prepare('UPDATE event_participants SET last_seen=? WHERE session=?').run(Date.now()-60000,beforeEarly.session);presenceDB.close();await new Promise(r=>setTimeout(r,1050));const gone=(await call('/api/state')).body.participants;assert.equal(gone.active,0);assert.equal(gone.joined,2);
 console.log('PASS: participant deduplication; spectators not counted; active/total counts; early timer exit preserves game state.');
 await cmd('reset');for(let scene=4;scene<=7;scene++){const selected=(await cmd('media',{scene})).body;assert.equal(selected.phase,'READY');assert.equal(selected.round,scene-4);assert.equal(selected.scene,scene);assert.equal(selected.mediaAvailable[scene],false);assert.equal(selected.mediaAction,'pause');}await cmd('reset');console.log('PASS: all four interactive scenes select their rounds without video.');
 const questionId=crypto.randomUUID(),questionPayload={clientId:questionId,text:'Где проходит практика по экономике?',direction:'38.03.01'};
 const question=await call('/api/question',questionPayload);assert.equal(question.status,200);assert.equal((await call('/api/question',questionPayload,question.cookie)).body.id,question.body.id);
 assert.equal((await call('/api/questions')).status,401);assert.equal((await call('/api/question-status',{id:question.body.id,status:'done'})).status,401);
 const inbox=await call('/api/questions',undefined,undefined,true);assert.equal(inbox.body.total,1);assert.equal(inbox.body.questions[0].text,questionPayload.text);assert(!('voter' in inbox.body.questions[0]));assert(!('client_id' in inbox.body.questions[0]));
 assert.equal((await call('/api/question',{...questionPayload,clientId:crypto.randomUUID()},question.cookie)).status,400);
 assert.equal((await call('/api/question',{clientId:crypto.randomUUID(),text:'abc',direction:''})).status,400);
 assert.equal((await call('/api/question-status',{id:question.body.id,status:'done'},undefined,true)).status,200);assert.equal((await call('/api/questions',undefined,undefined,true)).body.unread,0);
 const questionExit=once(proc,'exit');proc.kill();await questionExit;await start();assert.equal((await call('/api/questions',undefined,undefined,true)).body.questions[0].status,'done');
 console.log('PASS: anonymous questions; private operator inbox; duplicate retry safety; input and rate limits; moderation; persistence across restart.');
 console.log('PASS: 23 catalogue entries; public routes; 250 concurrent HTTP ballots; duplicate prevention; authentication; cross-origin blocking; one-time result application; MP4 upload and byte ranges; 4 rounds; persistence across process restart.');
}finally{if(proc?.exitCode===null){const exit=once(proc,'exit');proc.kill();await exit}fs.rmSync(temp,{recursive:true,force:true})}
