'use strict';
const {Driver,TokenAuthService,TypedData,TypedValues}=require('ydb-sdk');
const {randomBytes,randomInt,createHmac,timingSafeEqual,createCipheriv,createDecipheriv}=require('node:crypto');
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
  const q=(sql,params={})=>session.executeQuery(sql,params,{txId,commitTx:false});
  try{const value=await fn(q);await session.commitTransaction({txId});return value;}
  catch(e){try{await session.rollbackTransaction({txId})}catch{}throw e;}
 });
}
const profileLimits={name:60,role:60,year:4,region:80,notes:500};
function validateProfile(input){
 if(!input||typeof input!=='object'||Array.isArray(input))return null;
 const output={};
 for(const [key,limit] of Object.entries(profileLimits)){
  const value=input[key]??'';
  if(typeof value!=='string'||value.length>limit||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value))return null;
  output[key]=value.trim();
 }
 if(output.year&&!/^\d{4}$/.test(output.year))return null;
 return output;
}
function normalizeEmail(value){
 if(typeof value!=='string')return '';
 const email=value.trim().toLowerCase();
 if(email.length>254||!/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}@[a-z0-9.-]+\.[a-z]{2,}$/i.test(email))return '';
 const [local,domain]=email.split('@');
 if(local.startsWith('.')||local.endsWith('.')||local.includes('..')||domain.split('.').some(s=>!s||s.length>63||s.startsWith('-')||s.endsWith('-')))return '';
 return email;
}

