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
 const limits=new Map();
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
   const id=account(req);if(!id)return out(401,{error:'Необходим вход'});
   if(action==='me'&&!post){const row=db.prepare('SELECT id,created FROM passport_accounts WHERE id=?').get(id);return out(200,row)}
   if(action==='messages'&&!post){const messages=db.prepare("SELECT id,body,created FROM passport_messages WHERE recipient=? OR (recipient='*' AND created >= (SELECT created FROM passport_accounts WHERE id=?)) ORDER BY id DESC LIMIT 100").all(id,id);return out(200,{messages})}
   if(action==='logout'&&post){db.prepare('DELETE FROM passport_sessions WHERE hash=?').run(hash(credential(req)));res.setHeader('Set-Cookie','__Host-kod39passport=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return out(200,{ok:true})}
   return out(404,{error:'Не найдено'});
  }catch{return out(400,{error:'Не удалось обработать запрос'})}
 };
}
