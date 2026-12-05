import {screenAudio} from './screen-audio.mjs';
import {privateCertificate} from './private-certificate.mjs';import {passportRuntime} from './passport-runtime.mjs';import {passportService} from './passport-service.mjs';import {gzipSync} from 'node:zlib';import {createRequire} from 'node:module';
import http from 'node:http';import fs from 'node:fs';import path from 'node:path';import {fileURLToPath} from 'node:url';import {DatabaseSync} from 'node:sqlite';import {Readable,Transform} from 'node:stream';import {pipeline} from 'node:stream/promises';import {randomUUID,createHmac,timingSafeEqual} from 'node:crypto';import engine from './build/engine.mjs';import {qrSVG} from './qr.mjs';
const root=path.dirname(fileURLToPath(import.meta.url)),publicRoot=path.resolve(root,'public');
const password=process.env.ADMIN_PASSWORD||'';if(password.length<16)throw Error('Set ADMIN_PASSWORD with at least 16 characters.');
const storage=path.resolve(process.env.DATA_DIR||path.join(root,'data'));fs.mkdirSync(path.join(storage,'media'),{recursive:true});
const db=new DatabaseSync(path.join(storage,'event.sqlite'));const journal=(process.env.SQLITE_JOURNAL_MODE||'WAL').toUpperCase();if(!['WAL','DELETE'].includes(journal))throw Error('Unsupported SQLite journal mode');db.exec('PRAGMA journal_mode='+journal+'; PRAGMA busy_timeout=5000;');
if(!db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='event_state'").get())db.exec(fs.readFileSync(path.join(root,'cloud/schema.sql'),'utf8'));
let voteQueue=[],voteFlushTimer;
function flushVotes(){voteFlushTimer=undefined;const entries=voteQueue;voteQueue=[];try{db.exec('BEGIN IMMEDIATE');const results=entries.map(e=>({meta:{changes:Number(db.prepare(e.sql).run(...e.args).changes)}}));db.exec('COMMIT');entries.forEach((e,i)=>e.resolve(results[i]))}catch(error){try{db.exec('ROLLBACK')}catch{}entries.forEach(e=>e.reject(error))}}
function runStatement(sql,args){if(sql.startsWith('INSERT OR IGNORE INTO votes'))return new Promise((resolve,reject)=>{voteQueue.push({sql,args,resolve,reject});if(!voteFlushTimer)voteFlushTimer=setTimeout(flushVotes,10)});return{meta:{changes:Number(db.prepare(sql).run(...args).changes)}}}
const wrap=sql=>{let args=[];return{sql,get args(){return args},bind(...values){args=values;return this},async first(){return db.prepare(sql).get(...args)||null},async all(){return {results:db.prepare(sql).all(...args)}},async run(){return runStatement(sql,args)}}};
const DB={prepare:wrap,async batch(statements){db.exec('BEGIN');try{const rows=statements.map(s=>({results:db.prepare(s.sql).all(...s.args)}));db.exec('COMMIT');return rows}catch(e){db.exec('ROLLBACK');throw e}}};
function filePath(key){if(!/^media\/[a-z0-9-]+\.mp4$/.test(key))throw Error('Invalid media path');return path.join(storage,key)}
const BUCKET={async head(key){try{const s=fs.statSync(filePath(key));return{size:s.size,httpEtag:'"'+s.size+'-'+s.mtimeMs+'"'}}catch{return null}},async put(key,body){const target=filePath(key),temp=target+'.'+randomUUID()+'.tmp';let bytes=0;const limit=new Transform({transform(chunk,_,cb){bytes+=chunk.length;cb(bytes>100*1024*1024?Error('File exceeds 100 MB'):null,chunk)}});try{await pipeline(Readable.fromWeb(body),limit,fs.createWriteStream(temp,{flags:'wx'}));fs.renameSync(temp,target)}catch(e){try{fs.unlinkSync(temp)}catch{}throw e}},async get(key,{range:headers}={}){const target=filePath(key);let s;try{s=fs.statSync(target)}catch{return null}const raw=headers?.get('range');let range;const match=raw?.match(/^bytes=(\d*)-(\d*)$/);if(match){let start=match[1]?Number(match[1]):Math.max(0,s.size-Number(match[2])),end=match[1]?(match[2]?Number(match[2]):s.size-1):s.size-1;if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=s.size||start>end)throw Error('Invalid byte range');end=Math.min(end,s.size-1);range={offset:start,length:end-start+1}}const stream=fs.createReadStream(target,range?{start:range.offset,end:range.offset+range.length-1}:{});return{size:s.size,range,httpEtag:'"'+s.size+'-'+s.mtimeMs+'"',body:Readable.toWeb(stream)}}};
const env={DB,BUCKET,ADMIN_PASSWORD:password},mime={'.mp4':'video/mp4','.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.webp':'image/webp','.ttf':'font/ttf'};
const staticCache=new Map(),catalogBody=Buffer.from(JSON.stringify(createRequire(import.meta.url)('./event-content.cjs'))),catalogGzip=gzipSync(catalogBody);
const publicURL=process.env.PUBLIC_URL?new URL(process.env.PUBLIC_URL).origin:null;
const passportSettings=passportRuntime(storage,process.env);const handlePassport=passportService(db,passportSettings);const handlePrivateCertificate=privateCertificate(db,passportSettings);

