'use strict';
const { Driver, TokenAuthService } = require('ydb-sdk');
const {randomUUID}=require('node:crypto');
// PRIVATE SMOKE TEST ONLY. Never expose this function publicly.
const reply=(statusCode,body)=>({statusCode,headers:{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store'},body:JSON.stringify(body)});
module.exports.handler=async(event,context)=>{
 let driver,stage='configuration';
 try{
  const token=context?.token?.access_token;
  if(!token||!process.env.YDB_ENDPOINT||!process.env.YDB_DATABASE)return reply(503,{ok:false,stage});
  stage='database';
  driver=new Driver({endpoint:process.env.YDB_ENDPOINT,database:process.env.YDB_DATABASE,authService:new TokenAuthService(token)});
  if(!await driver.ready(8000))return reply(503,{ok:false,stage,error:'timeout'});
  await driver.tableClient.withSession(async session=>{
   await session.executeQuery('SELECT account_id FROM accounts LIMIT 1;');
  });
  const input=typeof event==='string'?JSON.parse(event||'{}'):event||{};
  const request=typeof input.body==='string'?JSON.parse(input.body||'{}'):input;
  if(request.action!=='mail-test')return reply(200,{ok:true,database:'connected',mode:'private-test',mail:'not_sent'});
  stage='mail_configuration';
  const to=process.env.MAIL_TEST_TO||'';
  if(process.env.MAIL_TEST_ENABLED!=='true'||!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(to)||to.length>254)return reply(403,{ok:false,stage,mail:'not_sent'});
  // Fail closed on duplicates: one explicitly enabled test per unique test ID.
  // Reserve before sending, never retry an uncertain delivery.
  stage='mail_reservation';
  const id=process.env.MAIL_TEST_ID||'';
  if(!/^[A-Za-z0-9_-]{8,64}$/.test(id))return reply(400,{ok:false,stage});
  const now=new Date(),month=now.toISOString().slice(0,7);
  const marker='private_mail_test_'+id;
  await driver.tableClient.withSession(async session=>{
   await session.executeQuery('INSERT INTO usage_limits (month_id, metric, reserved) VALUES ("'+month+'"u, "'+marker+'"u, 1ul);');
  });
  stage='postbox';
  const r=await fetch('https://postbox.cloud.yandex.net/v2/email/outbound-emails',{
   method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),
   headers:{'Content-Type':'application/json','X-YaCloud-SubjectToken':token},
   body:JSON.stringify({FromEmailAddress:'no-reply@kod-39.ru',Destination:{ToAddresses:[to]},Content:{Simple:{Subject:{Data:'КОД 39 — проверка почты',Charset:'UTF-8'},Body:{Text:{Data:'Тестовое письмо КОД 39. Почтовый сервис подключён. Это техническая проверка, не код входа.',Charset:'UTF-8'}}}}})
  });
  if(!r.ok)return reply(502,{ok:false,stage,providerStatus:r.status,mail:'not_confirmed'});
  return reply(200,{ok:true,database:'connected',mail:'accepted'});
 }catch(e){return reply(503,{ok:false,stage,errorType:e.name||'Error',errorCode:typeof e.code==='number'?e.code:null});}
 finally{if(driver)try{await driver.destroy()}catch{}}
};
