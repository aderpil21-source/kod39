// A single database lease covers tabs, browser profiles and both public aliases.
export function screenAudio(db){
 db.exec('CREATE TABLE IF NOT EXISTS screen_audio_lease (id INTEGER PRIMARY KEY CHECK(id=1), owner TEXT NOT NULL, expires INTEGER NOT NULL)');
 return async(req,res,route)=>{
  if(route!=='/api/screen-audio')return false;
  const reply=(status,data)=>{res.writeHead(status,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(data));return true};
  if(req.method!=='POST')return reply(405,{error:'Method not allowed'});
  const origin=req.headers.origin;
  if(!origin||!['http:','https:'].includes(new URL(origin).protocol)||new URL(origin).host!==req.headers.host)return reply(403,{error:'Forbidden'});
  let raw='';for await(const chunk of req){raw+=chunk;if(raw.length>1024)return reply(413,{error:'Too large'})}
  let body;try{body=JSON.parse(raw)}catch{return reply(400,{error:'Invalid JSON'})}
  if(!/^[a-f0-9-]{36}$/i.test(body.id||'')||!['claim','renew','release'].includes(body.action))return reply(400,{error:'Invalid request'});
  const now=Date.now();let granted=false;
  db.exec('BEGIN IMMEDIATE');
  try{
   const current=db.prepare('SELECT owner,expires FROM screen_audio_lease WHERE id=1').get();
   if(body.action==='release'){db.prepare('DELETE FROM screen_audio_lease WHERE id=1 AND owner=?').run(body.id)}
   else if(current?.owner===body.id||body.action==='claim'&&(!current||current.expires<=now)){
    db.prepare('INSERT INTO screen_audio_lease(id,owner,expires) VALUES(1,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,expires=excluded.expires').run(body.id,now+9000);granted=true;
   }
   db.exec('COMMIT');
  }catch(e){db.exec('ROLLBACK');throw e}
  return reply(200,{granted,leaseMs:granted?9000:0});
 };
}