// KOD39: opt-in bridge to the existing Yandex passport. Does not modify game data.
function passportBridge(db,req,res,route,env){
 const key=env.PASSPORT_BRIDGE_KEY||'';
 const target='https://d5dhp61nsm0rc7dmlvc6.wnq2w1o5.apigw.yandexcloud.net';
 const enabled=/^[a-f0-9]{64}$/i.test(key)&&env.PASSPORT_BROWSER_ORIGIN===target;
 if(enabled&&['/passport.html','/passport-account.html'].includes(route)&&['GET','HEAD'].includes(req.method)){res.writeHead(302,{'Location':target+'/','Cache-Control':'no-store','Referrer-Policy':'no-referrer'});res.end();return true;}
 if(route==='/passport-account-capture.js'&&req.method==='GET'&&enabled){
  const js="'use strict';(()=>{if(!['/play','/play.html'].includes(location.pathname))return;let shown='',checking='';async function update(){const state=window.Kod39NotesBridge?.context().state;if(!state||state.phase!=='FINISHED'){document.querySelector('#kod39-certificate-cta')?.remove();shown='';return}if(shown===state.session||checking===state.session)return;checking=state.session;const session=state.session;try{const r=await fetch('/passport-eligibility',{cache:'no-store',credentials:'same-origin'});if(!r.ok)return;const j=await r.json();if(window.Kod39NotesBridge?.context().state?.session!==session)return;shown=session;if(!j.eligible)return;const section=document.createElement('section');section.id='kod39-certificate-cta';section.className='card';const h=document.createElement('h2');h.textContent='ПОЛУЧИ СВОЙ ПЕРВЫЙ ДОКУМЕНТ ОТ ПРЕЗИДЕНТСКОЙ АКАДЕМИИ';const p=document.createElement('p');p.textContent='Подтверди участие в цифровом паспорте и получи именной сертификат.';const a=document.createElement('a');a.textContent='Получить сертификат';a.href='/passport-link';a.className='passport-entry';section.append(h,p,a);document.querySelector('main')?.append(section)}catch{}finally{checking=''}}window.addEventListener('kod39-render',update);update()})();";
  res.writeHead(200,{'Content-Type':'text/javascript; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(js);return true;
 }
 if(!['/passport-link','/passport-status','/passport-eligibility'].includes(route))return false;
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
 const fail=(status,message)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8'});res.end(message);return true};
 if(!enabled)return fail(503,'Связь с цифровым паспортом пока не подключена.');
 if(req.method!=='GET')return fail(405,'Метод недоступен.');
 if(route==='/passport-status'){
  const supplied=req.headers['x-kod39-bridge-key'];
  if(typeof supplied!=='string'||!(/^[a-f0-9]{64}$/i.test(supplied))||!timingSafeEqual(Buffer.from(key,'hex'),Buffer.from(supplied,'hex')))return fail(403,'Forbidden');
 }else if(route==='/passport-link'&&req.headers['sec-fetch-site']!=='same-origin')return fail(403,'Откройте ссылку из страницы игры.');
 const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();
 if(!row)return fail(409,'Игра не найдена.');
 const state=JSON.parse(row.state),finished=state.phase==='FINISHED'&&Array.isArray(state.history)&&state.history.some(x=>Number.isInteger(x.round)&&x.round>=0&&x.round<=3);
 if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(state.session||''))return fail(409,'Сессия не найдена.');
 if(route==='/passport-status'){
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({eventId:state.session,finished,finishedAt:finished?Number(state.mediaUpdatedAt)||0:0}));return true;
 }
 const voter=req.headers.cookie?.match(/(?:^|;\s*)kod39=([a-f0-9-]{36})(?:;|$)/)?.[1];
 if(route==='/passport-eligibility'){const eligible=!!voter&&finished&&!!db.prepare('SELECT 1 FROM votes WHERE session=? AND voter=? LIMIT 1').get(state.session,voter);res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({eligible}));return true;}
 if(!voter)return fail(409,'Сначала проголосуйте в игре на этом устройстве.');
 const votes=db.prepare('SELECT round,choice FROM votes WHERE session=? AND voter=? ORDER BY round').all(state.session,voter);
 if(!votes.length||votes.length>4||votes.some(v=>!Number.isInteger(v.round)||v.round<0||v.round>3||!Number.isInteger(v.choice)||v.choice<0||v.choice>2))return fail(409,'Сначала проголосуйте в игре на этом устройстве.');
 const pseudonym=createHmac('sha256',Buffer.from(key,'hex')).update('kod39-voter-v1\0'+state.session+'\0'+voter).digest('hex');
 const payload=Buffer.from(JSON.stringify({v:1,eventId:state.session,voter:pseudonym,votes,finished,exp:Date.now()+15*60000})).toString('base64url');
 const sig=createHmac('sha256',Buffer.from(key,'hex')).update('kod39-game-v1\0'+payload).digest('hex');
 const url=new URL(target);url.hash='game='+payload+'.'+sig;
 res.writeHead(303,{Location:url.href});res.end();return true;
}

