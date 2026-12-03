import fs from 'node:fs/promises';import path from 'node:path';import {renderCertificate} from './certificate-renderer.mjs';
// Server-only prototype. Disabled unless explicitly configured.
import {randomBytes,randomInt,createHash,createHmac,timingSafeEqual} from 'node:crypto';
const token=()=>randomBytes(32).toString('base64url');
const hash=t=>createHash('sha256').update(t).digest('hex');
const eq=(a,b)=>timingSafeEqual(Buffer.from(hash(a),'hex'),Buffer.from(hash(b),'hex'));
const TTL=30*86400000;
export function passportService(db,env){
 const enabled=env.PASSPORT_ACCOUNTS_ENABLED==='true'&&env.PASSPORT_OPERATOR_KEY?.length>=32;
 const origin=env.PASSPORT_ORIGIN;
 let validOrigin=false;try{const u=new URL(origin);validOrigin=u.protocol==='https:'&&u.origin===origin}catch{}
 const pepper=env.PASSPORT_EMAIL_PEPPER,mailKey=env.PASSPORT_MAIL_API_KEY;let mailURL,policyURL;try{mailURL=new URL(env.PASSPORT_MAIL_API_URL);policyURL=new URL(env.PASSPORT_POLICY_URL)}catch{}
 const ready=enabled&&validOrigin&&pepper?.length>=32&&mailKey?.length>=32&&mailURL?.protocol==='https:'&&policyURL?.protocol==='https:'&&!!env.PASSPORT_NOTICE_VERSION&&!mailURL.username&&!mailURL.password;
 const keyed=(type,value)=>createHmac('sha256',pepper).update(type+'\0'+value).digest('hex');
 if(ready)db.exec("CREATE TABLE IF NOT EXISTS passport_accounts(id TEXT PRIMARY KEY,recovery_hash TEXT UNIQUE NOT NULL,created INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS passport_sessions(hash TEXT PRIMARY KEY,account TEXT NOT NULL,expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS passport_sessions_account ON passport_sessions(account); CREATE TABLE IF NOT EXISTS passport_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,recipient TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS passport_message_recipient ON passport_messages(recipient,id);");
 if(ready)db.exec('CREATE TABLE IF NOT EXISTS passport_email_accounts(email_key TEXT PRIMARY KEY,account TEXT UNIQUE NOT NULL,notice_version TEXT NOT NULL,accepted_at INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS passport_otp(email_key TEXT PRIMARY KEY,code_hash TEXT NOT NULL,challenge TEXT NOT NULL,expires INTEGER NOT NULL,attempts INTEGER NOT NULL,sent_at INTEGER NOT NULL);');
 if(ready)db.exec("CREATE TABLE IF NOT EXISTS passport_profiles(account TEXT PRIMARY KEY,profile TEXT NOT NULL,updated INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS passport_game_links(session TEXT NOT NULL,voter TEXT NOT NULL,account TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(session,voter),UNIQUE(session,account)); CREATE TABLE IF NOT EXISTS passport_certificate_release(session TEXT PRIMARY KEY,opened INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS passport_certificate_requests(number TEXT PRIMARY KEY,session TEXT NOT NULL,account TEXT NOT NULL,full_name TEXT NOT NULL,created INTEGER NOT NULL,UNIQUE(session,account));");
 const certDir=env.PASSPORT_CERTIFICATE_ASSET_DIR&&path.resolve(env.PASSPORT_CERTIFICATE_ASSET_DIR),publicDir=path.resolve('public');const privateCertDir=!!certDir&&certDir!==publicDir&&!certDir.startsWith(publicDir+path.sep);const certFiles=['approved-reference.png','Montserrat-Regular.ttf','Montserrat-Bold.ttf','signature-boxes.json','plyukhin-original.jpg','gorbunov-original.jpg'];
 async function certificateReady(){if(!privateCertDir)return false;try{await Promise.all(certFiles.map(n=>fs.access(path.join(certDir,n))));return true}catch{return false}}
 if(ready)db.exec('CREATE TABLE IF NOT EXISTS passport_audit (id INTEGER PRIMARY KEY AUTOINCREMENT,action TEXT NOT NULL,subject TEXT NOT NULL,detail TEXT NOT NULL,created INTEGER NOT NULL);');
 const pdfLocks=new Map();
 async function certificatePDF(row){const key=row.number;if(pdfLocks.has(key))return pdfLocks.get(key);const task=(async()=>{if(!await certificateReady())throw Error('PDF assets unavailable');const dir=path.join(certDir,'issued');await fs.mkdir(dir,{recursive:true});const file=path.join(dir,row.number+'.pdf');try{return await fs.readFile(file)}catch{}const bytes=await renderCertificate({fullName:row.full_name,number:row.number,assetDir:certDir});await fs.writeFile(file,bytes,{flag:'wx'}).catch(async e=>{if(e.code!=='EEXIST')throw e});return fs.readFile(file)})();pdfLocks.set(key,task);try{return await task}finally{pdfLocks.delete(key)}}
 const limits=new Map();
 function clean(s,max){return typeof s==='string'?s.normalize('NFC').trim().slice(0,max):''}
 function event(){const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();return row?JSON.parse(row.state):null}
 function eligibility(id){return db.prepare("SELECT l.session,r.opened FROM passport_game_links l JOIN passport_certificate_release r ON l.session=r.session WHERE l.account=? AND EXISTS(SELECT 1 FROM votes v WHERE v.session=l.session AND v.voter=l.voter) ORDER BY r.opened DESC LIMIT 1").get(id)}
 function operator(req){const key=req.headers['x-passport-operator-key'];return typeof key==='string'&&eq(key,env.PASSPORT_OPERATOR_KEY)}

 function rate(key,max,window=60000){const now=Date.now();for(const [k,v] of limits)if(v.until<=now)limits.delete(k);let r=limits.get(key);if(!r){r={n:0,until:now+window};limits.set(key,r)}return ++r.n<=max}
 function send(res,status,obj){res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','referrer-policy':'no-referrer'});res.end(JSON.stringify(obj))}
 async function body(req){let size=0;const chunks=[];for await(const c of req){size+=c.length;if(size>4096)throw Error('Размер запроса превышен');chunks.push(c)}return JSON.parse(Buffer.concat(chunks).toString('utf8'))}
 function session(res,id){const t=token(),now=Date.now();db.prepare('DELETE FROM passport_sessions WHERE expires<=?').run(now);db.prepare('INSERT INTO passport_sessions(hash,account,expires) VALUES(?,?,?)').run(hash(t),id,now+TTL);res.setHeader('Set-Cookie','__Host-kod39passport='+t+'; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=2592000')}
 function credential(req){return req.headers.cookie?.match(/(?:^|;\s*)__Host-kod39passport=([A-Za-z0-9_-]{43})(?:;|$)/)?.[1]}
 function account(req){const c=credential(req);return c?db.prepare('SELECT account FROM passport_sessions WHERE hash=? AND expires>?').get(hash(c),Date.now())?.account:null}
 return async function handle(req,res,route){
  if(!route.startsWith('/api/passport-account/'))return false;
  const out=(s,b)=>{send(res,s,b);return true};
  if(!ready)return out(503,{error:'Личный кабинет пока не подключён'});
  if(!['GET','POST'].includes(req.method))return out(405,{error:'Метод недоступен'});
  if(req.method==='POST'&&(req.headers.origin!==origin||!String(req.headers['content-type']||'').startsWith('application/json')))return out(403,{error:'Недопустимый источник'});
  const action=route.slice('/api/passport-account/'.length),post=req.method==='POST';
  try{
   if(action==='config'&&!post)return out(200,{enabled:true,noticeVersion:env.PASSPORT_NOTICE_VERSION,policyURL:policyURL.href});
   if(action==='request-code'&&post){
    const b=await body(req),email=typeof b.email==='string'?b.email.trim().toLowerCase():'';
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||b.accept!==true||b.noticeVersion!==env.PASSPORT_NOTICE_VERSION)return out(400,{error:'Проверьте почту и согласие'});
    const k=keyed('email',email),now=Date.now(),old=db.prepare('SELECT sent_at FROM passport_otp WHERE email_key=?').get(k);
    if((old&&now-old.sent_at<60000)||!rate('mail:'+k,5,3600000)||!rate('mail-global',100,60000))return out(429,{error:'Повторите запрос позже'});
    const code=String(randomInt(0,1000000)).padStart(6,'0'),challenge=token(),digest=keyed('otp',k+':'+challenge+':'+code);
    db.prepare('DELETE FROM passport_otp WHERE sent_at<?').run(now-86400000);
    db.prepare('INSERT INTO passport_otp VALUES(?,?,?,?,?,?) ON CONFLICT(email_key) DO UPDATE SET code_hash=excluded.code_hash,challenge=excluded.challenge,expires=excluded.expires,attempts=0,sent_at=excluded.sent_at').run(k,digest,challenge,now+600000,0,now);
    try{const response=await fetch(mailURL,{method:'POST',redirect:'error',headers:{'content-type':'application/json','authorization':'Bearer '+mailKey},body:JSON.stringify({to:email,template:'kod39-login',code,expiresMinutes:10}),signal:AbortSignal.timeout(10000)});if(!response.ok)throw Error('mail');}catch{db.prepare('DELETE FROM passport_otp WHERE email_key=? AND challenge=?').run(k,challenge);return out(503,{error:'Письмо пока не удалось отправить. Повторите позже.'})}
    return out(200,{challenge,expiresSeconds:600,resendSeconds:60});
   }
   if(action==='verify-code'&&post){
    if(!rate('verify-global',300))return out(429,{error:'Повторите позже'});
    const b=await body(req),email=typeof b.email==='string'?b.email.trim().toLowerCase():'',code=typeof b.code==='string'?b.code:'',challenge=typeof b.challenge==='string'?b.challenge:'';
    if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!/^\d{6}$/.test(code)||!/^[A-Za-z0-9_-]{43}$/.test(challenge))return out(401,{error:'Код неверный или истёк'});
    const k=keyed('email',email),now=Date.now(),row=db.prepare('SELECT * FROM passport_otp WHERE email_key=?').get(k);
    if(!row||row.challenge!==challenge||row.expires<=now||row.attempts>=5)return out(401,{error:'Код неверный или истёк'});
    db.prepare('UPDATE passport_otp SET attempts=attempts+1 WHERE email_key=? AND challenge=?').run(k,challenge);
    if(!eq(row.code_hash,keyed('otp',k+':'+challenge+':'+code)))return out(401,{error:'Код неверный или истёк'});
    let id;db.exec('BEGIN IMMEDIATE');try{
     const deleted=db.prepare('DELETE FROM passport_otp WHERE email_key=? AND challenge=?').run(k,challenge);if(!deleted.changes)throw Error('used');
     const existing=db.prepare('SELECT account FROM passport_email_accounts WHERE email_key=?').get(k);
     id=existing?.account||'K39-'+randomBytes(12).toString('hex').toUpperCase();
     if(!existing)db.prepare('INSERT INTO passport_accounts VALUES(?,?,?)').run(id,hash(token()),now);
     db.prepare('INSERT INTO passport_email_accounts VALUES(?,?,?,?) ON CONFLICT(email_key) DO UPDATE SET notice_version=excluded.notice_version,accepted_at=excluded.accepted_at').run(k,id,env.PASSPORT_NOTICE_VERSION,now);
     db.exec('COMMIT');
    }catch(e){db.exec('ROLLBACK');throw e}
    session(res,id);return out(200,{id});
   }
   if(action==='operator-message'&&post){const provided=req.headers['x-passport-operator-key'];if(typeof provided!=='string'||!eq(provided,env.PASSPORT_OPERATOR_KEY))return out(401,{error:'Нет доступа'});if(!rate('operator',30))return out(429,{error:'Повторите позже'});const b=await body(req);const recipient=b.recipient,txt=typeof b.text==='string'?b.text.trim():'';if(typeof recipient!=='string'||!txt||txt.length>1000)return out(400,{error:'Проверьте получателя и текст'});if(recipient!=='*'&&!db.prepare('SELECT id FROM passport_accounts WHERE id=?').get(recipient))return out(404,{error:'Паспорт не найден'});db.prepare('INSERT INTO passport_messages(recipient,body,created) VALUES(?,?,?)').run(recipient,txt,Date.now());return out(201,{ok:true})}
   if(action.startsWith('operator-')&&post){
    if(!operator(req))return out(401,{error:'Нет доступа'});if(!rate('operator-controls',40))return out(429,{error:'Повторите позже'});
    const b=await body(req);
    if(action==='operator-list'){const accounts=db.prepare("SELECT a.id,a.created,EXISTS(SELECT 1 FROM passport_game_links l WHERE l.account=a.id) AS linked FROM passport_accounts a ORDER BY a.created DESC LIMIT 500").all();const requests=db.prepare("SELECT number,account,full_name,created,session FROM passport_certificate_requests ORDER BY created DESC LIMIT 500").all();const e=event();return out(200,{accounts,requests,gameFinished:!!e&&(e.phase==='FINISHED'||e.history?.length===4),releaseOpen:!!e&&!!db.prepare('SELECT session FROM passport_certificate_release WHERE session=?').get(e.session)});}
    if(action==='operator-release'){if(!await certificateReady())return out(503,{error:'Сначала подключите закрытые исходники сертификата'});const e=event();if(!e||!(e.phase==='FINISHED'||e.history?.length===4)||b.confirm!=='ОТКРЫТЬ')return out(409,{error:'Завершите четыре раунда и подтвердите открытие'});db.prepare('INSERT OR IGNORE INTO passport_certificate_release VALUES(?,?)').run(e.session,Date.now());return out(200,{ok:true});}
    if(action==='operator-correct-name'){const name=clean(b.name,150),number=clean(b.number,64);if(!name||!/^[\p{L}\p{M} .’'\-]+$/u.test(name)||name.split(/\s+/).length<2)return out(400,{error:'Проверьте ФИО'});const row=db.prepare('SELECT * FROM passport_certificate_requests WHERE number=?').get(number);if(!row)return out(404,{error:'Заявка не найдена'});if(pdfLocks.has(number))return out(409,{error:'Сертификат формируется, повторите исправление через несколько секунд'});if(privateCertDir)await fs.unlink(path.join(certDir,'issued',number+'.pdf')).catch(e=>{if(e.code!=='ENOENT')throw e});db.exec('BEGIN IMMEDIATE');try{db.prepare('INSERT INTO passport_audit(action,subject,detail,created) VALUES(?,?,?,?)').run('correct-name',number,JSON.stringify({before:row.full_name,after:name}),Date.now());db.prepare('UPDATE passport_certificate_requests SET full_name=? WHERE number=?').run(name,number);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}return out(200,{ok:true});}
    return out(404,{error:'Не найдено'});
   }
   const id=account(req);if(!id)return out(401,{error:'Необходим вход'});
   if(action==='me'&&!post){const row=db.prepare('SELECT id,created FROM passport_accounts WHERE id=?').get(id);return out(200,row)}
   if(action==='messages'&&!post){const messages=db.prepare("SELECT id,body,created FROM passport_messages WHERE recipient=? OR (recipient='*' AND created >= (SELECT created FROM passport_accounts WHERE id=?)) ORDER BY id DESC LIMIT 100").all(id,id);return out(200,{messages})}
   if(action==='profile'&&!post){const row=db.prepare('SELECT profile FROM passport_profiles WHERE account=?').get(id);return out(200,{profile:row?JSON.parse(row.profile):{}})}
   if(action==='profile'&&post){const b=await body(req),p={name:clean(b.name,60),role:clean(b.role,60),year:clean(b.year,10),region:clean(b.region,80),notes:clean(b.notes,2000),favorites:Array.isArray(b.favorites)?[...new Set(b.favorites.filter(v=>typeof v==='string'&&/^\d{2}\.\d{2}\.\d{2}$/.test(v)))].slice(0,30):[]};db.prepare('INSERT INTO passport_profiles VALUES(?,?,?) ON CONFLICT(account) DO UPDATE SET profile=excluded.profile,updated=excluded.updated').run(id,JSON.stringify(p),Date.now());return out(200,{profile:p})}
   if(action==='link-game'&&post){const e=event(),voter=req.headers.cookie?.match(/(?:^|;\s*)kod39=([a-f0-9-]{36})(?:;|$)/)?.[1];if(!e||!voter||!db.prepare('SELECT 1 FROM votes WHERE session=? AND voter=?').get(e.session,voter))return out(409,{error:'Сначала проголосуйте в игре на этом устройстве'});const existing=db.prepare('SELECT account,voter FROM passport_game_links WHERE session=? AND (account=? OR voter=?)').get(e.session,id,voter);if(existing&&(existing.account!==id||existing.voter!==voter))return out(409,{error:'Участие уже связано с другим паспортом или браузером'});db.prepare('INSERT OR IGNORE INTO passport_game_links VALUES(?,?,?,?)').run(e.session,voter,id,Date.now());return out(200,{ok:true})}
   if(action==='progress'&&!post){const rows=db.prepare('SELECT l.session,v.round,v.choice FROM passport_game_links l JOIN votes v ON l.session=v.session AND l.voter=v.voter WHERE l.account=? ORDER BY l.created DESC,v.round').all(id);return out(200,{votes:rows})}
   if(action==='certificate-file'&&!post){const number=new URL(req.url,origin).searchParams.get('number')||'';if(!/^K39-2026-[A-F0-9]{16}$/.test(number))return out(404,{error:'Сертификат не найден'});const row=db.prepare('SELECT * FROM passport_certificate_requests WHERE number=? AND account=?').get(number,id);if(!row)return out(404,{error:'Сертификат не найден'});if(!await certificateReady())return out(503,{error:'Сертификат пока подготавливается'});const bytes=await certificatePDF(row);res.writeHead(200,{'content-type':'application/pdf','content-disposition':'attachment; filename="'+row.number+'.pdf"','cache-control':'private,no-store','x-content-type-options':'nosniff','content-length':bytes.length});res.end(bytes);return true;}
   if(action==='certificate'&&!post){const e=eligibility(id);const requests=db.prepare('SELECT number,session,full_name,created FROM passport_certificate_requests WHERE account=? ORDER BY created DESC').all(id);const pdfReady=await certificateReady();return out(200,{available:!!e&&pdfReady,requests:requests.map(r=>({...r,status:pdfReady?'ready':'pending_pdf',downloadURL:'/api/passport-account/certificate-file?number='+r.number})),pdfReady})}
   if(action==='certificate'&&post){const b=await body(req),e=eligibility(id);if(!e)return out(403,{error:'Выдача пока не открыта или участие не подтверждено'});const name=clean(b.name,150);if(b.confirm!==true||!name||!/^[\p{L}\p{M} .’'\-]+$/u.test(name)||name.split(/\s+/).length<2)return out(400,{error:'Укажите и подтвердите фамилию и имя'});const existing=db.prepare('SELECT number,full_name FROM passport_certificate_requests WHERE session=? AND account=?').get(e.session,id);if(existing)return out(200,{...existing,status:await certificateReady()?'ready':'pending_pdf'});const number='K39-2026-'+randomBytes(8).toString('hex').toUpperCase();db.prepare('INSERT INTO passport_certificate_requests VALUES(?,?,?,?,?)').run(number,e.session,id,name,Date.now());return out(201,{number,full_name:name,status:await certificateReady()?'ready':'pending_pdf'})}
   if(action==='logout'&&post){db.prepare('DELETE FROM passport_sessions WHERE hash=?').run(hash(credential(req)));res.setHeader('Set-Cookie','__Host-kod39passport=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return out(200,{ok:true})}
   return out(404,{error:'Не найдено'});
  }catch{return out(400,{error:'Не удалось обработать запрос'})}
 };
}
