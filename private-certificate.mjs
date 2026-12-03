import fs from 'node:fs/promises';
import path from 'node:path';
import {PDFDocument,rgb} from 'pdf-lib';
import fontkit from '@pdf-lib/fontkit';
import {createHmac} from 'node:crypto';

export function privateCertificate(db,settings){
 db.exec('CREATE TABLE IF NOT EXISTS private_certificate_issue (participant TEXT PRIMARY KEY, number TEXT NOT NULL UNIQUE, commitment TEXT NOT NULL, issued_at INTEGER NOT NULL)');
 let template;
 async function background(){
  if(template)return template;
  template=(async()=>{
   const pdf=await PDFDocument.create();pdf.registerFontkit(fontkit);
   const dir=settings.PASSPORT_CERTIFICATE_ASSET_DIR;
   const packed=JSON.parse(await fs.readFile(path.join(dir,'certificate-artwork.json'),'utf8'));
   const regular=await pdf.embedFont(await fs.readFile(path.join(dir,'Montserrat-Regular.ttf')),{subset:true});
   const bold=await pdf.embedFont(await fs.readFile(path.join(dir,'Montserrat-Bold.ttf')),{subset:true});
   const p=pdf.addPage([595.28,841.89]);const blue=rgb(.16,.20,.36),red=rgb(.79,.06,.24);
   const center=(text,y,size,font=regular,color=blue)=>p.drawText(text,{x:(595.28-font.widthOfTextAtSize(text,size))/2,y:841.89-y-size,size,font,color});
   p.drawRectangle({x:12,y:12,width:571,height:818,borderColor:red,borderWidth:2});
   async function image(name,x,top,w,h){const img=await pdf.embedPng(Buffer.from(packed[name],'base64'));const k=Math.min(w/img.width,h/img.height);p.drawImage(img,{x:x+(w-img.width*k)/2,y:841.89-top-h+(h-img.height*k)/2,width:img.width*k,height:img.height*k})}
   await image('academy-color.png',155,28,285,116);
   center('СЕРТИФИКАТ',164,48,bold);center('участника Дня открытых дверей',218,23);
   p.drawRectangle({x:194,y:841.89-305,width:207,height:52,borderColor:red,borderWidth:2});center('КОД 39',260,37,bold,red);
   center('за участие в интерактивной программе «КОД 39»',395,15);
   center('в рамках Дня открытых дверей',415,14);center('Западного филиала Президентской академии',434,14);
   center('Калининград · 6 декабря 2026 года',458,16,bold,red);
   await image('campus-line.png',42,480,511,172);
   await image('director-signature.png',74,658,178,60);await image('secretary-signature.png',344,658,178,60);
   for(const [x,name,a,b] of [[64,'М. Ю. Плюхин','Директор Западного филиала','РАНХиГС'],[335,'Д. А. Горбунов','Ответственный секретарь','приёмной подкомиссии']]){
    p.drawLine({start:{x,y:128.89},end:{x:x+196,y:128.89},thickness:.7,color:blue});
    for(const [text,top,size,font] of [[name,723,13,bold],[a,741,10,regular],[b,756,10,regular]])p.drawText(text,{x,y:841.89-top-size,size,font,color:blue});
   }
   return Buffer.from(await pdf.save());
  })().catch(e=>{template=undefined;throw e});return template;
 }
 return async(req,res,route)=>{
  if(!['/api/certificate/status','/api/certificate/template','/api/certificate/issue'].includes(route))return false;
  res.setHeader('Cache-Control','private,no-store');res.setHeader('Referrer-Policy','no-referrer');
  const json=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));return true};
  if(req.method!==(route.endsWith('/issue')?'POST':'GET'))return json(405,{error:'method_not_allowed'});
  if(req.headers.origin&&req.headers.origin!==settings.PASSPORT_ORIGIN)return json(403,{error:'same_origin_required'});
  if(req.headers['sec-fetch-site']==='cross-site')return json(403,{error:'same_origin_required'});
  const voter=req.headers.cookie?.match(/(?:^|;\s*)kod39=([a-f0-9-]{36})(?:;|$)/)?.[1];
  const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();const state=row?JSON.parse(row.state):null;
  const voted=!!voter&&!!state&&!!db.prepare('SELECT 1 FROM votes WHERE session=? AND voter=? LIMIT 1').get(state.session,voter);
  const eligible=voted&&state.phase==='FINISHED'&&state.history?.length>0;
  const participant=voter?createHmac('sha256',settings.PASSPORT_EMAIL_PEPPER).update('certificate-owner-v1\0'+voter).digest('hex'):null;
  const issued=participant?db.prepare('SELECT number,commitment FROM private_certificate_issue WHERE participant=?').get(participant):null;
  const number=issued?.number||(eligible?'K39-2026-'+createHmac('sha256',settings.PASSPORT_EMAIL_PEPPER).update('certificate-v2\0'+state.session+'\0'+voter).digest('hex').slice(0,20).toUpperCase():null);
  if(route.endsWith('/status'))return json(200,{enabled:true,eligible:eligible||!!issued,voted,number,eventId:state?.session||null,issued:!!issued,commitment:issued?.commitment||null,privacy:'local-name-only'});
  if(route.endsWith('/issue')){
   if(!eligible&&!issued)return json(403,{error:'participation_required'});
   if(!String(req.headers['content-type']||'').startsWith('application/json'))return json(415,{error:'json_required'});
   let body='',size=0;for await(const chunk of req){size+=chunk.length;if(size>256)return json(413,{error:'too_large'});body+=chunk.toString('utf8')}
   let commitment;try{commitment=JSON.parse(body).commitment}catch{return json(400,{error:'invalid_request'})}
   if(typeof commitment!=='string'||!/^([a-f0-9]{64})$/.test(commitment))return json(400,{error:'invalid_commitment'});
   db.prepare('INSERT OR IGNORE INTO private_certificate_issue (participant,number,commitment,issued_at) VALUES (?,?,?,?)').run(participant,number,commitment,Date.now());
   const saved=db.prepare('SELECT number,commitment FROM private_certificate_issue WHERE participant=?').get(participant);
   if(saved.commitment!==commitment)return json(409,{error:'already_issued'});
   return json(200,{ok:true,number:saved.number,commitment:saved.commitment});
  }
  if(!voted&&!issued)return json(403,{error:'vote_required'});
  try{const bytes=await background();res.writeHead(200,{'Content-Type':'application/pdf','Content-Length':String(bytes.length)});res.end(bytes);return true}catch{return json(503,{error:'template_unavailable'})}
 };
}