// Existing Amvera process handles release and opt-in mail automatically, without an operator login.
let passportBusy=false,passportNext=0;
async function passportAuto(){
 const key=process.env.PASSPORT_BRIDGE_KEY||'',origin=process.env.PASSPORT_BROWSER_ORIGIN||'';
 if(passportBusy||Date.now()<passportNext||!(/^[a-f0-9]{64}$/i.test(key))||origin!=='https://d5dhp61nsm0rc7dmlvc6.wnq2w1o5.apigw.yandexcloud.net')return;
 const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();
 if(!row)return;
 const s=JSON.parse(row.state);
 const finished=s.phase==='FINISHED'&&Array.isArray(s.history)&&s.history.some(x=>Number.isInteger(x.round)&&x.round>=0&&x.round<=3)&&Number(s.mediaUpdatedAt)>0;
 passportBusy=true;passportNext=Date.now()+60000;
 try{
  const r=await fetch(origin+'/api',{method:'POST',redirect:'error',signal:AbortSignal.timeout(25000),headers:{'Content-Type':'application/json','X-Kod39-Bridge-Key':key},body:JSON.stringify({action:finished?'bridge-finish':'bridge-drain',eventId:s.session})});
  if(r.ok){const v=await r.json();if(!v.processed)passportNext=Date.now()+180000;if(finished&&!v.releaseOpen)console.warn('Passport issuance waiting:',v.reason||'unavailable')}else console.warn('Passport bridge response:',r.status)
 }catch{}finally{passportBusy=false}
}
const passportTimer=setInterval(()=>passportAuto().catch(()=>{}),5000);passportTimer.unref();
const handleScreenAudio=screenAudio(db);
const server=http.createServer(async(req,res)=>{try{
 const origin=(publicURL?new URL(publicURL).protocol:'http:')+'//'+req.headers.host,url=new URL(req.url,origin),route=url.pathname;
 res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','same-origin');
 if(await handleScreenAudio(req,res,route))return;
 if(await handlePrivateCertificate(req,res,route))return;
 if(['/passport.html','/passport-account.html','/passport-link'].includes(route)&&['GET','HEAD'].includes(req.method)){res.writeHead(302,{Location:'/passport-local.html','Cache-Control':'no-store'});res.end();return;}
 if(route!=='/passport-account-capture.js'&&passportBridge(db,req,res,route,process.env))return;
 if(await handlePassport(req,res,route))return;
 if(route==='/api/content'&&req.method==='GET'){res.setHeader('content-type','application/json; charset=utf-8');res.setHeader('cache-control','public,max-age=300');const gzip=/\bgzip\b/.test(req.headers['accept-encoding']||'');if(gzip)res.setHeader('content-encoding','gzip');res.setHeader('vary','Accept-Encoding');return res.end(gzip?catalogGzip:catalogBody)}
 if(route==='/health'){const allowedOrigins=['https://kod-39.ru','https://www.kod-39.ru','https://aderpil21-source.github.io'];if(allowedOrigins.includes(req.headers.origin))res.setHeader('access-control-allow-origin',req.headers.origin);res.setHeader('vary','Origin');res.setHeader('cache-control','no-store');res.setHeader('content-type','application/json');return res.end(JSON.stringify({ok:true,storage:'sqlite',version:'36',privateCertificates:true,certificateAssetsReady:['certificate-artwork.json','Montserrat-Regular.ttf','Montserrat-Bold.ttf'].every(n=>fs.existsSync(path.join(passportSettings.PASSPORT_CERTIFICATE_ASSET_DIR,n))),passportBridge:/^[a-f0-9]{64}$/i.test(process.env.PASSPORT_BRIDGE_KEY||'')&&process.env.PASSPORT_BROWSER_ORIGIN==='https://d5dhp61nsm0rc7dmlvc6.wnq2w1o5.apigw.yandexcloud.net'}))}
 if(route==='/event/join-qr.svg'){if(!publicURL){res.writeHead(503);return res.end('QR is available after PUBLIC_URL is set.')}res.setHeader('content-type','image/svg+xml');res.setHeader('cache-control','no-store');return res.end(qrSVG(origin+'/play'))}
 if(route.startsWith('/api/')||route.startsWith('/media/')){
  if(route.startsWith('/api/')&&Number(req.headers['content-length']||0)>4096){res.writeHead(413);return res.end('Request too large')}
  const headers=new Headers();for(const [k,v]of Object.entries(req.headers))if(v!==undefined)headers.set(k,Array.isArray(v)?v.join(', '):v);
  let body=req;if(route.startsWith('/api/')&&!['GET','HEAD'].includes(req.method)){let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>4096){res.writeHead(413);res.end('Request too large');return}chunks.push(chunk)}body=Buffer.concat(chunks)}
  const request=new Request(origin+req.url,{method:req.method,headers,...(!['GET','HEAD'].includes(req.method)?{body,duplex:'half'}:{})}),response=await engine.fetch(request,env);if(route==='/api/admin'&&response.ok){passportNext=0;void passportAuto().catch(()=>{})}res.writeHead(response.status,Object.fromEntries(response.headers));if(response.body&&req.method!=='HEAD')await pipeline(Readable.fromWeb(response.body),res);else res.end();return;
 }
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405);return res.end()}
 const aliases={'/':'/index.html','/play':'/play.html','/admin':'/admin.html','/screen':'/screen.html'};let file=path.resolve(publicRoot,'.'+decodeURIComponent(aliases[route]||route));if(!file.startsWith(publicRoot+path.sep)){res.writeHead(403);return res.end()}
 if(!fs.existsSync(file)||!fs.statSync(file).isFile()){res.setHeader('content-type','text/plain; charset=utf-8');res.writeHead(404);return res.end('Страница не найдена')}
 res.setHeader('content-type',mime[path.extname(file)]||'application/octet-stream');res.setHeader('cache-control',route.startsWith('/assets/')?'public,max-age=86400':'no-cache');if(/\.(?:html|css|js|json|svg)$/.test(file)){let compressed=staticCache.get(file);if(!compressed){let raw=fs.readFileSync(file);if(file===path.join(publicRoot,'event','app.js')){const js=raw.toString('utf8');const before="'<p>Последний пункт программы.</p>'";const after="button('Завершить программу','next',false,'primary')";raw=Buffer.from(js.replace(before,after),'utf8')}compressed={raw,gzip:gzipSync(raw)};staticCache.set(file,compressed)}const gzip=/\bgzip\b/.test(req.headers['accept-encoding']||'');res.setHeader('vary','Accept-Encoding');if(gzip)res.setHeader('content-encoding','gzip');res.setHeader('content-length',String((gzip?compressed.gzip:compressed.raw).length));return res.end(req.method==='HEAD'?undefined:gzip?compressed.gzip:compressed.raw)}if(req.method==='HEAD')return res.end();await pipeline(fs.createReadStream(file),res);
 }catch(error){if(!res.headersSent)res.writeHead(500,{'content-type':'application/json; charset=utf-8'});res.end(JSON.stringify({error:'Не удалось обработать запрос'}));console.error('Request failed:',error.message)}});
server.requestTimeout=180000;server.headersTimeout=20000;server.listen(Number(process.env.PORT||8787),process.env.HOST||'0.0.0.0',()=>console.log('KOD39 ready; port '+(process.env.PORT||8787)));
for(const signal of ['SIGINT','SIGTERM'])process.on(signal,()=>server.close(()=>{db.close();process.exit(0)}));
