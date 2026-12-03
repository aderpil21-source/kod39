'use strict';
const {Driver,TokenAuthService}=require('ydb-sdk');
const {randomBytes,randomInt,createHmac,timingSafeEqual}=require('node:crypto');
// Private diagnostic only. No public routes, no mail, no real data.
// Exercises the actual OTP and account claim tables using disposable synthetic IDs.
const reply=(statusCode,body)=>({statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},body:JSON.stringify(body)});
const hex=()=>randomBytes(32).toString('hex');
const lit=s=>{if(!/^[a-zA-Z0-9_-]+$/.test(s))throw Error('unsafe literal');return '"'+s+'"u'};
module.exports.handler=async(event,context)=>{
 let driver,stage='connect';
 const checks={}, key=randomBytes(32), emailKey='test-'+hex(), account='test-'+hex(), challenge=hex(), session=hex(), code=String(randomInt(1000000)).padStart(6,'0');
 const digest=v=>createHmac('sha256',key).update(v).digest('hex');
 const otp=digest(emailKey+':'+challenge+':'+code);
 const eh=lit(emailKey),aid=lit(account),ch=lit(challenge),sh=lit(digest(session)),oh=lit(otp);
 try{
  driver=new Driver({endpoint:process.env.YDB_ENDPOINT,database:process.env.YDB_DATABASE,authService:new TokenAuthService(context.token.access_token)});
  if(!await driver.ready(8000))throw Error('connection');
  await driver.tableClient.withSession(async s=>{
   const run=q=>s.executeQuery(q);
   const exists=async q=>!!(await run(q)).resultSets?.[0]?.rows?.length;
   try{
    stage='otp_create';
    await run('INSERT INTO otp_challenges (email_hmac,challenge,code_hmac,attempts,sent_at,expires_at) VALUES ('+eh+','+ch+','+oh+',0u,CurrentUtcTimestamp(),CurrentUtcTimestamp()+Interval("PT10M"));');
    checks.otpStored=await exists('SELECT email_hmac FROM otp_challenges WHERE email_hmac='+eh+' AND challenge='+ch+' AND code_hmac='+oh+' AND expires_at>CurrentUtcTimestamp();');
    if(!checks.otpStored)throw Error('otp storage');
    stage='wrong_code';
    const wrong=code==='000000'?'000001':'000000';
    checks.wrongCodeRejected=!timingSafeEqual(Buffer.from(otp,'hex'),Buffer.from(digest(emailKey+':'+challenge+':'+wrong),'hex'));
    await run('UPDATE otp_challenges SET attempts=attempts+1u WHERE email_hmac='+eh+' AND attempts<5u;');
    checks.attemptCount=await exists('SELECT email_hmac FROM otp_challenges WHERE email_hmac='+eh+' AND attempts=1u;');
    if(!checks.wrongCodeRejected||!checks.attemptCount)throw Error('attempt check');
    stage='account_create';
    await run('INSERT INTO accounts (account_id,email_hmac,consent_version,consent_at,created_at) VALUES ('+aid+','+eh+',"synthetic-test"u,CurrentUtcTimestamp(),CurrentUtcTimestamp()); INSERT INTO email_claims (email_hmac,account_id) VALUES ('+eh+','+aid+'); INSERT INTO account_sessions (token_hmac,account_id,expires_at) VALUES ('+sh+','+aid+',CurrentUtcTimestamp()+Interval("P1D")); DELETE FROM otp_challenges WHERE email_hmac='+eh+';');
    checks.accountClaim=await exists('SELECT account_id FROM email_claims WHERE email_hmac='+eh+' AND account_id='+aid+';');
    checks.sessionStored=await exists('SELECT account_id FROM account_sessions WHERE token_hmac='+sh+' AND account_id='+aid+' AND expires_at>CurrentUtcTimestamp();');
    checks.otpConsumed=!(await exists('SELECT email_hmac FROM otp_challenges WHERE email_hmac='+eh+';'));
    if(!checks.accountClaim||!checks.sessionStored||!checks.otpConsumed)throw Error('account check');
   } finally {
    stage='cleanup';
    await run('DELETE FROM account_sessions WHERE token_hmac='+sh+'; DELETE FROM email_claims WHERE email_hmac='+eh+'; DELETE FROM accounts WHERE account_id='+aid+'; DELETE FROM otp_challenges WHERE email_hmac='+eh+';');
    checks.cleanup=!(await exists('SELECT account_id FROM accounts WHERE account_id='+aid+';'));
   }
  });
  return reply(200,{ok:Object.values(checks).every(Boolean),checks,mail:'not_sent'});
 }catch(e){return reply(503,{ok:false,stage,checks,errorType:e.name||'Error',errorCode:typeof e.code==='number'?e.code:null});}
 finally{if(driver)try{await driver.destroy()}catch{}}
};
