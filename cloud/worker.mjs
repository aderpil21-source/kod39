// Replaced by the dependency-free bundler.
const CONTENT = /* CONTENT */ null;
const ASSETS = /* ASSETS */ {};
function normalizeState(s){if(!CONTENT.scenes[s.scene]){if(s.phase==='MEDIA')s.phase=s.applied.includes(s.round)?'REACTION':'READY';s.scene=CONTENT.rounds[s.round].scene;s.mediaAction='pause';s.mediaPosition=0}return s}
const initial=()=>({session:crypto.randomUUID(),phase:'LOBBY',round:0,scene:0,values:[55,55,55],applied:[],history:[],winner:null,quizVisible:false});
const json=(data,status=200,extra={})=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store',...extra}});
async function snapshot(db){return db.batch([db.prepare('SELECT revision, state FROM event_state WHERE id=1'),db.prepare("SELECT choice,COUNT(*) AS n FROM votes WHERE session=(SELECT json_extract(state,'$.session') FROM event_state WHERE id=1) AND round=(SELECT json_extract(state,'$.round') FROM event_state WHERE id=1) GROUP BY choice")]);}
async function publicState(db,voter,origin,env){const [head,totals]=await snapshot(db);const row=head.results[0];let s=normalizeState(JSON.parse(row.state));if(s.phase==='SCAN'&&Date.now()>=s.scanEndsAt){s.phase=s.applied.includes(s.round)?'REACTION':'READY';s.quizVisible=false;const updated=await db.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1 AND revision=?').bind(JSON.stringify(s),row.revision).run();if(updated.meta.changes)row.revision++;else return publicState(db,voter,origin,env)}const counts=[0,0,0];for(const v of totals.results)counts[v.choice]=v.n;const mine=await db.prepare('SELECT choice FROM votes WHERE session=? AND round=? AND voter=?').bind(s.session,s.round,voter).first();const total=counts.reduce((a,b)=>a+b,0);return{...s,revision:row.revision+':'+total,total,counts:['LOCKED','RESULTS','REACTION','FINISHED'].includes(s.phase)?counts:null,myVote:mine?.choice??null,joinURL:origin+'/play',serverTime:Date.now(),mediaAvailable:await availableMedia(env)};}
async function admin(db,b,origin){const [head,totals]=await snapshot(db),old=head.results[0];let s=normalizeState(JSON.parse(old.state));const p=s.phase,counts=[0,0,0];for(const v of totals.results)counts[v.choice]=v.n;const a=b.action;
 const phases={media:['LOBBY','MEDIA','SCAN','READY','RESULTS','REACTION','FINISHED'],resume:['MEDIA'],ready:['LOBBY','MEDIA','SCAN'],open:['READY'],close:['VOTING'],apply:['LOCKED'],reaction:['RESULTS'],next:['RESULTS','REACTION'],quiz:['RESULTS','REACTION','FINISHED'],play:['MEDIA'],pause:['MEDIA']};
 if(a==='__check')return;
 if(a==='reset')s=initial();else {if(!phases[a]?.includes(p))throw Error('Команда недоступна в текущем состоянии');
 if(a==='media'){if(!Number.isInteger(b.scene)||!CONTENT.scenes[b.scene])throw Error('Неизвестная сцена');if(p!=='MEDIA')s.resumePhase=p;s.scene=b.scene;s.phase='MEDIA';s.mediaAction='play';s.mediaPosition=0;s.mediaUpdatedAt=Date.now();}
 if(a==='resume')s.phase=s.resumePhase||'LOBBY';
 if(a==='play'||a==='pause'){const elapsed=s.mediaAction==='play'?Math.max(0,(Date.now()-(s.mediaUpdatedAt||Date.now()))/1000):0;s.mediaPosition=(s.mediaPosition||0)+elapsed;s.mediaUpdatedAt=Date.now();s.mediaAction=a;}
 if(a==='ready'){if(s.applied.includes(s.round))throw Error('Раунд уже завершён');s.phase='READY';s.quizVisible=false;}
 if(a==='open'){s.phase='VOTING';s.winner=null;}
 if(a==='close')s.phase='LOCKED';
 if(a==='apply'){if(s.applied.includes(s.round))throw Error('Результат уже применён');let w=b.winner;const max=Math.max(...counts);if(w===undefined){if(!max||counts.filter(x=>x===max).length!==1)throw Error('Ведущий должен выбрать итог вручную');w=counts.indexOf(max)}if(!Number.isInteger(w)||w<0||w>2)throw Error('Неизвестное решение');const c=CONTENT.rounds[s.round].choices[w];s.values=s.values.map((v,i)=>Math.min(100,Math.max(0,v+c[1][i])));s.winner=w;s.applied.push(s.round);s.history.push({round:s.round,winner:w,counts,manual:b.winner!==undefined});s.phase='RESULTS';}
 if(a==='reaction'){s.phase='REACTION';s.scene=CONTENT.rounds[s.round].scene;s.mediaAction='pause';s.mediaPosition=0;s.mediaUpdatedAt=Date.now();}if(a==='quiz')s.quizVisible=!s.quizVisible;
 if(a==='next'){if(s.round===3){s.phase='FINISHED';s.scene=12;s.mediaAction='pause';s.mediaPosition=0;s.mediaUpdatedAt=Date.now();}else{s.round++;s.phase='READY';s.winner=null;s.quizVisible=false;s.scene=CONTENT.rounds[s.round].scene;}}
 }
 const result=await db.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1 AND revision=?').bind(JSON.stringify(s),old.revision).run();if(!result.meta.changes)throw Error('Другой оператор уже изменил состояние. Обновите пульт.');}
async function auth(request,env){if(!env.ADMIN_PASSWORD)return false;let supplied=request.headers.get('x-admin-password')||'';const encoded=request.headers.get('x-admin-password-encoded');if(encoded!==null){try{supplied=decodeURIComponent(encoded)}catch{return false}}const text=new TextEncoder();const [a,b]=await Promise.all([crypto.subtle.digest('SHA-256',text.encode(supplied)),crypto.subtle.digest('SHA-256',text.encode(env.ADMIN_PASSWORD))]);let diff=0;new Uint8Array(a).forEach((x,i)=>diff|=x^new Uint8Array(b)[i]);return diff===0;}
let mediaCache=null,mediaCacheTime=0;
async function availableMedia(env){if(!env.BUCKET)return CONTENT.scenes.map(()=>false);if(mediaCache&&Date.now()-mediaCacheTime<30000)return mediaCache;mediaCache=await Promise.all(CONTENT.scenes.map(async v=>Boolean(await env.BUCKET.head(v.file.slice(1)))));mediaCacheTime=Date.now();return mediaCache;}
async function media(request,env,url){
 const name=url.pathname.slice(1);if(!CONTENT.scenes.some(s=>s.file===url.pathname))return new Response('Not found',{status:404});
 if(!env.BUCKET)return new Response('Media storage unavailable',{status:503});
 if(request.method==='PUT'){if(!await auth(request,env))return new Response('Unauthorized',{status:401});
 const size=Number(request.headers.get('content-length'));if(!size||size>100*1024*1024)return new Response('MP4 file must be below 100 MB',{status:413});
 if(request.headers.get('content-type')!=='video/mp4')return new Response('MP4 required',{status:415});
 await env.BUCKET.put(name,request.body,{httpMetadata:{contentType:'video/mp4'}});mediaCache=null;return json({ok:true});}
 if(!['GET','HEAD'].includes(request.method))return new Response('Method not allowed',{status:405});
 const object=await env.BUCKET.get(name,{range:request.headers});if(!object)return new Response('Video not uploaded',{status:404});
 const headers=new Headers({'content-type':'video/mp4','accept-ranges':'bytes','cache-control':'public,max-age=120','etag':object.httpEtag});
 let status=200;if(object.range){const offset=object.range.offset||0,length=object.range.length||object.size;headers.set('content-range',`bytes ${offset}-${offset+length-1}/${object.size}`);headers.set('content-length',String(length));status=206;}else headers.set('content-length',String(object.size));
 return new Response(request.method==='HEAD'?null:object.body,{status,headers});
}
export default {async fetch(request,env){const url=new URL(request.url);try{
 if(['POST','PUT'].includes(request.method)&&request.headers.get('origin')&&request.headers.get('origin')!==url.origin)return json({error:'Неверный источник запроса'},403);
 if(url.pathname.startsWith('/media/'))return await media(request,env,url);
 if(!url.pathname.startsWith('/api/')){let key=['/play','/admin','/screen'].includes(url.pathname)?'/event/index.html':url.pathname==='/'?'/index.html':url.pathname;const asset=ASSETS[key];if(!asset)return new Response('Не найдено',{status:404});const raw=asset.base64?Uint8Array.from(atob(asset.data),c=>c.charCodeAt(0)):asset.data;return new Response(raw,{headers:{'content-type':asset.mime,'cache-control':'no-cache','x-content-type-options':'nosniff','referrer-policy':'same-origin'}});}
 if(!env.DB)return json({error:'Хранилище голосования ещё не подключено'},503);
 let voter=request.headers.get('cookie')?.match(/(?:^|;\s*)kod39=([a-f0-9-]{36})(?:;|$)/)?.[1];const headers={};if(!voter){voter=crypto.randomUUID();headers['set-cookie']=`kod39=${voter}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=86400`;}
 await env.DB.prepare('INSERT OR IGNORE INTO event_state(id,revision,state) VALUES(1,0,?)').bind(JSON.stringify(initial())).run();
 if(request.method==='GET'&&url.pathname==='/api/content')return json(CONTENT,200,headers);
 if(request.method==='GET'&&url.pathname==='/api/state')return json(await publicState(env.DB,voter,url.origin,env),200,headers);
 if(request.method!=='POST')return json({error:'Не найдено'},404,headers);
 const text=await request.text();if(text.length>4096)return json({error:'Слишком большой запрос'},413,headers);let b;try{b=JSON.parse(text)}catch{return json({error:'Неверный формат запроса'},400,headers)}
 if(url.pathname==='/api/intro-ended'){const [head]=await snapshot(env.DB),old=head.results[0],s=normalizeState(JSON.parse(old.state));if(s.phase==='MEDIA'&&s.scene===3&&s.mediaAction==='play'&&s.session===b.session&&s.mediaUpdatedAt===b.mediaUpdatedAt&&(s.mediaPosition||0)+(Date.now()-s.mediaUpdatedAt)/1000>=20){s.phase='SCAN';s.scanEndsAt=Math.min(Date.now(),Math.max(s.mediaUpdatedAt,Number(b.endedAt)||Date.now()))+120000;s.mediaAction='pause';await env.DB.prepare('UPDATE event_state SET state=?,revision=revision+1 WHERE id=1 AND revision=?').bind(JSON.stringify(s),old.revision).run()}return json(await publicState(env.DB,voter,url.origin,env),200,headers);}
 if(url.pathname==='/api/admin'){if(!await auth(request,env))return json({error:'Неверный пароль ведущего'},401,headers);await admin(env.DB,b,url.origin);return json(await publicState(env.DB,voter,url.origin,env),200,headers);}
 if(url.pathname==='/api/vote'){if(!Number.isInteger(b.choice)||b.choice<0||b.choice>2||!Number.isInteger(b.round)||typeof b.session!=='string')return json({error:'Неизвестный вариант'},400,headers);const result=await env.DB.prepare("INSERT OR IGNORE INTO votes(session,round,voter,choice) SELECT ?,?,?,? WHERE EXISTS (SELECT 1 FROM event_state WHERE id=1 AND json_extract(state,'$.session')=? AND json_extract(state,'$.round')=? AND json_extract(state,'$.phase')='VOTING')").bind(b.session,b.round,voter,b.choice,b.session,b.round).run();if(!result.meta.changes)return json({error:'Голос уже принят или голосование закрыто'},409,headers);return json(await publicState(env.DB,voter,url.origin,env),200,headers);}
 return json({error:'Не найдено'},404,headers);
 }catch(error){return json({error:error.message},400)}}};
