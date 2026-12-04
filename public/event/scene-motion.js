'use strict';(()=>{
 let lastKey='',active=null;
 const reduced=()=>matchMedia('(prefers-reduced-motion: reduce)').matches;
 function ready(){const pending=Array.from(document.querySelectorAll('#view img')).filter(img=>!img.complete&&img.decode).map(img=>img.decode().catch(()=>{}));const video=document.querySelector('#scene-video');if(video&&video.readyState<2&&!video.error)pending.push(new Promise(resolve=>{let timer;const done=()=>{clearTimeout(timer);video.removeEventListener('loadeddata',done);video.removeEventListener('error',done);resolve()};video.addEventListener('loadeddata',done,{once:true});video.addEventListener('error',done,{once:true});timer=setTimeout(done,5000)}));if(!pending.length)return Promise.resolve();return new Promise(resolve=>{const timer=setTimeout(resolve,5000);Promise.allSettled(pending).then(()=>{clearTimeout(timer);resolve()})})}

 window.SceneMotion={render(key,paint){
  const changed=!!lastKey&&lastKey!==key;lastKey=key;
  if(!changed||reduced()){if(changed)active?.skipTransition?.();paint();return}
  active?.skipTransition?.();
  if(!document.startViewTransition){paint();const view=document.querySelector('#view');view?.animate?.([{opacity:.55},{opacity:1}],{duration:650,easing:'cubic-bezier(.22,.61,.36,1)'});return}
  let painted=false;const transition=document.startViewTransition(async()=>{painted=true;paint();await ready()});active=transition;document.documentElement.dataset.sceneTransition='running';
  transition.updateCallbackDone.catch(()=>{if(!painted)paint()});
  transition.finished.catch(()=>{}).finally(()=>{if(active===transition){active=null;delete document.documentElement.dataset.sceneTransition}});
 }};
})();
