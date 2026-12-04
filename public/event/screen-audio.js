'use strict';(()=>{
 if(!/^\/screen(?:\.html)?$/.test(location.pathname))return;
 const id=crypto.randomUUID();let until=0,busy=false,wanted=false,granted=false,context=null;const routes=new Map();
 function gate(){if(!context)return;const now=context.currentTime,remaining=Math.max(0,(until-performance.now())/1000);for(const gain of routes.values()){gain.gain.cancelScheduledValues(now);gain.gain.setValueAtTime(granted&&remaining>0?1:0,now);if(granted&&remaining>0)gain.gain.setValueAtTime(0,now+remaining)}}
 const label=document.createElement('span');label.id='screen-audio-status';label.setAttribute('role','status');
 const control=document.createElement('button');control.id='screen-audio-control';
 const mute=()=>{granted=false;gate();document.querySelectorAll('video,audio').forEach(v=>{if(!v.muted)v.muted=true});update()};
 const update=()=>{control.textContent=granted?'Выключить звук здесь':'Включить звук здесь';label.textContent=granted?'Звук включён на этом экране':wanted?'Звук занят другим экраном или нет связи':'Этот экран без звука'};
 function attach(){const panel=document.querySelector('#projection-setup');if(panel&&!control.isConnected)panel.append(control,label);update()}
 function guard(){if(performance.now()>=until&&granted)mute();for(const v of document.querySelectorAll('video,audio')){if(context&&!routes.has(v)){try{const gain=context.createGain();gain.gain.value=0;context.createMediaElementSource(v).connect(gain);gain.connect(context.destination);routes.set(v,gain);gate()}catch{}}const silent=!(granted&&performance.now()<until&&routes.has(v));if(v.muted!==silent)v.muted=silent;if(!v.dataset.audioGuard){v.dataset.audioGuard='1';v.addEventListener('volumechange',()=>{if((!granted||performance.now()>=until)&&!v.muted)v.muted=true})}}}
 async function lease(action){
  if(busy)return false;busy=true;const start=performance.now();
  try{const r=await fetch('/api/screen-audio',{method:'POST',cache:'no-store',headers:{'content-type':'application/json'},body:JSON.stringify({id,action}),signal:AbortSignal.timeout(3000)});if(!r.ok)throw Error('lease');const j=await r.json();
   // Stop before the server lease can expire, even when a response was delayed.
   if(j.granted&&wanted&&performance.now()<start+6000){until=start+6000;granted=true;gate();guard();update();return true}mute();return false;
  }catch{if(performance.now()>=until)mute();return false}finally{busy=false}
 }
 async function enable(){try{context??=new (window.AudioContext||window.webkitAudioContext)();await context.resume()}catch{mute();return false}wanted=true;const ok=await lease('claim');if(ok){const v=document.querySelector('video');if(v&&!v.ended&&window.Kod39NotesBridge?.context().state?.mediaAction!=='pause')v.play().catch(()=>{})}return ok}
 function release(){wanted=false;until=0;mute();fetch('/api/screen-audio',{method:'POST',keepalive:true,headers:{'content-type':'application/json'},body:JSON.stringify({id,action:'release'})}).catch(()=>{})}
 control.onclick=()=>granted?release():enable();
 window.ScreenAudio={attach:()=>{attach();guard()},enable,release};
 // New media are muted before insertion by app.js; observer covers other players.
 new MutationObserver(guard).observe(document.body,{childList:true,subtree:true});
 setInterval(()=>{guard();if(wanted)lease(granted?'renew':'claim')},1500);
 setInterval(guard,150);window.addEventListener('pagehide',release);document.addEventListener('visibilitychange',()=>{if(document.hidden)release()});attach();
})();
