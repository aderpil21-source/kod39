// Separate game server bridge. No passport account data sent to game server.
import {createHmac,timingSafeEqual} from 'node:crypto';
export function passportBridge(db,req,res,route,env){
 if(!['/passport-link','/passport-status'].includes(route))return false;
 res.setHeader('Cache-Control','no-store');res.setHeader('Referrer-Policy','no-referrer');res.setHeader('X-Content-Type-Options','nosniff');
 const fail=(status,message)=>{res.writeHead(status,{'Content-Type':'text/plain; charset=utf-8'});res.end(message);return true};
 const key=env.PASSPORT_BRIDGE_KEY||'';let target;
 try{target=new URL(env.PASSPORT_BROWSER_ORIGIN||'');if(target.protocol!=='https:'||target.origin!==env.PASSPORT_BROWSER_ORIGIN)throw Error()}catch{return fail(503,'Связь с цифровым паспортом пока не подключена.')}
 if(!/^[a-f0-9]{64}$/i.test(key))return fail(503,'Связь с цифровым паспортом пока не подключена.');
 if(route==='/passport-status'){
  const supplied=req.headers['x-kod39-bridge-key'];
  if(req.method!=='GET'||typeof supplied!=='string'||!(/^[a-f0-9]{64}$/i.test(supplied))||!timingSafeEqual(Buffer.from(key,'hex'),Buffer.from(supplied,'hex')))return fail(403,'Forbidden');
  const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();
  if(!row)return fail(409,'No event');
  const state=JSON.parse(row.state),finished=state.phase==='FINISHED'&&new Set((state.history||[]).map(x=>x.round)).size===4;
  res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify({eventId:state.session,finished}));return true;
 }
 if(req.method!=='GET'||req.headers['sec-fetch-site']!=='same-origin')return fail(403,'Откройте ссылку из страницы игры.');
 const voter=req.headers.cookie?.match(/(?:^|;\s*)kod39=([a-f0-9-]{36})(?:;|$)/)?.[1];
 if(!voter)return fail(409,'Сначала проголосуйте в игре на этом устройстве.');
 const row=db.prepare('SELECT state FROM event_state WHERE id=1').get();
 if(!row)return fail(409,'Игра не найдена.');
 const state=JSON.parse(row.state),votes=db.prepare('SELECT round,choice FROM votes WHERE session=? AND voter=? ORDER BY round').all(state.session,voter);
 if(!votes.length)return fail(409,'Сначала проголосуйте в игре на этом устройстве.');
 const finished=state.phase==='FINISHED'&&new Set((state.history||[]).map(x=>x.round)).size===4;
 const pseudonym=createHmac('sha256',Buffer.from(key,'hex')).update('kod39-voter-v1\0'+state.session+'\0'+voter).digest('hex');
 const payload=Buffer.from(JSON.stringify({v:1,eventId:state.session,voter:pseudonym,votes,finished,exp:Date.now()+15*60000})).toString('base64url');
 const sig=createHmac('sha256',Buffer.from(key,'hex')).update('kod39-game-v1\0'+payload).digest('hex');
 target.hash='game='+payload+'.'+sig;
 res.writeHead(303,{Location:target.href});res.end();return true;
}