const EVENT_DATE='6 декабря 2026 года';
const participantActions=['me','logout','profile-get','profile-save','profile-clear','inbox','game-link','game-progress','certificate-get','certificate-issue','certificate-download','certificate-mail-request','certificate-mail-cancel'];
const operatorActions=['operator-list','operator-message','operator-release','operator-correct-name','operator-mail-drain'];
function safeText(value,max){return typeof value==='string'&&value.length<=max&&!/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value)?value.normalize('NFC').trim():''}
function nameValue(value){const s=safeText(value,150).replace(/\s+/g,' ');return /^[\p{L}\p{M} .’'\-]+$/u.test(s)&&s.split(' ').length>=2?s:''}
function eventId(v){return typeof v==='string'&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(v)?v:''}
function rehearsalMode(){return false} // Normal operating flow; legacy rehearsal records are not official certificates.
function isRehearsal(id){return typeof id==='string'&&id.startsWith('rehearsal-')}
function gameEventId(id){return isRehearsal(id)?id.slice(10):id}
function rehearsalAccount(){
 const email=normalizeEmail(process.env.PILOT_EMAIL),secret=process.env.PASSPORT_SECRET||'';
 return email&&/^[a-f0-9]{64}$/i.test(secret)?'pilot-'+createHmac('sha256',Buffer.from(secret,'hex')).update('account\0'+email).digest('hex').slice(0,32):'';
}
function eventConfig(){return ''} // Actual session is selected by authenticated game completion, never a manually pasted UUID.
function certificateReady(id){return isRehearsal(id)?!!rehearsalAccount():!!certificateAssets()&&policyInfo().approved&&process.env.CERTIFICATE_ISSUANCE_ENABLED==='true'}
const LEGAL_DRAFTS={"policy":["Политика обработки персональных данных кабинета КОД 39","Оператор: ФГБОУ ВО «Российская академия народного хозяйства и государственной службы при Президенте Российской Федерации», ОГРН 1027739610018, ИНН 7729050901, 119571, Москва, проспект Вернадского, д. 82, стр. 1. Организатор мероприятия — Западный филиал Академии, Калининград, ул. Артиллерийская, 62.","Цели обработки: добровольное ведение цифрового паспорта, подтверждение участия в игре, оформление и предоставление именного сертификата, служебные сообщения, восстановление доступа по подтверждённой электронной почте и добровольная доставка копии PDF. Участие в голосовании без кабинета доступно независимо от согласия.","Состав данных: случайный идентификатор участника, сведения о голосовании и сессии, необязательные поля профиля (имя или псевдоним, категория, предполагаемый год поступления, регион и заметки), адрес электронной почты при выборе входа или восстановления по почте, ФИО при заказе сертификата, номер и файл сертификата, сведения о согласиях и технических событиях безопасности. Не вводите паспортные данные, медицинские сведения и другие специальные категории данных в заметки.","Обработка осуществляется автоматизированно с использованием серверов на территории России. Адрес электронной почты при входе используется для отправки одноразового кода; в учётной записи хранится защищённый идентификатор адреса. Для добровольной доставки PDF адрес временно сохраняется в зашифрованной очереди. Сервисные письма доставляются через Yandex Cloud Postbox. Данные и PDF не публикуются для неопределённого круга лиц. Доступ предоставляется владельцу кабинета и уполномоченным работникам в пределах их полномочий.","Обработка ведётся на основании отдельного согласия в пределах заявленных целей. Согласие не является условием участия в голосовании. Самостоятельная регистрация доступна с возраста, установленного утверждённым оператором порядком. Для остальных участников оформление персонального документа осуществляется в порядке, установленном оператором.","Предлагаемый срок активного кабинета и хранения данных мероприятия — до 90 дней после завершения мероприятия, затем прекращение обработки и удаление либо обезличивание, кроме сведений, подлежащих хранению по закону. Удаление выполняется оператором, включая прекращение доступа и удаление из рабочих систем; резервные копии обрабатываются в рамках утверждённого срока их хранения. Сессия браузера действует до 30 дней. Срок и процедура удаления должны быть подтверждены оператором до публикации настоящей редакции.","Для реализации прав субъекта, уточнения данных, прекращения обработки и отзыва согласия направьте обращение оператору по адресу Академии или на information@ranepa.ru. При отзыве согласия оператор прекращает обработку в сроки, предусмотренные законодательством, если нет иных законных оснований. Скачанная участником копия PDF остаётся у него.","Профиль не используется для рекламы. Необходимые cookies обеспечивают сеанс и безопасность. Рекламные cookies в кабинете не используются. Официальные сведения об Академии: https://www.ranepa.ru/sveden/common/."],"login":["Отдельное согласие на обработку персональных данных для цифрового паспорта","Я, субъект персональных данных, добровольно даю ФГБОУ ВО «Российская академия народного хозяйства и государственной службы при Президенте Российской Федерации» (ОГРН 1027739610018, ИНН 7729050901, 119571, Москва, проспект Вернадского, д. 82, стр. 1) согласие на автоматизированную обработку данных для ведения цифрового паспорта КОД 39, подтверждения моего участия в игре, предоставления доступа к кабинету, восстановления доступа и получения служебных сообщений.","Согласие охватывает идентификатор участника, сведения о сессии и голосовании, добровольно заполненные данные профиля, а при выборе входа по почте — адрес электронной почты и сведения о его подтверждении. Действия: сбор, запись, систематизация, накопление, хранение, уточнение, извлечение, использование, предоставление доступа в пределах целей, обезличивание, блокирование, удаление и уничтожение. Для доставки служебного кода используется Yandex Cloud Postbox. Распространение данных и рекламные рассылки этим согласием не разрешаются.","Согласие действует на период работы кабинета в пределах утверждённого оператором срока хранения, либо до отзыва при отсутствии иных законных оснований. Отзыв направляется оператору по адресу Академии или information@ranepa.ru. Я ознакомлен с политикой обработки данных кабинета. Без согласия я вправе участвовать в голосовании, но не открывать персональный кабинет. Подтверждение фиксируется отдельно в системе."],"certificate":["Отдельное согласие на оформление именного сертификата","Я добровольно даю ФГБОУ ВО «Российская академия народного хозяйства и государственной службы при Президенте Российской Федерации» (ОГРН 1027739610018, ИНН 7729050901, 119571, Москва, проспект Вернадского, д. 82, стр. 1) согласие на автоматизированную обработку моих фамилии, имени, отчества при наличии, подтверждённого факта участия, номера и файла сертификата для оформления и предоставления именного документа КОД 39 в цифровом паспорте.","При отдельном выборе отправки копии на подтверждённую электронную почту согласие также охватывает использование адреса и передачу письма с PDF сервису Yandex Cloud Postbox для доставки. Отказ от отправки по электронной почте не препятствует скачиванию документа в кабинете. Адрес доставки сохраняется в зашифрованной очереди до обработки или отмены запроса. Не допускается распространение данных и рекламная рассылка.","Действия с данными ограничены указанными целями: сбор, запись, хранение, уточнение, извлечение, использование, предоставление владельцу доступа, блокирование, удаление и уничтожение. Срок обработки определяется утверждённой политикой и применимыми законными основаниями. Согласие можно отозвать обращением к оператору по адресу Академии либо information@ranepa.ru. Я самостоятельно проверяю правильность ФИО перед выпуском сертификата. Подтверждение согласия фиксируется в системе отдельно."]};
function policyInfo(){
 const url=k=>{try{const u=new URL(process.env[k]||'');return u.protocol==='https:'&&!u.username&&!u.password?u.href:''}catch{return ''}};
 const version=process.env.PD_VERSION||'';
 const base=(process.env.BROWSER_ORIGIN||'').replace(/\/$/,'');
 const policy=url('PD_POLICY_URL')||base+'/?document=policy',login=url('PD_LOGIN_CONSENT_URL')||base+'/?document=login',certificate=url('PD_CERT_CONSENT_URL')||base+'/?document=certificate';
 const approved=process.env.PD_APPROVED==='true'&&/^[a-zA-Z0-9_-]{1,64}$/.test(version)&&!!policy&&!!login&&!!certificate&&new Set([policy,login,certificate]).size===3;
 const start=Date.parse(process.env.REGISTRATION_START_AT||''),end=Date.parse(process.env.REGISTRATION_CLOSE_AT||'');
 const publicRegistration=approved&&process.env.REGISTRATION_OPEN==='true'&&(!process.env.REGISTRATION_START_AT||Number.isFinite(start)&&Date.now()>=start)&&(!process.env.REGISTRATION_CLOSE_AT||Number.isFinite(end)&&Date.now()<end);
 const minimumAge=process.env.PD_APPROVED_MINOR_SELF_CONSENT==='true'?Math.max(14,Math.min(18,Number(process.env.PD_MIN_AGE)||18)):18;
 return {approved,version:rehearsalMode()?'rehearsal-v1':approved?version:'private-pilot',policy,login,certificate,publicRegistration,minimumAge,rehearsal:rehearsalMode()};
}
function native(result){return rows(result).length?TypedData.createNativeObjects(result.resultSets[0]):[]}
function jsonValue(v){return typeof v==='string'?JSON.parse(v):v}
function proofValue(token){
 const key=process.env.PASSPORT_BRIDGE_KEY||'';
 if(!/^[a-f0-9]{64}$/i.test(key)||typeof token!=='string'||token.length>3000)return null;
 const [payload,sig,...extra]=token.split('.');
 if(extra.length||!payload||!/^[a-zA-Z0-9_-]+$/.test(payload)||!/^[a-f0-9]{64}$/.test(sig||''))return null;
 const expected=createHmac('sha256',Buffer.from(key,'hex')).update('kod39-game-v1\0'+payload).digest('hex');
 if(!same(sig,expected))return null;
 try{
  const p=JSON.parse(Buffer.from(payload,'base64url').toString('utf8'));
  if(p.v!==1||!eventId(p.eventId)||!(/^[a-f0-9]{64}$/.test(p.voter||''))||!Number.isSafeInteger(p.exp)||p.exp<Date.now()||p.exp>Date.now()+16*60000||!Array.isArray(p.votes)||p.votes.length<1||p.votes.length>4||typeof p.finished!=='boolean')return null;
  if(p.votes.some(x=>!Number.isInteger(x.round)||x.round<0||x.round>3||!Number.isInteger(x.choice)||x.choice<0||x.choice>2)||new Set(p.votes.map(x=>x.round)).size!==p.votes.length)return null;
  return {eventId:p.eventId,voter:p.voter,votes:p.votes,finished:p.finished};
 }catch{return null}
}
function certificateAssets(){
 const fs=require('node:fs'),path=require('node:path');
 const names=['academy-color.png','campus-line.png','director-signature.png','secretary-signature.png'];
 try{
  const packed=require('./certificate-assets.cjs');
  const assets=Object.fromEntries(names.map(n=>[n,Buffer.from(packed[n]||'','base64')]));
  return names.every(n=>assets[n].length>100&&assets[n].length<2000000&&assets[n].subarray(0,8).equals(Buffer.from('89504e470d0a1a0a','hex')))?assets:null;
 }catch{return null}
}
function isOpenDay(date){return new Intl.DateTimeFormat('sv-SE',{timeZone:'Europe/Kaliningrad',year:'numeric',month:'2-digit',day:'2-digit'}).format(date)==='2026-12-06'}
async function completionDate(q,id){const r=native(await q('SELECT opened_at FROM certificate_release WHERE event_id='+literal(id)+';'))[0];const d=new Date(r?.opened_at);if(!Number.isFinite(d.getTime()))throw Error('missing_event_date');return d}
async function renderCertificate(fullName,number,sample,completed){
 const date=completed||new Date();const openDay=isOpenDay(date),dateText=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Kaliningrad',year:'numeric',month:'long',day:'numeric'}).format(date);
 const PDFDocument=require('pdfkit'),path=require('node:path');
 const assets=sample?null:certificateAssets();
 if(!sample&&(!assets||process.env.CERTIFICATE_ISSUANCE_ENABLED!=='true'))throw Error('certificate_assets_missing');
 const base=path.join(__dirname,'node_modules','@fontsource','montserrat','files');
 const doc=new PDFDocument({size:'A4',margin:0,autoFirstPage:true,info:{Title:sample?'КОД 39 — образец':'КОД 39 — сертификат участника',Author:'Президентская академия · Калининград'}});
 const chunks=[];const done=new Promise((resolve,reject)=>{doc.on('data',x=>chunks.push(x));doc.on('end',()=>resolve(Buffer.concat(chunks)));doc.on('error',reject)});
 function fontFor(c,bold){return path.join(base,'montserrat-'+(/[\u0400-\u052f\u2116]/u.test(c)?'cyrillic':'latin')+'-'+(bold?'600':'400')+'-normal.woff')}
 function runs(s){return [...s].reduce((a,c)=>{const k=/[\u0400-\u052f\u2116]/u.test(c);if(a.length&&a.at(-1).k===k)a.at(-1).s+=c;else a.push({k,s:c});return a},[])}
 function measure(s,size,bold){return runs(s).reduce((w,r)=>w+doc.font(fontFor(r.s[0],bold)).fontSize(size).widthOfString(r.s),0)}
 function center(s,y,size,bold=false,color='#29345B'){let x=(595.28-measure(s,size,bold))/2;for(const r of runs(s)){doc.font(fontFor(r.s[0],bold)).fontSize(size).fillColor(color).text(r.s,x,y,{lineBreak:false});x+=doc.widthOfString(r.s)}}
 function wrap(s,max,size,bold){const out=[];let line='';for(const word of s.split(' ')){const candidate=line?line+' '+word:word;if(line&&measure(candidate,size,bold)>max){out.push(line);line=word}else line=candidate}if(line)out.push(line);return out}
 doc.rect(0,0,595.28,841.89).fill('#FFFFFF');
 doc.lineWidth(2).strokeColor('#CA0F3E').rect(12,12,571,818).stroke();
 doc.moveTo(12,12).lineTo(73,12).lineTo(12,73).closePath().fill('#29345B');
 doc.moveTo(12,80).lineTo(80,12).lineTo(101,12).lineTo(12,101).closePath().fill('#CA0F3E');
 doc.moveTo(583,830).lineTo(522,830).lineTo(583,769).closePath().fill('#29345B');
 doc.moveTo(583,762).lineTo(515,830).lineTo(494,830).lineTo(583,741).closePath().fill('#CA0F3E');
 if(sample){center('РЕПЕТИЦИЯ. НЕДЕЙСТВИТЕЛЕН',40,13,true,'#CA0F3E');center('ПРЕЗИДЕНТСКАЯ АКАДЕМИЯ',83,17,true);center('КАЛИНИНГРАД',110,12,true)}
 else doc.image(assets['academy-color.png'],155,28,{fit:[285,116],align:'center',valign:'center'});
 center('СЕРТИФИКАТ',164,48,true,'#29345B');
 center(openDay?'участника Дня открытых дверей':'участника интерактивной игры',218,23,false,'#171F29');
 doc.lineWidth(2).strokeColor('#CA0F3E').rect(194,253,207,52).stroke();
 doc.moveTo(85,279).lineTo(180,279).moveTo(415,279).lineTo(510,279).stroke();
 center('КОД 39',260,37,true,'#CA0F3E');
 let size=34;while(size>15&&(wrap(fullName,490,size,true).length>2||wrap(fullName,490,size,true).some(s=>measure(s,size,true)>490)))size--;
 const nameLines=wrap(fullName,490,size,true);
 if(nameLines.length>2||nameLines.some(x=>measure(x,size,true)>490))throw Error('name_layout');
 nameLines.forEach((s,i)=>center(s,nameLines.length===1?334:315+i*(size+3),size,true,'#171F29'));
 const bodyY=395;
 center('за участие в интерактивной программе «КОД 39»',bodyY,15,false,'#171F29');
 center(openDay?'в рамках Дня открытых дверей':'Западного филиала Президентской академии',bodyY+20,14,false,'#171F29');
 if(openDay)center('Западного филиала Президентской академии',bodyY+39,14,false,'#171F29');
 center(sample?'Тестовый документ. Не подтверждает участие.':'Калининград · '+dateText,bodyY+63,16,true,'#CA0F3E');
 if(assets)doc.image(assets['campus-line.png'],42,480,{fit:[511,172],align:'center',valign:'center'});
 else center('НЕ ЯВЛЯЕТСЯ ОФИЦИАЛЬНЫМ СЕРТИФИКАТОМ',552,13,true,'#CA0F3E');
 const signY=713;
 doc.lineWidth(0.7).strokeColor('#29345B').moveTo(64,signY).lineTo(260,signY).moveTo(335,signY).lineTo(531,signY).stroke();
 if(assets){doc.image(assets['director-signature.png'],74,658,{fit:[178,60],align:'center',valign:'center'});doc.image(assets['secretary-signature.png'],344,658,{fit:[178,60],align:'center',valign:'center'})}
 function left(s,x,y,size,bold){for(const r of runs(s)){doc.font(fontFor(r.s[0],bold)).fontSize(size).fillColor('#29345B').text(r.s,x,y,{lineBreak:false});x+=doc.widthOfString(r.s)}}
 if(!sample){left('М. Ю. Плюхин',64,723,13,true);left('Директор Западного филиала',64,741,10,false);left('РАНХиГС',64,756,10,false);
 left('Д. А. Горбунов',335,723,13,true);left('Ответственный секретарь',335,741,10,false);left('приёмной подкомиссии',335,756,10,false);}
 center('№ '+number,798,11,true,'#CA0F3E');
 doc.end();const pdf=await done;
 if(pdf.length>1500000)throw Error('pdf_too_large');
 return pdf.toString('base64');
}
async function activeEvent(q){const r=native(await q('SELECT event_id FROM certificate_release ORDER BY opened_at DESC LIMIT 20;'));return r.map(x=>eventId(x.event_id)).find(Boolean)||''}
async function hasRelease(q,id){return !!rows(await q('SELECT event_id FROM certificate_release WHERE event_id='+literal(id)+';')).length}
async function writeReceipt(q,aid,purpose,version){
 await q('UPSERT INTO consent_receipts (account_id,purpose,version,accepted_at) VALUES ('+aid+','+literal(purpose)+','+literal(version)+',CurrentUtcTimestamp());');
}
async function eventData(q,aid,id){return native(await q('SELECT result FROM game_results WHERE event_id='+literal(id)+' AND account_id='+aid+';'))[0]}

const RELEASE_TITLE='ПОЛУЧИ СВОЙ ПЕРВЫЙ ДОКУМЕНТ ОТ ПРЕЗИДЕНТСКОЙ АКАДЕМИИ';
const RELEASE_MESSAGE=RELEASE_TITLE+'\nПоздравляем с завершением миссии КОД 39! Оформи именной сертификат участника Дня открытых дверей в своём цифровом паспорте.';
async function liveGameStatus(id){
 const key=process.env.PASSPORT_BRIDGE_KEY||'';
 if(!id||!(/^[a-f0-9]{64}$/i.test(key)))return false;
 try{
  const r=await fetch('https://game.kod-39.ru/passport-status',{headers:{'X-Kod39-Bridge-Key':key},redirect:'error',signal:AbortSignal.timeout(5000),cache:'no-store'});
  if(!r.ok)return false;
  const p=await r.json();return p.eventId===gameEventId(id)&&p.finished===true&&Number.isSafeInteger(p.finishedAt)&&p.finishedAt>0&&p.finishedAt<=Date.now()+60000?{finishedAt:p.finishedAt}:false;
 }catch{return false}
}
async function automaticFinish(driver,body,iam){
 const key=process.env.PASSPORT_BRIDGE_KEY||'',id=eventId(body.eventId);
 if(!id||!(/^[a-f0-9]{64}$/i.test(key))||!same(body.bridgeKey,key))return failure(403,'bridge_denied');
 if(!certificateReady(id))return {ok:true,releaseOpen:false,reason:'approved_documents_or_assets_missing',processed:0};
 const game=await liveGameStatus(id);
 if(!game)return {ok:true,releaseOpen:false,reason:'game_not_finished',processed:0};
 const completed=new Date(game.finishedAt),timestamp=completed.toISOString(),openDay=isOpenDay(completed);
 const opened=await transaction(driver,async q=>{
  if(await hasRelease(q,'rehearsal-'+id))return false;
  if(await hasRelease(q,id))return true;
  await q('DECLARE $body AS Utf8; INSERT INTO certificate_release (event_id,opened_at) VALUES ('+literal(id)+',Timestamp("'+timestamp+'")); INSERT INTO inbox (recipient,message_id,body,sent_at) VALUES ("all"u,'+literal('certificate-release-'+id)+',$body,CurrentUtcTimestamp()); UPSERT INTO game_event_status (event_id,finished) VALUES ('+literal(id)+',true);',{'$body':TypedValues.text(openDay?RELEASE_MESSAGE:RELEASE_TITLE+'\nПоздравляем с завершением миссии КОД 39! Оформи именной сертификат участника интерактивной игры в своём цифровом паспорте.')});
  return true;
 });
 if(!opened)return {ok:true,releaseOpen:false,reason:'old_rehearsal_session',processed:0};
 const mail=await processCertificateMail(driver,iam);
 return {ok:true,releaseOpen:true,processed:mail.processed||0,mailStatus:mail.mailStatus||'empty'};
}
function mailKey(){return createHmac('sha256',Buffer.from(process.env.PASSPORT_SECRET,'hex')).update('certificate-mail-aes-v1').digest()}
function sealAddress(email,id,account){const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',mailKey(),iv);c.setAAD(Buffer.from(id+'\0'+account));return Buffer.concat([iv,c.update(email,'utf8'),c.final(),c.getAuthTag()]).toString('base64')}
function openAddress(value,id,account){const b=Buffer.from(value,'base64');if(b.length<29||b.length>512)throw Error('invalid_cipher');const c=createDecipheriv('aes-256-gcm',mailKey(),b.subarray(0,12));c.setAAD(Buffer.from(id+'\0'+account));c.setAuthTag(b.subarray(-16));return normalizeEmail(Buffer.concat([c.update(b.subarray(12,-16)),c.final()]).toString('utf8'))}
async function mailStatus(q,eid,aid){return native(await q('SELECT status FROM certificate_mail WHERE event_id='+eid+' AND account_id='+aid+';'))[0]?.status||'none'}
async function processCertificateMail(driver,iam,onlyAccount,explicitId){
 const id=explicitId||(onlyAccount?await transaction(driver,async q=>{const jobs=native(await q('SELECT event_id,account_id FROM certificate_mail WHERE account_id='+literal(onlyAccount)+' AND status="queued"u LIMIT 1;'));return eventId(jobs[0]?.event_id)}):await transaction(driver,async q=>{const jobs=native(await q('SELECT event_id FROM certificate_mail WHERE status="queued"u LIMIT 1;'));return eventId(jobs[0]?.event_id)}));if(!id||!certificateReady(id)||process.env.PILOT_SEND_MAIL!=='true')return {ok:true,mailStatus:'queued',processed:0};
 const eid=literal(id);
 const job=await transaction(driver,async q=>{
  await q('UPSERT INTO mail_rate_guard (guard_id,generation) VALUES ("global"u,1ul);');
  const filter=isRehearsal(id)?' AND account_id='+literal(rehearsalAccount()):onlyAccount?' AND account_id='+literal(onlyAccount):'';
  const j=native(await q('SELECT account_id,address_cipher FROM certificate_mail WHERE event_id='+eid+' AND status="queued"u'+filter+' LIMIT 1;'))[0];
  if(!j)return {mailStatus:onlyAccount?await mailStatus(q,eid,literal(onlyAccount)):'empty',processed:0};
  const daily=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P1D") LIMIT 170;'));
  const monthly=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P31D") LIMIT 1880;'));
  const recent=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("PT1S") LIMIT 1;'));
  if(daily.length>=170||monthly.length>=1880||recent.length)return {mailStatus:'queued',processed:0};
  const aid=literal(j.account_id);
  const a=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+aid+';'))[0];
  const cert=native(await q('SELECT number,status FROM certificates WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
  const f=native(await q('SELECT pdf_base64 FROM certificate_files WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
  let email='';try{email=openAddress(j.address_cipher,id,j.account_id)}catch{}
  const hash=email?createHmac('sha256',Buffer.from(process.env.PASSPORT_SECRET,'hex')).update('pilot-email\0'+email).digest('hex'):'';
  if(!a||!email||!same(hash,a.email_hmac)||cert?.status!=='issued'||!f?.pdf_base64||!(isRehearsal(id)?/^TEST-K39-[A-F0-9]{16}$/:/^K39-2026-[A-F0-9]{16}$/).test(cert.number)){
   await q('UPDATE certificate_mail SET status="failed"u,address_cipher=""u WHERE event_id='+eid+' AND account_id='+aid+';');return {mailStatus:'failed',processed:0};
  }
  await q('INSERT INTO mail_reservations (reservation_id,reserved_at,kind) VALUES ('+literal('cert-'+random())+',CurrentUtcTimestamp(),"certificate"u); UPDATE certificate_mail SET status="sending"u,address_cipher=""u WHERE event_id='+eid+' AND account_id='+aid+';');
  return {mailStatus:'sending',account:j.account_id,email,number:cert.number,pdf:f.pdf_base64};
 });
 if(!job.email)return {ok:true,...job};
 let status='unknown';
 try{
  const r=await fetch('https://postbox.cloud.yandex.net/v2/email/outbound-emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json','X-YaCloud-SubjectToken':iam},body:JSON.stringify({FromEmailAddress:'no-reply@kod-39.ru',Destination:{ToAddresses:[job.email]},Content:{Simple:{Subject:{Data:isRehearsal(id)?'КОД 39 — репетиционный PDF (недействителен)':'Твой сертификат участника КОД 39',Charset:'UTF-8'},Body:{Text:{Data:isRehearsal(id)?'Тестовый PDF во вложении. Не является официальным сертификатом.':'Поздравляем! Твой именной сертификат во вложении. Он также доступен в цифровом паспорте. Западный филиал Президентской академии.',Charset:'UTF-8'}},Attachments:[{FileName:job.number+'.pdf',RawContent:job.pdf,ContentType:'application/pdf',ContentDisposition:'ATTACHMENT',ContentTransferEncoding:'base64'}]}}})});
  status=r.ok?'accepted':(r.status>=500?'unknown':'failed');
 }catch{}
 await transaction(driver,async q=>{await q('UPDATE certificate_mail SET status='+literal(status)+' WHERE event_id='+eid+' AND account_id='+literal(job.account)+' AND status="sending"u;')});
 return {ok:true,mailStatus:status,processed:1};
}

async function operatorWork(driver,action,body,iam){
 const key=process.env.PASSPORT_OPERATOR_KEY||'';
 if(!/^[a-f0-9]{64}$/i.test(key)||!same(body.operatorKey,key))return failure(401,'operator_denied');
 if(action==='operator-mail-drain')return processCertificateMail(driver,iam);
 return transaction(driver,async q=>{
  const id=await activeEvent(q);
  const liveFinished=!!id;
  if(action==='operator-list'){
   const accounts=native(await q('SELECT account_id FROM accounts LIMIT 500;'));
   const requests=id?native(await q('SELECT account_id,number,full_name,status FROM certificates WHERE event_id='+literal(id)+' LIMIT 500;')):[];
   const finished=!!id&&liveFinished;
   const pending=id?rows(await q('SELECT account_id FROM certificate_mail WHERE event_id='+literal(id)+' AND status="queued"u LIMIT 500;')).length:0;
   return {ok:true,accounts,requests,eventId:id||null,finished:!!finished,pendingMail:pending,releaseOpen:!!id&&await hasRelease(q,id),assetsReady:isRehearsal(id)||!!certificateAssets(),issuanceEnabled:certificateReady(id),rehearsal:isRehearsal(id)};
  }
  if(action==='operator-message'){
   const msg=safeText(body.text,1000),recipient=body.recipient;
   if(body.confirm!==true||!msg||typeof recipient!=='string'||!(recipient==='all'||/^pilot-[a-f0-9]{32}$/.test(recipient)))return failure(400,'invalid_message');
   if(recipient!=='all'&&!rows(await q('SELECT account_id FROM accounts WHERE account_id='+literal(recipient)+';')).length)return failure(404,'account_missing');
   await q('DECLARE $body AS Utf8; INSERT INTO inbox (recipient,message_id,body,sent_at) VALUES ('+literal(recipient)+','+literal(random())+',$body,CurrentUtcTimestamp());',{'$body':TypedValues.text(msg)});
   return {ok:true};
  }
  if(!id)return failure(409,'event_not_configured');
  const eid=literal(id);
  if(action==='operator-release')return failure(409,'automatic_release_only');
  if(action==='operator-correct-name'){
   const name=nameValue(body.name);
   if(!name||body.confirm!=='ИСПРАВИТЬ'||typeof body.accountId!=='string'||!/^pilot-[a-f0-9]{32}$/.test(body.accountId))return failure(400,'invalid_name');
   const aid=literal(body.accountId),r=native(await q('SELECT number,status FROM certificates WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
   if(!r||r.status!=='issued')return failure(404,'certificate_missing');
   const pdf=await renderCertificate(name,r.number,isRehearsal(id),await completionDate(q,id));
   await q('DECLARE $name AS Utf8; DECLARE $pdf AS Utf8; UPDATE certificates SET full_name=$name WHERE event_id='+eid+' AND account_id='+aid+'; UPSERT INTO certificate_files (event_id,account_id,pdf_base64) VALUES ('+eid+','+aid+',$pdf);',{'$name':TypedValues.text(name),'$pdf':TypedValues.text(pdf)});
   return {ok:true};
  }
  return failure(404,'unknown_action');
 });
}
async function participantWork(q,action,body,aid,accountId){
 if(action==='inbox'){
  const personal=native(await q('SELECT message_id,body,sent_at FROM inbox WHERE recipient='+aid+' ORDER BY sent_at DESC LIMIT 100;'));
  const all=native(await q('SELECT message_id,body,sent_at FROM inbox WHERE recipient="all"u ORDER BY sent_at DESC LIMIT 100;'));
  const a=native(await q('SELECT created_at FROM accounts WHERE account_id='+aid+';'))[0];
  const links=new Set(native(await q('SELECT event_id FROM game_results WHERE account_id='+aid+' LIMIT 100;')).map(x=>x.event_id));
  const messages=[...personal,...all.filter(m=>m.message_id.startsWith('certificate-release-')?links.has(m.message_id.slice('certificate-release-'.length)):a&&new Date(m.sent_at)>=new Date(a.created_at))].sort((a,b)=>new Date(b.sent_at)-new Date(a.sent_at)).slice(0,100);
  return {ok:true,accountId,messages};
 }
 if(action==='game-link'){
  const p=proofValue(body.proof);
  if(!p||body.confirm!==true)return failure(400,'invalid_game_proof');
  const eid=literal(p.eventId),v=literal(p.voter);
  const old=native(await q('SELECT voter_hmac FROM game_links WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
  const claim=native(await q('SELECT account_id FROM voter_claims WHERE event_id='+eid+' AND voter_hmac='+v+';'))[0];
  if((old&&old.voter_hmac!==p.voter)||(claim&&claim.account_id!==accountId))return failure(409,'game_already_linked');
  const prior=await eventData(q,aid,p.eventId),previous=prior?jsonValue(prior.result):null;
  const merged=new Map((previous?.votes||[]).map(x=>[x.round,x.choice]));
  for(const x of p.votes)merged.set(x.round,x.choice);
  const votes=[...merged].map(([round,choice])=>({round,choice})).sort((a,b)=>a.round-b.round);
  await q('DECLARE $result AS Utf8; UPSERT INTO game_links (event_id,account_id,voter_hmac,linked_at) VALUES ('+eid+','+aid+','+v+',CurrentUtcTimestamp()); UPSERT INTO voter_claims (event_id,voter_hmac,account_id) VALUES ('+eid+','+v+','+aid+'); UPSERT INTO game_results (event_id,account_id,result,updated_at) VALUES ('+eid+','+aid+',CAST($result AS JsonDocument),CurrentUtcTimestamp());',{'$result':TypedValues.text(JSON.stringify({votes,finished:p.finished||!!previous?.finished}))});
  if(p.finished)await q('UPSERT INTO game_event_status (event_id,finished) VALUES ('+eid+',true);');
  return {ok:true,accountId,votes};
 }
 if(action==='game-progress'){
  const data=native(await q('SELECT event_id,result FROM game_results WHERE account_id='+aid+' LIMIT 20;')).map(r=>({eventId:r.event_id,...jsonValue(r.result)}));
  return {ok:true,accountId,events:data};
 }
 const events=native(await q('SELECT event_id FROM game_results WHERE account_id='+aid+' LIMIT 100;')).map(x=>x.event_id);
 const released=native(await q('SELECT event_id FROM certificate_release ORDER BY opened_at DESC LIMIT 100;')).map(x=>eventId(x.event_id)).find(x=>x&&events.includes(x));
 const id=released||await activeEvent(q);
 if(!id)return action==='certificate-get'?{ok:true,accountId,released:false,available:false,certificate:null}:failure(409,'event_not_configured');
 if(isRehearsal(id)&&accountId!==rehearsalAccount())return action==='certificate-get'?{ok:true,accountId,released:false,available:false,certificate:null}:failure(403,'rehearsal_account_required');
 const eid=literal(id);
 const cert=native(await q('SELECT number,full_name,status FROM certificates WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
 if(action==='certificate-get'){
  const linked=await eventData(q,aid,gameEventId(id));
  const released=await hasRelease(q,id);
  const available=!!linked&&released&&certificateReady(id);
  return {ok:true,accountId,released,available,certificate:cert||null,mailStatus:cert?await mailStatus(q,eid,aid):'none'};
 }
 if(action==='certificate-download'){
  if(!cert||cert.status!=='issued')return failure(404,'certificate_missing');
  const file=native(await q('SELECT pdf_base64 FROM certificate_files WHERE event_id='+eid+' AND account_id='+aid+';'))[0];
  return file?{ok:true,accountId,number:cert.number,pdf:file.pdf_base64}:failure(404,'certificate_missing');
 }
 if(action==='certificate-mail-request'){
  const policy=policyInfo(),email=normalizeEmail(body.deliveryEmail);
  if(!certificateReady(id)||body.acceptEmail!==true||body.consentVersion!==policy.version||!email||cert?.status!=='issued')return failure(400,'mail_consent_required');
  const a=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+aid+';'))[0];
  const hash=createHmac('sha256',Buffer.from(process.env.PASSPORT_SECRET,'hex')).update('pilot-email\0'+email).digest('hex');
  if(!a||!same(hash,a.email_hmac))return failure(403,'mail_address_mismatch');
  const old=await mailStatus(q,eid,aid);
  if(!['none','cancelled'].includes(old))return {ok:true,accountId,mailStatus:old};
  await q('DECLARE $cipher AS Utf8; UPSERT INTO certificate_mail (event_id,account_id,address_cipher,status,requested_at) VALUES ('+eid+','+aid+',$cipher,"queued"u,CurrentUtcTimestamp());',{'$cipher':TypedValues.text(sealAddress(email,id,accountId))});
  await writeReceipt(q,aid,'certificate-email',policy.version);
  return {ok:true,accountId,mailStatus:'queued'};
 }
 if(action==='certificate-mail-cancel'){
  await q('UPDATE certificate_mail SET status="cancelled"u,address_cipher=""u WHERE event_id='+eid+' AND account_id='+aid+' AND status="queued"u;');
  return {ok:true,accountId,mailStatus:await mailStatus(q,eid,aid)};
 }
 if(action==='certificate-issue'){
  if(cert)return {ok:true,accountId,certificate:cert};
  const policy=policyInfo(),name=nameValue(body.name);
  if(!name||body.confirmName!==true||body.acceptCertificate!==true||body.consentVersion!==policy.version)return failure(400,'invalid_name');
  if(!certificateReady(id)||!await hasRelease(q,id)||!await eventData(q,aid,gameEventId(id)))return failure(409,'certificate_not_ready');
  let delivery='';
  if(body.acceptEmail===true){
   delivery=normalizeEmail(body.deliveryEmail);
   const account=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+aid+';'))[0];
   const hash=delivery?createHmac('sha256',Buffer.from(process.env.PASSPORT_SECRET,'hex')).update('pilot-email\0'+delivery).digest('hex'):'';
   if(!account||!delivery||!same(hash,account.email_hmac))return failure(403,'mail_address_mismatch');
  }
  const number=(isRehearsal(id)?'TEST-K39-':'K39-2026-')+randomBytes(8).toString('hex').toUpperCase(),pdf=await renderCertificate(name,number,isRehearsal(id),await completionDate(q,id));
  await q('DECLARE $name AS Utf8; DECLARE $pdf AS Utf8; INSERT INTO certificates (event_id,account_id,number,full_name,status,created_at) VALUES ('+eid+','+aid+','+literal(number)+',$name,"issued"u,CurrentUtcTimestamp()); INSERT INTO certificate_files (event_id,account_id,pdf_base64) VALUES ('+eid+','+aid+',$pdf);',{'$name':TypedValues.text(name),'$pdf':TypedValues.text(pdf)});
  await writeReceipt(q,aid,'certificate',policy.version);
  if(delivery){
   await q('DECLARE $cipher AS Utf8; UPSERT INTO certificate_mail (event_id,account_id,address_cipher,status,requested_at) VALUES ('+eid+','+aid+',$cipher,"queued"u,CurrentUtcTimestamp());',{'$cipher':TypedValues.text(sealAddress(delivery,id,accountId))});
   await writeReceipt(q,aid,'certificate-email',policy.version);
  }
  return {ok:true,accountId,certificate:{number,full_name:name,status:'issued'},mailStatus:delivery?'queued':'none'};
 }
 return failure(404,'unknown_action');
}

const coreHandler=async(event,context,browserEmail)=>{
 let driver,stage='configuration';
 try{
  const input=typeof event==='string'?JSON.parse(event):event||{};
  const body=typeof input.body==='string'?JSON.parse(input.body):input;
  const action=body.action||'health';
  if(!['health','request-code','verify-code','guest-login','bridge-finish','bridge-drain',...participantActions,...operatorActions].includes(action))return response(404,{ok:false,error:'unknown_action'});
  if(action==='health')return response(200,{ok:true,version:'15',registration:policyInfo().publicRegistration,documents:policyInfo().approved,assets:!!certificateAssets(),issuance:process.env.CERTIFICATE_ISSUANCE_ENABLED==='true',mailEnabled:process.env.PILOT_SEND_MAIL==='true'});
  const email=normalizeEmail(browserEmail===undefined?process.env.PILOT_EMAIL:browserEmail),secret=process.env.PASSPORT_SECRET||'',iam=context?.token?.access_token;
  if(process.env.PILOT_ENABLED!=='true'||!iam||!process.env.YDB_ENDPOINT||!process.env.YDB_DATABASE||(['request-code','verify-code'].includes(action)&&!email)||!/^[a-f0-9]{64}$/i.test(secret))return response(503,{ok:false,error:'pilot_not_configured'});
  const mac=(type,v)=>createHmac('sha256',Buffer.from(secret,'hex')).update(type+'\0'+v).digest('hex');
  const emailKey=mac('pilot-email',email),eh=literal(emailKey),accountId='pilot-'+mac('account',email).slice(0,32),aid=literal(accountId);
  stage='database';
  driver=new Driver({endpoint:process.env.YDB_ENDPOINT,database:process.env.YDB_DATABASE,authService:new TokenAuthService(iam)});
  if(!await driver.ready(8000))throw Error('database connection');
  if(action==='bridge-finish'||action==='bridge-drain'){
   if(!same(body.bridgeKey,process.env.PASSPORT_BRIDGE_KEY||'')||!(/^[a-f0-9]{64}$/i.test(body.bridgeKey||'')))return response(403,{ok:false,error:'bridge_denied'});
   const r=action==='bridge-finish'?await automaticFinish(driver,body,iam):await processCertificateMail(driver,iam);
   return r.ok?response(200,r):response(r.status,{ok:false,error:r.error});
  }
  if(operatorActions.includes(action)){
   const r=await operatorWork(driver,action,body,iam);
   return r.ok?response(200,r):response(r.status,{ok:false,error:r.error});
  }
  if(action==='guest-login'){
   const policy=policyInfo(),p=proofValue(body.proof);
   if(!policy.publicRegistration||body.acceptLogin!==true||body.adult!==true||body.consentVersion!==policy.version||!p||!p.finished)return response(403,{ok:false,error:'guest_access_denied'});
   const voterKey=p.eventId+'\0'+p.voter,guestId='pilot-'+mac('guest-account',voterKey).slice(0,32),guestHash=mac('guest-no-email',voterKey),aid=literal(guestId),token=random();
   const result=await transaction(driver,async q=>{
    const claim=native(await q('SELECT account_id FROM voter_claims WHERE event_id='+literal(p.eventId)+' AND voter_hmac='+literal(p.voter)+';'))[0];
    if(claim&&claim.account_id!==guestId)return failure(409,'existing_email_login');
    const old=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+aid+';'))[0];
    if(old&&old.email_hmac!==guestHash)return failure(409,'existing_email_login');
    if(!old)await q('INSERT INTO accounts (account_id,email_hmac,consent_version,consent_at,created_at) VALUES ('+aid+','+literal(guestHash)+','+literal(policy.version)+',CurrentUtcTimestamp(),CurrentUtcTimestamp());');
    const result=await participantWork(q,'game-link',{proof:body.proof,confirm:true},aid,guestId);
    if(!result.ok)throw Error('guest_link_failed');
    await writeReceipt(q,aid,'login',policy.version);
    await q('INSERT INTO account_sessions (token_hmac,account_id,expires_at) VALUES ('+literal(mac('session',token))+','+aid+',CurrentUtcTimestamp()+Interval("P30D"));');
    return {ok:true};
   });
   return result.ok?response(200,{ok:true,accountId:guestId,sessionToken:token,expiresSeconds:2592000}):response(result.status,{ok:false,error:result.error});
  }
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
    if(rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("PT1S") LIMIT 1;')).length)return failure(429,'retry_later');
    // Each address has its own cooldown and a rolling reservation cap, without changing global quotas.
    const kind=literal('otp-'+emailKey);
    const recipient=rows(await q('SELECT reservation_id FROM mail_reservations VIEW by_time WHERE reserved_at>CurrentUtcTimestamp()-Interval("P1D") AND kind='+kind+' LIMIT 10;'));
    if(recipient.length>=10)return failure(429,'recipient_budget');
    const ipKey=body.publicIp?literal(mac('mail-ip',body.publicIp)):null;
    if(ipKey){
     const ipRecent=rows(await q('SELECT reservation_id FROM mail_ip_reservations WHERE ip_hmac='+ipKey+' AND reserved_at>CurrentUtcTimestamp()-Interval("P1D") LIMIT 80;'));
     if(ipRecent.length>=80)return failure(429,'ip_budget');
     const burst=rows(await q('SELECT reservation_id FROM mail_ip_reservations WHERE ip_hmac='+ipKey+' AND reserved_at>CurrentUtcTimestamp()-Interval("PT1M") LIMIT 15;'));
     if(burst.length>=15)return failure(429,'ip_budget');
    }
    const cooldown=rows(await q('SELECT email_hmac FROM otp_challenges WHERE email_hmac='+eh+' AND sent_at>CurrentUtcTimestamp()-Interval("PT60S");'));
    if(cooldown.length)return failure(429,'retry_later');
    await q('INSERT INTO mail_reservations (reservation_id,reserved_at,kind) VALUES ('+rid+',CurrentUtcTimestamp(),'+kind+'); UPSERT INTO otp_challenges (email_hmac,challenge,code_hmac,attempts,sent_at,expires_at) VALUES ('+eh+','+ch+','+oh+',0u,CurrentUtcTimestamp(),CurrentUtcTimestamp()+Interval("PT10M"));');
    if(ipKey)await q('INSERT INTO mail_ip_reservations (ip_hmac,reservation_id,reserved_at) VALUES ('+ipKey+','+rid+',CurrentUtcTimestamp());');
    return {ok:true};
   });
   if(!reserved.ok)return response(reserved.status,{ok:false,error:reserved.error});
   stage='postbox';
   const r=await fetch('https://postbox.cloud.yandex.net/v2/email/outbound-emails',{method:'POST',redirect:'error',signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json','X-YaCloud-SubjectToken':iam},body:JSON.stringify({FromEmailAddress:'no-reply@kod-39.ru',Destination:{ToAddresses:[email]},Content:{Simple:{Subject:{Data:'Твой код доступа в КОД 39',Charset:'UTF-8'},Body:{Text:{Data:'Привет! Твой код входа: '+code+'. Он действует 10 минут. Никому его не сообщай. Кот-бот КОД 39.',Charset:'UTF-8'}}}}})});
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
    const existing=native(await q('SELECT account_id FROM email_claims WHERE email_hmac='+eh+';'))[0];
    let account=existing?.account_id||accountId;
    if(body.attachEmail===true){
     if(!/^[a-f0-9]{64}$/.test(body.sessionToken||''))return failure(401,'login_required');
     const own=native(await q('SELECT account_id FROM account_sessions WHERE token_hmac='+literal(mac('session',body.sessionToken))+' AND expires_at>CurrentUtcTimestamp();'))[0];
     if(!own||!/^pilot-[a-f0-9]{32}$/.test(own.account_id))return failure(401,'login_required');
     const ownAccount=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+literal(own.account_id)+';'))[0];
     if(!ownAccount)return failure(401,'login_required');
     const prior=native(await q('SELECT account_id FROM email_claims WHERE email_hmac='+literal(ownAccount.email_hmac)+';'))[0];
     if(prior&&ownAccount.email_hmac!==emailKey||existing&&existing.account_id!==own.account_id)return failure(409,'email_in_use');
     account=own.account_id;
     if(!existing)await q('UPDATE accounts SET email_hmac='+eh+' WHERE account_id='+literal(account)+'; INSERT INTO email_claims (email_hmac,account_id) VALUES ('+eh+','+literal(account)+');');
    }else if(!existing)await q('INSERT INTO accounts (account_id,email_hmac,consent_version,consent_at,created_at) VALUES ('+literal(account)+','+eh+',"private-pilot"u,CurrentUtcTimestamp(),CurrentUtcTimestamp()); INSERT INTO email_claims (email_hmac,account_id) VALUES ('+eh+','+literal(account)+');');
    const aid=literal(account);
    if(body.loginConsentVersion&&body.loginConsentVersion===policyInfo().version&&policyInfo().approved){
     await q('UPDATE accounts SET consent_version='+literal(body.loginConsentVersion)+',consent_at=CurrentUtcTimestamp() WHERE account_id='+aid+';');
     await writeReceipt(q,aid,'login',body.loginConsentVersion);
    }
    await q('DELETE FROM otp_challenges WHERE email_hmac='+eh+'; INSERT INTO account_sessions (token_hmac,account_id,expires_at) VALUES ('+sh+','+aid+',CurrentUtcTimestamp()+Interval("P30D"));');
    return {ok:true,accountId:account};
   });
   if(!verified.ok)return response(verified.status,{ok:false,error:verified.error});
   return response(200,{ok:true,accountId:verified.accountId,sessionToken,expiresSeconds:2592000});
  }
  if(typeof body.sessionToken!=='string'||!/^[a-f0-9]{64}$/.test(body.sessionToken))return response(401,{ok:false,error:'login_required'});
  const sh=literal(mac('session',body.sessionToken));
  stage='session';
  const result=await transaction(driver,async q=>{
   const where='token_hmac='+sh+' AND expires_at>CurrentUtcTimestamp()';
   const sessionData=await q('SELECT account_id FROM account_sessions WHERE '+where+';');
   if(rows(sessionData).length!==1)return failure(401,'login_required');
   const sessionAccount=TypedData.createNativeObjects(sessionData.resultSets[0])[0].account_id;
   if(typeof sessionAccount!=='string'||!/^pilot-[a-f0-9]{32}$/.test(sessionAccount))return failure(401,'login_required');
   const aid=literal(sessionAccount);
   const accountId=sessionAccount;
   if(!['me','logout','profile-get','profile-save','profile-clear'].includes(action))return participantWork(q,action,body,aid,accountId);
   if(action==='logout')await q('DELETE FROM account_sessions WHERE '+where+';');
   if(action==='profile-save'){
    const profile=validateProfile(body.profile);
    if(!profile)return failure(400,'invalid_profile');
    await q('DECLARE $document AS Utf8; UPSERT INTO profiles (account_id,profile,updated_at) VALUES ('+aid+',CAST($document AS JsonDocument),CurrentUtcTimestamp());',{'$document':TypedValues.text(JSON.stringify(profile))});
    return {ok:true,accountId,profile};
   }
   if(action==='profile-clear'){
    await q('DELETE FROM profiles WHERE account_id='+aid+';');
    return {ok:true,accountId,profile:validateProfile({})};
   }
   if(action==='profile-get'){
    const data=await q('SELECT profile FROM profiles WHERE account_id='+aid+';');
    if(!rows(data).length)return {ok:true,accountId,profile:validateProfile({})};
    let raw=TypedData.createNativeObjects(data.resultSets[0])[0].profile;
    if(typeof raw==='string')raw=JSON.parse(raw);
    const profile=validateProfile(raw);
    if(!profile)throw Error('profile_decode_failed');
    return {ok:true,accountId,profile};
   }
   if(action==='me'){const a=native(await q('SELECT email_hmac FROM accounts WHERE account_id='+aid+';'))[0];const linked=a&&native(await q('SELECT account_id FROM email_claims WHERE email_hmac='+literal(a.email_hmac)+';'))[0];return {ok:true,accountId,emailVerified:linked?.account_id===accountId};}
   return {ok:true,accountId};
  });
  if(result.ok&&['certificate-mail-request','certificate-issue'].includes(action)&&result.mailStatus==='queued'){
   try{const sent=await processCertificateMail(driver,iam,result.accountId);result.mailStatus=sent.mailStatus}catch{result.mailStatus='queued'}
  }
  return result.ok?response(200,{ok:true,accountId:result.accountId,mode:action==='logout'?'logged_out':'authenticated',...result}):response(result.status,{ok:false,error:result.error});
 }catch(e){return response(503,{ok:false,stage,errorType:e.name||'Error',errorCode:typeof e.code==='number'?e.code:null});}
 finally{if(driver)try{await driver.destroy()}catch{}}
};


