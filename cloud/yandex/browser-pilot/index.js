'use strict';
const {Driver,TokenAuthService}=require('ydb-sdk');
const {randomBytes,randomInt,createHmac,timingSafeEqual}=require('node:crypto');
// PRIVATE pilot: console invocation ONLY. Do not enable public access.
const response=(statusCode,body)=>({statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},body:JSON.stringify(body)});
const random=()=>randomBytes(32).toString('hex');
const literal=v=>{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw Error('invalid identifier');return '"'+v+'"u'};
const rows=r=>r.resultSets?.[0]?.rows||[];
const failure=(status,error)=>({status,error});
function same(a,b){return typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b))}
async function transaction(driver,fn){
 return driver.tableClient.withSession(async session=>{
  const tx=await session.beginTransaction({serializableReadWrite:{}});
  const txId=tx.id;
  if(!txId)throw Error('transaction unavailable');
  const q=sql=>session.executeQuery(sql,{}, {txId,commitTx:false});
  try{const value=await fn(q);await session.commitTransaction({txId});return value;}
  catch(e){try{await session.rollbackTransaction({txId})}catch{}throw e;}
 });
}
const coreHandler=async(event,context)=>{
 let driver,stage='configuration';
 try{
  const input=typeof event==='string'?JSON.parse(event):event||{};
  const body=typeof input.body==='string'?JSON.parse(input.body):input;
  const action=body.action||'health';
  if(!['health','request-code','verify-code','me','logout'].includes(action))return response(404,{ok:false,error:'unknown_action'});
  if(action==='health')return response(200,{ok:true,mode:'private-otp-pilot',enabled:process.env.PILOT_ENABLED==='true',mailEnabled:process.env.PILOT_SEND_MAIL==='true'});
  const email=(process.env.PILOT_EMAIL||'').trim().toLowerCase(),secret=process.env.PASSPORT_SECRET||'',iam=context?.token?.access_token;
  if(process.env.PILOT_ENABLED!=='true'||!iam||!process.env.YDB_ENDPOINT||!process.env.YDB_DATABASE||!/^.{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email)||/[\s,;<>]/.test(email)||email.length>254||!/^[a-f0-9]{64}$/i.test(secret))return response(503,{ok:false,error:'pilot_not_configured'});
  const mac=(type,v)=>createHmac('sha256',Buffer.from(secret,'hex')).update(type+'\0'+v).digest('hex');
  const emailKey=mac('pilot-email',email),eh=literal(emailKey),accountId='pilot-'+mac('account',email).slice(0,32),aid=literal(accountId);
  stage='database';
  driver=new Driver({endpoint:process.env.YDB_ENDPOINT,database:process.env.YDB_DATABASE,authService:new TokenAuthService(iam)});
  if(!await driver.ready(8000))throw Error('database connection');
  if(action==='request-code'){
   if(process.env.PILOT_SEND_MAIL!=='true')return response(403,{ok:false,error:'mail_disabled'});
   if(body.confirmSend!==true)return response(400,{ok:false,error:'confirmSend_required'});
   const challenge=random(),code=String(randomInt(1000000)).padStart(6,'0'),hash=mac('otp',emailKey+':'+challenge+':'+code),rid=literal('pilot-'+random()),ch=literal(challenge),oh=literal(hash);
   stage='reserve';
   const reserved=await transaction(driver,async q=>{
    // All future sending paths must share this guard. Serialize on one row.
    await q('UPSERT INTO mail_rate_guard (guard_id,generation) VALUES ("global"u,1ul);');
    const recent=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P1D") LIMIT 190;'));
    if(recent.length>=190)return failure(429,'daily_budget');
    // Conservative rolling 31-day budget, below the monthly free quota.
    const monthly=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P31D") LIMIT 1900;'));
    if(monthly.length>=1900)return failure(429,'monthly_budget');
    const pilotRecent=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P1D") AND kind="pilot-otp"u LIMIT 5;'));
    if(pilotRecent.length>=5)return failure(429,'pilot_daily_budget');
    const cooldown=rows(await q('SELECT email_hmac FROM otp_challenges WHERE email_hmac='+eh+' AND sent_at>CurrentUtcTimestamp()-Interval("PT60S");'));
    if(cooldown.length)return failure(429,'retry_later');
    await q('INSERT INTO mail_reservations (reservation_id,reserved_at,kind) VALUES ('+rid+',CurrentUtcTimestamp(),"pilot-otp"u); UPSERT INTO otp_challenges (email_hmac,challenge,code_hmac,attempts,sent_at,expires_at) VALUES ('+eh+','+ch+','+oh+',0u,CurrentUtcTimestamp(),CurrentUtcTimestamp()+Interval("PT10M"));');
    return {ok:true};
   });
   if(!reserved.ok)return response(reserved.status,{ok:false,error:reserved.error});
   stage='postbox';
   const r=await fetch('https://postbox.cloud.yandex.net/v2/email/outbound-emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json','X-YaCloud-SubjectToken':iam},body:JSON.stringify({FromEmailAddress:'no-reply@kod-39.ru',Destination:{ToAddresses:[email]},Content:{Simple:{Subject:{Data:'Твой код доступа в КОД 39',Charset:'UTF-8'},Body:{Text:{Data:'Привет! Твой тестовый код входа: '+code+'. Он действует 10 минут. Никому его не сообщай. Кот-бот КОД 39.',Charset:'UTF-8'}}}}})});
   if(!r.ok)return response(502,{ok:false,error:'postbox_rejected',providerStatus:r.status});
   return response(200,{ok:true,challenge,expiresSeconds:600,mail:'accepted'});
  }
  if(action==='verify-code'){
   if(typeof body.code!=='string'||!/^\d{6}$/.test(body.code)||typeof body.challenge!=='string'||!/^[a-f0-9]{64}$/.test(body.challenge))return response(400,{ok:false,error:'invalid_code_format'});
   const ch=literal(body.challenge),oh=literal(mac('otp',emailKey+':'+body.challenge+':'+body.code)),sessionToken=random(),sh=literal(mac('session',sessionToken));
   stage='verify';
   const verified=await transaction(driver,async q=>{
    const where='email_hmac='+eh+' AND challenge='+ch+' AND expires_at>CurrentUtcTimestamp() AND attempts<5u';
    if(!rows(await q('SELECT email_hmac FROM otp_challenges WHERE '+where+';')).length)return failure(401,'invalid_or_expired');
    if(!rows(await q('SELECT email_hmac FROM otp_challenges WHERE '+where+' AND code_hmac='+oh+';')).length){
     await q('UPDATE otp_challenges SET attempts=attempts+1u WHERE '+where+';');
     return failure(401,'invalid_or_expired');
    }
    const existing=rows(await q('SELECT account_id FROM email_claims WHERE email_hmac='+eh+' AND account_id='+aid+';')).length;
    if(!existing)await q('INSERT INTO accounts (account_id,email_hmac,consent_version,consent_at,created_at) VALUES ('+aid+','+eh+',"private-pilot"u,CurrentUtcTimestamp(),CurrentUtcTimestamp()); INSERT INTO email_claims (email_hmac,account_id) VALUES ('+eh+','+aid+');');
    await q('DELETE FROM otp_challenges WHERE email_hmac='+eh+'; INSERT INTO account_sessions (token_hmac,account_id,expires_at) VALUES ('+sh+','+aid+',CurrentUtcTimestamp()+Interval("P1D"));');
    return {ok:true};
   });
   if(!verified.ok)return response(verified.status,{ok:false,error:verified.error});
   return response(200,{ok:true,accountId,sessionToken,expiresSeconds:86400});
  }
  if(typeof body.sessionToken!=='string'||!/^[a-f0-9]{64}$/.test(body.sessionToken))return response(401,{ok:false,error:'login_required'});
  const sh=literal(mac('session',body.sessionToken));
  stage='session';
  const result=await transaction(driver,async q=>{
   const where='token_hmac='+sh+' AND account_id='+aid+' AND expires_at>CurrentUtcTimestamp()';
   if(!rows(await q('SELECT account_id FROM account_sessions WHERE '+where+';')).length)return failure(401,'login_required');
   if(action==='logout')await q('DELETE FROM account_sessions WHERE '+where+';');
   return {ok:true};
  });
  return result.ok?response(200,{ok:true,accountId,mode:action==='logout'?'logged_out':'authenticated'}):response(result.status,{ok:false,error:result.error});
 }catch(e){return response(503,{ok:false,stage,errorType:e.name||'Error',errorCode:typeof e.code==='number'?e.code:null});}
 finally{if(driver)try{await driver.destroy()}catch{}}
};


