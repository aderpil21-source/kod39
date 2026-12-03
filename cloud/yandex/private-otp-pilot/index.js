'use strict';
const {Driver,TokenAuthService}=require('ydb-sdk');
const {randomBytes,randomInt,createHmac,timingSafeEqual}=require('node:crypto');
// PRIVATE pilot: console invocation ONLY. Do not enable public access.
const response=(statusCode,body)=>({statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},body:JSON.stringify(body)});
const random=()=>randomBytes(32).toString('hex');
const literal=v=>{if(typeof v!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v))throw Error('invalid identifier');return '"'+v+'"u'};
const rows=r=>r.resultSets?.[0]?.rows||[];
const failure=(status,error)=>({status,error});
function same(a,b){return typeof a==='string'&&typeof b==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b))}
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
module.exports.handler=async(event,context)=>{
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