const browserHtml="<!doctype html><html lang=\"ru\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><meta name=\"robots\" content=\"noindex,nofollow\"><meta name=\"referrer\" content=\"no-referrer\"><title>КОД 39 · Мой паспорт</title><style nonce=\"__NONCE__\">*{box-sizing:border-box}body{margin:0;background:#171f29;color:#fff;font:16px system-ui,-apple-system,sans-serif;min-height:100vh;display:grid;place-items:center;padding:24px}main{width:min(100%,620px);padding:36px 28px;background:#242d3d;border:1px solid #ffffff20;border-radius:28px;box-shadow:0 20px 70px #0005}small{color:#c4cbd7;letter-spacing:.08em}h1{font-size:38px;letter-spacing:-.05em;margin:20px 0 8px}p{line-height:1.55;color:#d4d9e3}label{display:block;margin:16px 0 5px}input,button{width:100%;font:inherit;border-radius:12px;padding:14px;border:1px solid #ffffff30;color:#fff;background:#171f29}button{margin-top:16px;background:#ca0f3e;border:0;font-weight:650;cursor:pointer}button:disabled{opacity:.5}#status{min-height:24px}a{color:#fff}textarea,select{width:100%;font:inherit;border:1px solid #ffffff30;color:#fff;background:#171f29;border-radius:12px;padding:12px}textarea{resize:vertical;min-height:90px}button.secondary{background:#ffffff12;border:1px solid #ffffff30}h2{font-size:23px;margin-top:24px}.pill{display:inline-block;background:#293e36;color:#b9f4ce;border-radius:20px;padding:8px 12px;font-size:13px}.section{border-top:1px solid #ffffff20;margin-top:24px;padding-top:12px}.muted{font-size:13px;color:#c4cbd7}.grid{display:grid;grid-template-columns:1fr 1fr;gap:12px}input[type=checkbox]{width:auto;margin-right:8px}input:focus{outline:2px solid #ef6632}#code{letter-spacing:.4em;font-size:26px;text-align:center}</style></head><body><main><small>ПРЕЗИДЕНТСКАЯ АКАДЕМИЯ · КАЛИНИНГРАД</small><h1>Мой паспорт</h1><p>КОД 39 · Личный кабинет · V15.2</p><p class=\"muted\" id=\"privacy-note\">Для входа используется необходимая cookie сессии до 30 дней. Рекламные cookies в кабинете не используются. Участие в игре доступно без регистрации. <a href=\"https://game.kod-39.ru/play\">Играть без кабинета</a>.</p><div id=\"view\"><p>Загружаем личный кабинет…</p></div><noscript>Для работы кабинета необходимо включить JavaScript.</noscript><p id=\"status\" role=\"status\" aria-live=\"polite\"></p><a href=\"https://kod-39.ru/public/\">Вернуться на сайт</a></main><script nonce=\"__NONCE__\">(()=>{'use strict';const view=document.querySelector('#view'),status=document.querySelector('#status');let key='',email='',challenge='',challengeProof='',attachEmail=false,verifiedEmail=false;const maintenance=new URLSearchParams(location.search).get('maintenance')==='1';const gameProof=new URLSearchParams(location.hash.slice(1)).get('game')||'';if(gameProof)history.replaceState(null,'',location.pathname+location.search);const policy=__POLICY__;const link=(text,url)=>{const a=document.createElement('a');a.textContent=text;a.href=url;a.rel='noopener noreferrer';a.target='_blank';return a};if(policy.rehearsal){const p=document.querySelector('#privacy-note');p.append(' · Режим репетиции. Используйте вымышленные ФИО. Официальная выдача закрыта.')}if(policy.approved){const p=document.querySelector('#privacy-note');p.append(' · ',link('Политика обработки данных',policy.policy))}const msg=t=>status.textContent=t;async function api(action,data={}){const res=await fetch('/api',{method:'POST',credentials:'same-origin',cache:'no-store',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,...data})});const j=await res.json();if(!res.ok){const messages={login_required:'Войди в кабинет.',invalid_or_expired:'Код неверный или истёк.',retry_later:'Повтори через минуту.',pilot_daily_budget:'Дневной лимит теста исчерпан.',daily_budget:'Дневной лимит исчерпан.',recipient_budget:'Лимит отправки на этот адрес исчерпан.',ip_budget:'Слишком много запросов с этой сети. Повторите позже.',login_consent_required:'Для регистрации нужно отдельное согласие и подтверждение возраста.',invalid_email:'Проверьте электронную почту.',public_ip_unavailable:'Регистрация временно недоступна.',monthly_budget:'Лимит отправки исчерпан.',pilot_access_denied:'Доступ закрыт.',guest_access_denied:'Вход по участию пока недоступен. Открой завершённую игру на своём устройстве.',existing_email_login:'Участие уже связано с кабинетом. Войди по подтверждённой почте.',email_in_use:'Почта уже связана с другим кабинетом. Используй другой собственный адрес или скачай PDF без почты.',approved_documents_or_assets_missing:'Оформление откроется после утверждения документов.',challenge_required:'Начни вход заново и запроси новый код.',mail_disabled:'Отправка пока отключена.',invalid_profile:'Проверь длину полей и год поступления.',invalid_game_proof:'Подтверждение игры отсутствует или устарело.',game_already_linked:'Участие уже привязано к другому кабинету или устройству.',certificate_not_ready:'Выдача сертификатов пока закрыта.',event_not_finished:'Игра не завершена.',event_not_configured:'Сессия мероприятия не назначена.',operator_denied:'Нет доступа оператора.',invalid_name:'Проверь ФИО и подтверждения.',invalid_message:'Проверь сообщение и получателя.',mail_consent_required:'Подтвердите отправку сертификата.',mail_address_mismatch:'Введите именно почту, с которой вы вошли в кабинет.'};throw Error(messages[j.error]||'Запрос не выполнен. Повтори позже.')}return j}function login(attach=false){attachEmail=attach;\n if(!policy.publicRegistration&&!maintenance){view.innerHTML='<h2>Личный кабинет пока закрыт</h2><p>Голосование доступно без регистрации. После открытия оформления вернитесь к игре на том же устройстве.</p><a href=\"https://game.kod-39.ru/play\">Перейти к игре</a>';return}\n view.innerHTML='<form id=\"login-form\"><label for=\"email\">Электронная почта</label><input id=\"email\" type=\"email\" maxlength=\"254\" autocomplete=\"email\" required><div id=\"login-extra\"></div><button>Получить код</button></form>';\n const extra=view.querySelector('#login-extra');\n if(policy.publicRegistration){\n  extra.innerHTML='<p class=\"muted\">Регистрация добровольна. Кабинет самостоятельно оформляют участники от '+policy.minimumAge+' лет согласно установленному оператором порядку. Голосовать без кабинета могут все.</p><div id=\"login-consent-link\"></div><label><input type=\"checkbox\" id=\"accept-login\" required> Даю отдельное согласие на обработку данных для входа и кабинета</label><label><input type=\"checkbox\" id=\"adult\" required> Мне исполнилось '+policy.minimumAge+' лет</label>';\n  extra.querySelector('#login-consent-link').append(link('Прочитать текст согласия',policy.login));\n }else extra.innerHTML='<label for=\"key\">Служебный ключ</label><input id=\"key\" type=\"password\" maxlength=\"64\" autocomplete=\"off\" required>';\n if(gameProof&&policy.publicRegistration&&!attach){\n  const guest=document.createElement('section');guest.className='section';\n  guest.innerHTML='<h2>Получить сертификат без письма</h2><p>Участие подтверждено защищённой ссылкой из игры. Почту можно привязать позднее.</p><div id=\"guest-consent-link\"></div><label><input type=\"checkbox\" id=\"guest-consent\"> Даю отдельное согласие на обработку данных для кабинета</label><label><input type=\"checkbox\" id=\"guest-adult\"> Мне исполнилось '+policy.minimumAge+' лет</label><button id=\"guest-login\" disabled>Открыть мой паспорт</button><p class=\"muted\">Сохрани доступ в этом браузере. Для входа с другого устройства привяжи почту.</p>';\n  view.prepend(guest);guest.querySelector('#guest-consent-link').append(link('Текст согласия',policy.login));\n  const b=guest.querySelector('#guest-login'),c=guest.querySelector('#guest-consent'),a=guest.querySelector('#guest-adult');\n  c.onchange=a.onchange=()=>b.disabled=!(a.checked&&c.checked);\n  b.onclick=async()=>{b.disabled=true;try{await api('guest-login',{proof:gameProof,acceptLogin:c.checked,adult:a.checked,consentVersion:policy.version});await account();msg('Участие подтверждено.')}catch(e){msg(e.message);b.disabled=false}};\n }\n if(attach){const back=document.createElement('button');back.className='secondary';back.textContent='Вернуться в кабинет';back.onclick=()=>account().catch(e=>msg(e.message));view.append(back)}\n view.querySelector('#login-form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;email=view.querySelector('#email').value;key=extra.querySelector('#key')?.value||'';try{const r=await api('request-code',{email,pilotKey:key,attachEmail,acceptLogin:extra.querySelector('#accept-login')?.checked===true,adult:extra.querySelector('#adult')?.checked===true,consentVersion:policy.version});challenge=r.challenge;challengeProof=r.challengeProof;key='';verify();msg('Код отправлен. Действует 10 минут.')}catch(err){msg(err.message);b.disabled=false}}\n}function verify(){view.innerHTML='<form><label for=\"code\">Шесть цифр из письма</label><input id=\"code\" inputmode=\"numeric\" autocomplete=\"one-time-code\" pattern=\"[0-9]{6}\" maxlength=\"6\" required><button>Войти</button></form><button id=\"back\" type=\"button\">Назад</button>';view.querySelector('#back').onclick=()=>{key=email=challenge=challengeProof='';msg('');login(attachEmail)};view.querySelector('form').onsubmit=async e=>{e.preventDefault();const b=e.target.querySelector('button');b.disabled=true;try{await api('verify-code',{email,challenge,challengeProof,attachEmail,code:view.querySelector('#code').value});attachEmail=false;key=challenge=challengeProof='';try{await account();msg('Вход выполнен.')}catch(err){login();msg('Код принят, но браузер не сохранил сессию. Сообщи об этой ошибке.')}}catch(err){msg(err.message);b.disabled=false}}}async function account(){const me=await api('me');verifiedEmail=me.emailVerified===true;view.innerHTML='<span class=\"pill\">Вход выполнен</span><h2>Мой профиль</h2><p class=\"muted\">Заполняй только свои данные. Все поля необязательны. Не указывай чувствительную информацию.</p><form id=\"profile\"><label for=\"p-name\">Имя или псевдоним</label><input id=\"p-name\" maxlength=\"60\" autocomplete=\"given-name\"><div class=\"grid\"><div><label for=\"p-role\">Категория</label><select id=\"p-role\"><option value=\"\">Не выбрано</option><option>Школьник</option><option>Студент колледжа</option><option>Родитель</option><option>Другое</option></select></div><div><label for=\"p-year\">Год поступления</label><input id=\"p-year\" maxlength=\"4\" inputmode=\"numeric\" pattern=\"[0-9]{4}\"></div></div><label for=\"p-region\">Город или регион</label><input id=\"p-region\" maxlength=\"80\"><label for=\"p-notes\">Личные заметки</label><textarea id=\"p-notes\" maxlength=\"500\"></textarea><button type=\"submit\">Сохранить профиль</button></form><button class=\"secondary\" id=\"clear\">Очистить профиль</button><section class=\"section\"><h2>Сообщения Академии</h2><div id=\"messages\">Загрузка…</div><button class=\"secondary\" id=\"refresh-messages\">Обновить сообщения</button></section><section class=\"section\"><h2>Моя миссия</h2><div id=\"progress\">Загрузка…</div><button id=\"game-link\">Связать участие</button><a href=\"https://game.kod-39.ru/play\">Перейти к игре</a></section><section class=\"section\" id=\"certificate-section\" hidden><h2>Именной сертификат</h2><div id=\"cert\"></div></section><section class=\"section\"><h2>Абитуриенты ВКонтакте</h2><a href=\"https://vk.ru/abiturientzf\">Открыть сообщество</a></section><button class=\"secondary\" id=\"logout\">Выйти</button>';\n const fields=['name','role','year','region','notes'],form=view.querySelector('#profile'),save=form.querySelector('button'),clear=view.querySelector('#clear');\n if(!verifiedEmail){const attach=document.createElement('button');attach.className='secondary';attach.textContent='Привязать почту для восстановления доступа и отправки PDF';attach.onclick=()=>login(true);view.prepend(attach)}\n save.disabled=true;clear.disabled=true;\n const apply=p=>fields.forEach(k=>{view.querySelector('#p-'+k).value=p[k]||''});\n view.querySelector('#logout').onclick=async()=>{try{await api('logout');email='';verifiedEmail=false;login();msg('Вы вышли из кабинета.')}catch(e){msg(e.message)}};\n setTimeout(async()=>{try{const r=await api('profile-get');apply(r.profile);save.disabled=false;clear.disabled=false}catch(e){msg('Профиль не загружен. Скачивание сертификата остаётся доступным.')}},8000+Math.random()*20000);\n form.onsubmit=async e=>{e.preventDefault();save.disabled=true;try{const profile=Object.fromEntries(fields.map(k=>[k,view.querySelector('#p-'+k).value]));const r=await api('profile-save',{profile});apply(r.profile);msg('Профиль сохранён в базе данных.')}catch(e){msg(e.message)}finally{save.disabled=false}};\n clear.onclick=async()=>{if(!confirm('Удалить данные профиля? Аккаунт останется.'))return;clear.disabled=true;try{const r=await api('profile-clear');apply(r.profile);msg('Профиль очищен.')}catch(e){msg(e.message)}finally{clear.disabled=false}};\n\n const run=fn=>async()=>{try{await fn()}catch(e){msg(e.message)}};\n const download=(r,sample)=>{const bytes=Uint8Array.from(atob(r.pdf),x=>x.charCodeAt(0)),url=URL.createObjectURL(new Blob([bytes],{type:'application/pdf'})),a=document.createElement('a');a.href=url;a.download=sample?'kod39-obrazec.pdf':r.number+'.pdf';a.click();setTimeout(()=>URL.revokeObjectURL(url),2000)};\n async function messages(){const r=await api('inbox'),box=view.querySelector('#messages');box.replaceChildren();if(!r.messages.length)box.textContent='Пока нет сообщений';for(const m of r.messages){const p=document.createElement('p');p.textContent=m.body;const d=document.createElement('small');d.textContent=new Date(m.sent_at).toLocaleString('ru-RU');box.append(d,p);if(m.message_id.startsWith('certificate-release-')){const b=document.createElement('button');b.textContent='Получить сертификат';b.onclick=run(async()=>{await certificate();const s=view.querySelector('#certificate-section');if(!s.hidden)s.scrollIntoView({behavior:'smooth'});else msg('Выдача пока закрыта.')});box.append(b)}}}\n async function progress(){const r=await api('game-progress'),box=view.querySelector('#progress');box.replaceChildren();if(!r.events.length)box.textContent='Подтверждённых решений пока нет.';for(const e of r.events){const p=document.createElement('p');p.textContent='Подтверждённые решения: '+e.votes.length+' из 4'+(e.finished?' · игра завершена':'');box.append(p);for(const v of e.votes){const line=document.createElement('p');line.className='muted';line.textContent='Раунд '+(v.round+1)+' · вариант '+(v.choice+1);box.append(line)}}}\n async function certificate(){const r=await api('certificate-get'),box=view.querySelector('#cert'),section=view.querySelector('#certificate-section');section.hidden=!(r.released||r.certificate);box.replaceChildren();if(section.hidden){if(gameProof){section.hidden=false;box.textContent='Сертификаты появятся здесь после открытия автоматической выдачи.';const refresh=document.createElement('button');refresh.className='secondary';refresh.textContent='Обновить статус';refresh.onclick=run(certificate);box.append(refresh)}return}if(r.certificate){const p=document.createElement('p');p.textContent=r.certificate.full_name+' · '+r.certificate.number;box.append(p);const b=document.createElement('button');b.textContent='Скачать сертификат PDF';b.onclick=run(async()=>download(await api('certificate-download'),false));box.append(b);\n const status=document.createElement('p');status.className='muted';\n const states={queued:'PDF в очереди на отправку. Скачивание уже доступно.',sending:'Письмо передаётся сервису.',accepted:'Письмо принято почтовым сервисом. Проверьте входящие и спам.',unknown:'Доставка не подтверждена. Скачайте PDF или обратитесь к оператору.',failed:'Письмо не отправлено. Скачайте PDF или обратитесь к оператору.'};\n if(states[r.mailStatus]){status.textContent=states[r.mailStatus];box.append(status)}\n if(r.mailStatus==='queued'){const cancel=document.createElement('button');cancel.className='secondary';cancel.textContent='Отменить отправку на почту';cancel.onclick=run(async()=>{await api('certificate-mail-cancel');await certificate()});box.append(cancel)}\n if(['none','cancelled'].includes(r.mailStatus)&&!verifiedEmail){const b=document.createElement('button');b.className='secondary';b.textContent='Привязать почту для отправки PDF';b.onclick=()=>login(true);box.append(b)}\n if(['none','cancelled'].includes(r.mailStatus)&&verifiedEmail){\n  const form=document.createElement('form');form.innerHTML='<h3>Отправить копию на почту (необязательно)</h3><label for=\"delivery-email\">Подтверждённая почта вашего аккаунта</label><input id=\"delivery-email\" type=\"email\" autocomplete=\"email\" required><label><input id=\"email-ok\" type=\"checkbox\" required> Прошу отправить PDF на мою почту и согласен на обработку адреса для этой отправки</label><div id=\"email-policy\"></div><button>Отправить PDF на почту</button>';\n  if(policy.rehearsal)form.querySelector('#email-policy').textContent='Тестовая отправка только на ваш подтверждённый адрес.';else form.querySelector('#email-policy').append(link('Условия обработки данных для сертификата',policy.certificate));\n  form.querySelector('#delivery-email').value=email||'';form.onsubmit=async e=>{e.preventDefault();const button=form.querySelector('button');button.disabled=true;try{await api('certificate-mail-request',{deliveryEmail:form.querySelector('#delivery-email').value,acceptEmail:form.querySelector('#email-ok').checked,consentVersion:policy.version});await certificate()}catch(e){msg(e.message);button.disabled=false}};\n  box.append(form)\n }\n return}if(!r.available){box.textContent='Выдача открыта. Откройте игру на том устройстве, с которого голосовали, и нажмите «Получить сертификат».';const a=link('Перейти к игре','https://game.kod-39.ru/play');box.append(document.createElement('br'),a);return}const p=document.createElement('p');p.textContent=policy.rehearsal?'Репетиция: укажите вымышленные ФИО для проверки именного PDF. Документ недействителен.':'Укажите настоящие фамилию и имя, отчество — при наличии. Эти данные будут указаны в именном сертификате.';box.append(p);const form=document.createElement('form');form.innerHTML='<label for=\"cert-name\">Фамилия, имя, отчество (при наличии)</label><input id=\"cert-name\" maxlength=\"150\" autocomplete=\"name\" required><p class=\"muted\">Согласие на обработку персональных данных для сертификата оформляется отдельно.</p><div id=\"cert-policy\"></div><label><input type=\"checkbox\" id=\"cert-consent\" required style=\"width:auto\"> Даю согласие на обработку ФИО для оформления сертификата</label><button>Проверить ФИО</button>';box.append(form);if(policy.rehearsal)form.querySelector('#cert-policy').textContent='Техническая проверка с вымышленными данными. Не является согласием на официальную выдачу.';else form.querySelector('#cert-policy').append(link('Текст отдельного согласия',policy.certificate));form.onsubmit=e=>{e.preventDefault();const name=form.querySelector('#cert-name').value.trim(),accepted=form.querySelector('#cert-consent').checked;const review=document.createElement('section');review.className='section';const title=document.createElement('h2');title.textContent='Проверьте ФИО перед выпуском';const actual=document.createElement('p');actual.textContent=name;const warn=document.createElement('p');warn.textContent='После выпуска изменить ФИО самостоятельно нельзя. При ошибке обратитесь к оператору.';const label=document.createElement('label'),check=document.createElement('input');check.type='checkbox';check.style.width='auto';label.append(check,policy.rehearsal?' Подтверждаю написание вымышленных ФИО для репетиции':' Подтверждаю, что ФИО настоящее и написано правильно');const mailLabel=document.createElement('label'),mailCheck=document.createElement('input');mailCheck.type='checkbox';mailLabel.append(mailCheck,' Отправить PDF на подтверждённую почту (добровольно)');const delivery=document.createElement('input');delivery.type='email';delivery.autocomplete='email';delivery.placeholder='Почта, с которой вы вошли';delivery.hidden=true;delivery.value=email||'';const issue=document.createElement('button');issue.textContent='Выпустить сертификат';issue.disabled=true;check.onchange=()=>issue.disabled=!check.checked;mailCheck.onchange=()=>{delivery.hidden=!mailCheck.checked;issue.textContent=mailCheck.checked?'Выпустить и отправить на почту':'Выпустить сертификат'};const back=document.createElement('button');back.className='secondary';back.textContent='Исправить ФИО';back.onclick=()=>{review.remove();form.hidden=false};issue.onclick=async()=>{issue.disabled=true;try{await api('certificate-issue',{name,acceptCertificate:accepted,confirmName:check.checked,consentVersion:policy.version,acceptEmail:mailCheck.checked,deliveryEmail:delivery.value});await certificate();msg(mailCheck.checked?'Сертификат выпущен. Копия передана в автоматическую почтовую очередь.':'Сертификат выпущен и сохранён в кабинете.')}catch(e){msg(e.message);issue.disabled=false}};review.append(title,actual,warn,label);if(verifiedEmail)review.append(mailLabel,delivery);review.append(issue,back);form.hidden=true;box.append(review)}}\n view.querySelector('#refresh-messages').onclick=run(async()=>{await messages();await certificate()});\n const gameButton=view.querySelector('#game-link');gameButton.textContent=gameProof?'Подтвердить участие и получить сертификат':'Перейти к игре';gameButton.onclick=run(async()=>{if(!gameProof){location.href='https://game.kod-39.ru/play';return}if(!confirm('Связать подтверждённые решения игры с этим кабинетом?'))return;await api('game-link',{proof:gameProof,confirm:true});await progress();await messages();await certificate();msg('Участие подтверждено.');const section=view.querySelector('#certificate-section');if(!section.hidden)section.scrollIntoView({behavior:'smooth'})});\n \n // Guest access already links the signed proof. Email-account linking remains an explicit participant choice.\n await certificate().catch(e=>msg(e.message));\n if(gameProof){const section=view.querySelector('#certificate-section');if(!section.hidden)section.scrollIntoView({behavior:'smooth'})}\n // Defer nonessential reads during a surge.\n setTimeout(()=>Promise.allSettled([messages(),progress()]),5000+Math.random()*15000);\n}\nasync function operator(){\n let operatorKey='';view.innerHTML='<h2>Панель оператора</h2><label for=\"op-key\">Ключ оператора</label><input type=\"password\" id=\"op-key\" autocomplete=\"off\"><button id=\"op-login\">Открыть панель</button><div id=\"op-tools\"></div>';\n const call=(action,body={})=>api('operator-'+action,{...body,operatorKey});\n const run=fn=>async()=>{try{await fn()}catch(e){msg(e.message)}};\n async function load(){const r=await call('list'),box=view.querySelector('#op-tools');box.innerHTML='<section class=\"section\"><h2>Сообщения участникам</h2><label>Получатель<select id=\"op-recipient\"><option value=\"all\">Все зарегистрированные к моменту отправки</option></select></label><label>Текст сообщения<textarea id=\"op-text\" maxlength=\"1000\"></textarea></label><button id=\"op-send\">Отправить</button></section><section class=\"section\"><h2>Выдача сертификатов</h2><p id=\"op-state\"></p><p>Выдача открывается автоматически после завершения игры. Ручное открытие не требуется.</p><p class=\"muted\" id=\"op-mail-state\"></p><p class=\"muted\">Очередь обрабатывается автоматически игровым сервером.</p><button class=\"secondary\" id=\"op-refresh\">Обновить</button><div id=\"op-requests\"></div></section><button class=\"secondary\" id=\"op-exit\">Закрыть панель</button>';for(const a of r.accounts){const o=document.createElement('option');o.value=a.account_id;o.textContent=a.account_id;box.querySelector('#op-recipient').append(o)}box.querySelector('#op-state').textContent=(r.rehearsal?'РЕПЕТИЦИЯ · ':'')+'Игра: '+(r.finished?'завершена':'не завершена')+' · выдача: '+(r.releaseOpen?'открыта':'закрыта')+' · макет: '+(r.assetsReady?'загружен':'не загружен');box.querySelector('#op-mail-state').textContent='Писем в очереди: '+r.pendingMail;for(const c of r.requests){const p=document.createElement('p');p.textContent=c.full_name+' · '+c.number;const b=document.createElement('button');b.className='secondary';b.textContent='Исправить ФИО';b.onclick=run(async()=>{const name=prompt('Введите проверенное ФИО',c.full_name);if(!name||!confirm('Перевыпустить PDF с исправленным ФИО?'))return;await call('correct-name',{accountId:c.account_id,name,confirm:'ИСПРАВИТЬ'});await load()});box.querySelector('#op-requests').append(p,b)}box.querySelector('#op-send').onclick=run(async()=>{if(!confirm('Отправить сообщение выбранным получателям?'))return;await call('message',{recipient:box.querySelector('#op-recipient').value,text:box.querySelector('#op-text').value,confirm:true});box.querySelector('#op-text').value='';msg('Сообщение сохранено в кабинетах.')});box.querySelector('#op-refresh').onclick=run(load);box.querySelector('#op-exit').onclick=()=>{operatorKey='';operator()}}\n view.querySelector('#op-login').onclick=run(async()=>{operatorKey=view.querySelector('#op-key').value;view.querySelector('#op-key').value='';await load();msg('Панель открыта.')});\n}\nif(new URLSearchParams(location.search).get('operator')==='1')operator();else account().catch(()=>login())})();</script></body></html>";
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
  const query=event.queryStringParameters||{};
  if(query.health==='1')return response(200,{ok:true,version:'15.2',registration:policyInfo().publicRegistration,documents:policyInfo().approved,assets:!!certificateAssets(),issuance:process.env.CERTIFICATE_ISSUANCE_ENABLED==='true',minimumAge:policyInfo().minimumAge,mailEnabled:process.env.PILOT_SEND_MAIL==='true'});
  if(Object.prototype.hasOwnProperty.call(LEGAL_DRAFTS,query.document||'')){
   const d=LEGAL_DRAFTS[query.document],esc=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;');
   const state=policyInfo(),body='<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+esc(d[0])+'</title><body><main><h1>'+esc(d[0])+'</h1><p>'+ (state.approved?'Редакция '+esc(state.version):'ПРОЕКТ ДЛЯ СОГЛАСОВАНИЯ. Не действует до утверждения оператором.')+'</p>'+d.slice(1).map(x=>'<p>'+esc(x)+'</p>').join('')+'<p><a href="/">Вернуться в кабинет</a></p></main></body></html>';
   return {statusCode:200,headers:{...browserHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; base-uri 'none'; frame-ancestors 'none'"},body};
  }
  const nonce=randomBytes(18).toString('base64');
  return {statusCode:200,headers:{...browserHeaders,'Content-Type':'text/html; charset=utf-8','Content-Security-Policy':"default-src 'none'; script-src 'nonce-"+nonce+"'; style-src 'nonce-"+nonce+"'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"},body:browserHtml.replaceAll('__NONCE__',nonce).replace('__POLICY__',JSON.stringify(policyInfo()).replace(/</g,'\\u003c'))};
 }
 if(method!=='POST'||path!=='/api')return fail(404,'not_found');
 const h=Object.fromEntries(Object.entries(event.headers||{}).map(([k,v])=>[k.toLowerCase(),v]));
 if(!/^application\/json(?:\s*;|$)/i.test(h['content-type']||''))return fail(403,'origin_denied');
 let body;
 try{
  if(typeof event.body!=='string'||event.body.length>8192)return fail(400,'invalid_body');
  body=JSON.parse(event.isBase64Encoded?Buffer.from(event.body,'base64').toString('utf8'):event.body);
 }catch{return fail(400,'invalid_body')}
 if(!body||typeof body!=='object'||Array.isArray(body))return fail(400,'invalid_body');
 const action=body.action;
 if(action==='bridge-finish'||action==='bridge-drain'){
  const key=process.env.PASSPORT_BRIDGE_KEY||'';
  if(!/^[a-f0-9]{64}$/i.test(key)||!same(h['x-kod39-bridge-key'],key))return fail(403,'bridge_denied');
  return coreHandler({action,eventId:body.eventId,bridgeKey:key},context);
 }
 if(h.origin!==expected)return fail(403,'origin_denied');
 if(!['request-code','verify-code','guest-login',...participantActions,...operatorActions].includes(action))return fail(404,'unknown_action');
 const email=normalizeEmail(body.email);
 const secret=process.env.PASSPORT_SECRET||'';
 if(!/^[a-f0-9]{64}$/i.test(secret))return fail(503,'browser_not_configured');
 const policy=policyInfo(),version=policy.publicRegistration?policy.version:'private-pilot';
 const sessionToken=sessionCookie(event),attachEmail=body.attachEmail===true;
 if(attachEmail&&!sessionToken)return fail(401,'login_required');
 const signChallenge=(email,challenge)=>createHmac('sha256',Buffer.from(secret,'hex')).update('kod39-browser-v15\0'+email+'\0'+challenge+'\0'+version+'\0'+(attachEmail?sessionToken:'')).digest('hex');
 let publicIp='';
 if(action==='request-code'){
  if(!email)return fail(400,'invalid_email');
  if(policy.publicRegistration){
   if(body.acceptLogin!==true||body.adult!==true||body.consentVersion!==policy.version)return fail(400,'login_consent_required');
   const ip=event.requestContext.http?.sourceIp;
   if(typeof ip!=='string'||require('node:net').isIP(ip)===0)return fail(503,'public_ip_unavailable');
   publicIp=ip;
  }else if(!same(body.pilotKey,pilotKey))return fail(403,'pilot_access_denied');
 }
 if(action==='verify-code'){
  if(!email||typeof body.challenge!=='string'||!/^[a-f0-9]{64}$/.test(body.challenge)||typeof body.challengeProof!=='string'||!/^[a-f0-9]{64}$/.test(body.challengeProof)||!same(body.challengeProof,signChallenge(email,body.challenge)))return fail(403,'challenge_required');
 }
 if(participantActions.includes(action)&&!sessionToken)return fail(401,'login_required');
 const result=await coreHandler({action,confirmSend:true,challenge:body.challenge,code:body.code,sessionToken,publicIp,attachEmail,acceptLogin:body.acceptLogin,adult:body.adult,loginConsentVersion:policy.publicRegistration&&action==='verify-code'?policy.version:undefined,profile:body.profile,operatorKey:body.operatorKey,recipient:body.recipient,text:body.text,confirm:body.confirm,proof:body.proof,name:body.name,confirmName:body.confirmName,acceptCertificate:body.acceptCertificate,consentVersion:body.consentVersion,accountId:body.accountId,deliveryEmail:body.deliveryEmail,acceptEmail:body.acceptEmail},context,['request-code','verify-code'].includes(action)?email:undefined);
 result.headers={...result.headers,...browserHeaders};
 if(action==='request-code'&&result.statusCode===200){
  const payload=JSON.parse(result.body);
  if(!/^[a-f0-9]{64}$/.test(payload.challenge||''))return fail(503,'challenge_failed');
  payload.challengeProof=signChallenge(email,payload.challenge);
  result.body=JSON.stringify(payload);
 }
 if(['verify-code','guest-login'].includes(action)&&result.statusCode===200){
  const payload=JSON.parse(result.body);
  if(!/^[a-f0-9]{64}$/.test(payload.sessionToken||''))return fail(503,'session_failed');
  result.multiValueHeaders={'Set-Cookie':[cookieName+'='+payload.sessionToken+cookieAttrs+'; Max-Age='+Math.min(2592000,payload.expiresSeconds||86400)]};
  delete payload.sessionToken;
  result.body=JSON.stringify(payload);
 }
 if(action==='logout')result.multiValueHeaders={'Set-Cookie':[cookieName+'='+cookieAttrs+'; Max-Age=0']};
 return result;
};