const browserHtml="<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex,nofollow\"><meta name=\"referrer\" content=\"no-referrer\"><title>КОД 39 · Мой паспорт</title><style nonce=\"__NONCE__\">*{box-sizing:border-box}body{margin:0;background:#171f29;color:#fff;font:16px system-ui,-apple-system,sans-serif;min-height:100vh;display:grid;place-items:center;padding:24px}main{width:min(100%,440px);padding:36px 28px;background:#242d3d;border:1px solid #ffffff20;border-radius:28px;box-shadow:0 20px 70px #0005}small{color:#c4cbd7;letter-spacing:.08em}h1{font-size:38px;letter-spacing:-.05em;margin:20px 0 8px}p{line-height:1.55;color:#d4d9e3}label{display:block;margin:16px 0 5px}input,button{width:100%;font:inherit;border-radius:12px;padding:14px;border:1px solid #ffffff30;color:#fff;background:#171f29}button{margin-top:16px;background:#ca0f3e;border:0;font-weight:650;cursor:pointer}button:disabled{opacity:.5}#status{min-height:24px}a{color:#fff}input:focus{outline:2px solid #ef6632}#code{letter-spacing:.4em;font-size:26px;text-align:center}</style></head><body><main><small>ПРЕЗИДЕНТСКАЯ АКАДЕМИЯ · КАЛИНИНГРАД</small><h1>Мой паспорт</h1><p>КОД 39 · Закрытая проверка входа</p><div id=\"view\"></div><p id=\"status\" role=\"status\" aria-live=\"polite\"></p><a href=\"https://kod-39.ru/public/\">Вернуться на сайт</a></main><script nonce=\"__NONCE__\">(()=>{'use strict';const view=document.querySelector('#view'),status=document.querySelector('#status');let key='',email='',challenge='',challengeProof='';const msg=t=>status.textContent=t;async function api(action,data={}){const res=await fetch('/api',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...data})});const j=await res.json();if(!res.ok){const messages={login_required:'Войди в кабинет.',invalid_or_expired:'Код неверный или истёк.',retry_later:'Повтори через минуту.',pilot_daily_budget:'Дневной лимит теста исчерпан.',daily_budget:'Дневной лимит исчерпан.',monthly_budget:'Лимит отправки исчерпан.',pilot_access_denied:'Доступ к тесту закрыт.',challenge_required:'Начни вход заново и запроси новый код.',mail_disabled:'Отправка пока отключена.'};throw Error(messages[j.error]||'Запрос не выполнен. Повтори позже.')}return j}function login(){view.innerHTML='<form><label for=\"email\">Электронная почта</label><input id=\"email\" type=\"email\" maxlength=\"254\" autocomplete=\"email\" required><label for=\"key\">Ключ закрытого теста</label><input id=\"key\" type=\"password\" maxlength=\"64\" autocomplete=\"off\" required><button>Получить код</button></form>';view.querySelector('form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;email=view.querySelector('#email').value;key=view.querySelector('#key').value;try{const r=await api('request-code',{email,pilotKey:key});challenge=r.challenge;challengeProof=r.challengeProof;key=email='';verify();msg('Код отправлен. Действует 10 минут.')}catch(err){msg(err.message);b.disabled=false}}}function verify(){view.innerHTML='<form><label for=\"code\">Шесть цифр из письма</label><input id=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" pattern=\"[0-9]{6}\" maxlength=\"6\" required><button>Войти</button></form><button id=\"back\" type=\"button\">Назад</button>';view.querySelector('#back').onclick=()=>{key=email=challenge=challengeProof='';msg('');login()};view.querySelector('form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{await api('verify-code',{challenge,challengeProof,code:view.querySelector('#code').value});key=email=challenge=challengeProof='';try{await account();msg('Вход выполнен.')}catch(err){login();msg('Код принят, но браузер не сохранил сессию. Сообщи об этой ошибке.')}}catch(err){msg(err.message);b.disabled=false}}}async function account(){await api('me');view.innerHTML='<h2>Вход выполнен</h2><p>Тестовая сессия действует 24 часа. Профиль, результаты игры и сертификаты здесь пока недоступны.</p><button id=\"logout\">Выйти</button>';view.querySelector('#logout').onclick=async()=>{try{await api('logout');login();msg('Вы вышли из кабинета.')}catch(e){msg(e.message)}}}account().catch(()=>login())})();</script></body></html>";
const cookieName='__Host-kod39-pilot';
const cookieAttrs='; Path=/; Secure; HttpOnly; SameSite=Strict';
const browserHeaders={'Cache-Control':'no-store','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'};
function sessionCookie(e,name=cookieName){
 // Gateway in live testing supplies the raw Cookie header, not event.cookies.
 // Support both representations, reject conflicting/ambiguous cookies.
 const h=Object.entries(e.headers||{}).filter(([k])=>k.toLowerCase()==='cookie').flatMap(([,v])=>Array.isArray(v)?v:[v]);
 const m=Object.entries(e.multiValueHeaders||{}).filter(([k])=>k.toLowerCase()==='cookie').flatMap(([,v])=>Array.isArray(v)?v:[v]);
 const a=Array.isArray(e.cookies)?e.cookies:[];
 const groups=[a,h,m].map(parts=>parts.flatMap(x=>String(x).split(';')).map(s=>s.trim()).filter(s=>s.startsWith(name+'=')).map(s=>s.slice(name.length+1)));
 if(groups.some(g=>g.length>1))return '';
 const values=groups.flat();
 if(!values.length||values.some(v=>!(/^[a-f0-9]{64}$/.test(v))||v!==values[0]))return '';
 return values[0];
}
function fail(status,error){return response(status,{ok:false,error})}
module.exports.handler=async(event,context)=>{
 // Console pilot still works. Direct HTTP access is explicitly rejected.
 if(!event?.requestContext?.apiGateway){
  if(event?.httpMethod||event?.version||event?.requestContext?.http)return fail(403,'gateway_required');
  return coreHandler(event,context);
 }
 if(event.version!=='2.0'||process.env.BROWSER_PILOT_ENABLED!=='true')return fail(503,'browser_disabled');
 const expected=process.env.BROWSER_ORIGIN||'',pilotKey=process.env.BROWSER_PILOT_KEY||'';
 if(!/^https:\/\/[a-z0-9.-]+$/.test(expected)||!/^[a-f0-9]{64}$/.test(pilotKey))return fail(503,'browser_not_configured');
 const method=event.requestContext.http?.method,path=event.rawPath;
 if(method==='GET'&&path==='/'){
  // Disposable diagnostic only: never a real session; no DB or email calls.
  const probe=new URLSearchParams(event.rawQueryString||'').get('cookie-test');
  const probeName='__Host-kod39-cookie-probe';
  if(probe==='verify-v7'){
   const nonce=randomBytes(18).toString('base64');
   const html='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>КОД 39 · Проверка V7</title><style nonce="'+nonce+'">body{background:#171f29;color:white;font:18px system-ui;padding:32px}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}</style><h1>Проверка сессии V7</h1><p>Без писем, базы данных и настоящих сессий.</p><pre id="result">Проверяем…</pre><script nonce="'+nonce+'">(async()=>{const out=document.getElementById("result");try{const run=async step=>{const r=await fetch("/?cookie-test="+step,{credentials:"same-origin",cache:"no-store"});if(!r.ok)throw Error("HTTP "+r.status);return r.json()};await run("v7-start");const a=await run("v7-check");const b=await run("v7-check");out.textContent=JSON.stringify({version:"cookie-probe-v7",cookieReceived:a.cookieReceived,cookieCleared:!b.cookieReceived,ok:a.cookieReceived&&!b.cookieReceived,mailSent:false,databaseUsed:false},null,2)}catch(e){out.textContent="Ошибка: "+e.message}})()</script></html>';
   return {statusCode:200,headers:{...browserHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"},body:html};
  }
  if(probe==='v7-start'){
   const r=response(200,{version:'cookie-probe-v7'});
   r.multiValueHeaders={'Set-Cookie':['__Host-kod39-probe-v7='+random()+cookieAttrs+'; Max-Age=120']};
   return r;
  }
  if(probe==='v7-check'){
   const r=response(200,{cookieReceived:!!sessionCookie(event,'__Host-kod39-probe-v7')});
   r.multiValueHeaders={'Set-Cookie':['__Host-kod39-probe-v7='+cookieAttrs+'; Max-Age=0']};
   return r;
  }

  if(probe==='auto'){
   const nonce=randomBytes(18).toString('base64');
   const html='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>КОД 39 · Диагностика</title><style nonce="'+nonce+'">body{background:#171f29;color:white;font:18px system-ui;padding:32px}pre{white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}button{padding:12px}</style><h1>Проверка браузера V6</h1><p>Письма не отправляются. База не используется.</p><pre id="result">Проверяем…</pre><script nonce="'+nonce+'">(async()=>{const out=document.getElementById("result");try{const run=async step=>{const r=await fetch("/?cookie-test="+step,{credentials:"same-origin",cache:"no-store"});if(!r.ok)throw Error("HTTP "+r.status);return r.json()};const a=await run("v6-start-h");await run("v6-start-m");const b=await run("v6-check");out.textContent=JSON.stringify({version:a.version,...b},null,2)}catch(e){out.textContent="Ошибка: "+e.message}})()</script></html>';
   return {statusCode:200,headers:{...browserHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'"},body:html};
  }
  if(probe==='v6-start-h'||probe==='v6-start-m'){
   const r=response(200,{version:'cookie-probe-v6'});
   if(probe==='v6-start-h')r.headers['Set-Cookie']='__Host-kod39-probe-h='+random()+cookieAttrs+'; Max-Age=120';
   else r.multiValueHeaders={'Set-Cookie':['__Host-kod39-probe-m='+random()+cookieAttrs+'; Max-Age=120']};
   return r;
  }
  if(probe==='v6-check'){
   const h=Object.fromEntries(Object.entries(event.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
   const fallback=name=>String(h.cookie||'').split(';').map(s=>s.trim()).some(s=>s.startsWith(name+'=')&&/^[a-f0-9]{64}$/.test(s.slice(name.length+1)));
   return response(200,{arrayHeader:!!sessionCookie(event,'__Host-kod39-probe-h'),arrayMulti:!!sessionCookie(event,'__Host-kod39-probe-m'),rawHeader: fallback('__Host-kod39-probe-h'),rawMulti:fallback('__Host-kod39-probe-m'),mailSent:false,databaseUsed:false});
  }

  if(probe==='start'){
   const r=response(200,{ok:true,version:'cookie-probe-v5',step:'open-check',mailSent:false,databaseUsed:false});
   r.multiValueHeaders={'Set-Cookie':[probeName+'='+random()+cookieAttrs+'; Max-Age=300']};
   return r;
  }
  if(probe==='check'){
   const received=Boolean(sessionCookie(event,probeName));
   const r=response(200,{ok:received,version:'cookie-probe-v5',cookieReceived:received,mailSent:false,databaseUsed:false});
   r.multiValueHeaders={'Set-Cookie':[probeName+'='+cookieAttrs+'; Max-Age=0']};
   return r;
  }
  const nonce=randomBytes(18).toString('base64');
  return {statusCode:200,headers:{...browserHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"},body:browserHtml.replaceAll('__NONCE__',nonce)};
 }
 if(method!=='POST'||path!=='/api')return fail(404,'not_found');
 const h=Object.fromEntries(Object.entries(event.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
 if(h.origin!==expected||!/^application\/json(?:\s*;|$)/i.test(h['content-type']||''))return fail(403,'origin_denied');
 let body;
 try{
  if(typeof event.body!=='string'||event.body.length>8192)return fail(400,'invalid_body');
  body=JSON.parse(event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body);
 }catch{return fail(400,'invalid_body')}
 if(!body||typeof body!=='object'||Array.isArray(body))return fail(400,'invalid_body');
 const action=body.action;
 if(!['request-code','verify-code','me','logout'].includes(action))return fail(404,'unknown_action');
 const signChallenge=challenge=>createHmac('sha256',Buffer.from(pilotKey,'hex')).update('kod39-browser-v2\0'+(process.env.PILOT_EMAIL||'').trim().toLowerCase()+'\0'+challenge).digest('hex');
 if(action==='request-code'){
  if(!same(body.pilotKey,pilotKey)||typeof body.email!=='string'||body.email.trim().toLowerCase()!==(process.env.PILOT_EMAIL||'').trim().toLowerCase())return fail(403,'pilot_access_denied');
 }
 if(action==='verify-code'){
  if(typeof body.challenge!=='string'||!/^[a-f0-9]{64}$/.test(body.challenge)||typeof body.challengeProof!=='string'||!/^[a-f0-9]{64}$/.test(body.challengeProof)||!same(body.challengeProof,signChallenge(body.challenge)))return fail(403,'challenge_required');
 }
 const sessionToken=sessionCookie(event);
 if(['me','logout'].includes(action)&&!sessionToken)return fail(401,'login_required');
 const result=await coreHandler({action,confirmSend:true,challenge:body.challenge,code:body.code,sessionToken},context);
 result.headers={...result.headers,...browserHeaders};
 if(action==='request-code'&&result.statusCode===200){
  const payload=JSON.parse(result.body);
  if(!/^[a-f0-9]{64}$/.test(payload.challenge||''))return fail(503,'challenge_failed');
  payload.challengeProof=signChallenge(payload.challenge);
  result.body=JSON.stringify(payload);
 }
 if(action==='verify-code'&&result.statusCode===200){
  const payload=JSON.parse(result.body);
  if(!/^[a-f0-9]{64}$/.test(payload.sessionToken||''))return fail(503,'session_failed');
  result.multiValueHeaders={'Set-Cookie':[cookieName+'='+payload.sessionToken+cookieAttrs+'; Max-Age=86400']};
  delete payload.sessionToken;
  result.body=JSON.stringify(payload);
 }
 if(action==='logout')result.multiValueHeaders={'Set-Cookie':[cookieName+'='+cookieAttrs+'; Max-Age=0']};
 return result;
};
