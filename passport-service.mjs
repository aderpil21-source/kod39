// Server-only prototype. Disabled unless explicitly configured.
import {randomBytes,createHash,timingSafeEqual} from 'node:crypto';
const token=()=>randomBytes(32).toString('base64url');
const hash=t=>createHash('sha256').update(t).digest('hex');
const eq=(a,b)=>timingSafeEqual(Buffer.from(hash(a),'hex'),Buffer.from(hash(b),'hex'));
const TTL=30*86400000;
export function passportService(db,env){
 const enabled=env.PASSPORT_ACCOUNTS_ENABLED==='true'&&env.PASSPORT_OPERATOR_KEY?.length>=32;
 const origin=env.PASSPORT_ORIGIN;
 let validOrigin=false;try{const u=new URL(origin);validOrigin=u.protocol==='https:'&&u.origin===origin}catch{}
 const ready=enabled&&validOrigin;
 if(ready)db.exec("CREATE TABLE IF NOT EXISTS passport_accounts(id TEXT PRIMARY KEY,recovery_hash TEXT UNIQUE NOT NULL,created INTEGER NOT NULL); CREATE TABLE IF NOT EXISTS passport_sessions(hash TEXT PRIMARY KEY,account TEXT NOT NULL,expires INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS passport_sessions_account ON passport_sessions(account); CREATE TABLE IF NOT EXISTS passport_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,recipient TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL); CREATE INDEX IF NOT EXISTS passport_message_recipient ON passport_messages(recipient,id);");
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
   if(action==='create'&&post){if(!rate('create',120))return out(429,{error:'Повторите позже'});const b=await body(req);if(b.accept!==true||b.noticeVersion!==env.PASSPORT_NOTICE_VERSION||!env.PASSPORT_NOTICE_VERSION)return out(400,{error:'Необходимо подтвердить условия'});const id='K39-'+randomBytes(12).toString('hex').toUpperCase(),secret=token();db.prepare('INSERT INTO passport_accounts VALUES(?,?,?)').run(id,hash(secret),Date.now());session(res,id);return out(201,{id,recoveryKey:secret})}
   if(action==='recover'&&post){if(!rate('recover',60))return out(429,{error:'Повторите позже'});const b=await body(req);const key=typeof b.key==='string'?b.key.trim():'';if(!/^[A-Za-z0-9_-]{43}$/.test(key))return out(401,{error:'Ключ не принят'});const row=db.prepare('SELECT id FROM passport_accounts WHERE recovery_hash=?').get(hash(key));if(!row)return out(401,{error:'Ключ не принят'});session(res,row.id);return out(200,{id:row.id})}
   if(action==='operator-message'&&post){const provided=req.headers['x-passport-operator-key'];if(typeof provided!=='string'||!eq(provided,env.PASSPORT_OPERATOR_KEY))return out(401,{error:'Нет доступа'});if(!rate('operator',30))return out(429,{error:'Повторите позже'});const b=await body(req);const recipient=b.recipient,txt=typeof b.text==='string'?b.text.trim():'';if(typeof recipient!=='string'||!txt||txt.length>1000)return out(400,{error:'Проверьте получателя и текст'});if(recipient!=='*'&&!db.prepare('SELECT id FROM passport_accounts WHERE id=?').get(recipient))return out(404,{error:'Паспорт не найден'});db.prepare('INSERT INTO passport_messages(recipient,body,created) VALUES(?,?,?)').run(recipient,txt,Date.now());return out(201,{ok:true})}
   const id=account(req);if(!id)return out(401,{error:'Необходим вход'});
   if(action==='me'&&!post){const row=db.prepare('SELECT id,created FROM passport_accounts WHERE id=?').get(id);return out(200,row)}
   if(action==='messages'&&!post){const messages=db.prepare("SELECT id,body,created FROM passport_messages WHERE recipient=? OR (recipient='*' AND created >= (SELECT created FROM passport_accounts WHERE id=?)) ORDER BY id DESC LIMIT 100").all(id,id);return out(200,{messages})}
   if(action==='logout'&&post){db.prepare('DELETE FROM passport_sessions WHERE hash=?').run(hash(credential(req)));res.setHeader('Set-Cookie','__Host-kod39passport=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return out(200,{ok:true})}
   if(action==='rotate'&&post){const b=await body(req),key=typeof b.key==='string'?b.key.trim():'';const row=db.prepare('SELECT recovery_hash FROM passport_accounts WHERE id=?').get(id);if(!eq(key,'')&&row.recovery_hash===hash(key)){const next=token();db.exec('BEGIN');try{db.prepare('UPDATE passport_accounts SET recovery_hash=? WHERE id=?').run(hash(next),id);db.prepare('DELETE FROM passport_sessions WHERE account=?').run(id);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}session(res,id);return out(200,{recoveryKey:next})}return out(401,{error:'Ключ не принят'})}
   if(action==='delete'&&post){const b=await body(req);const row=db.prepare('SELECT recovery_hash FROM passport_accounts WHERE id=?').get(id);if(typeof b.key!=='string'||row.recovery_hash!==hash(b.key.trim()))return out(401,{error:'Ключ не принят'});db.exec('BEGIN');try{db.prepare('DELETE FROM passport_sessions WHERE account=?').run(id);db.prepare('DELETE FROM passport_messages WHERE recipient=?').run(id);db.prepare('DELETE FROM passport_accounts WHERE id=?').run(id);db.exec('COMMIT')}catch(e){db.exec('ROLLBACK');throw e}res.setHeader('Set-Cookie','__Host-kod39passport=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0');return out(200,{ok:true})}
   return out(404,{error:'Не найдено'});
  }catch{return out(400,{error:'Не удалось обработать запрос'})}
 };
}
