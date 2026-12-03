'use strict';
// Pure policy: callers MUST reserve durably in one serializable transaction
// before invoking Postbox, even if delivery fails. No retries on uncertain outcomes.
const WINDOW=86400000;
function assessMailBudget(timestamps,now,kind){
 if(!Number.isSafeInteger(now)||!Array.isArray(timestamps)||!['otp','certificate','test'].includes(kind))throw Error('invalid input');
 const start=Date.UTC(new Date(now).getUTCFullYear(),new Date(now).getUTCMonth(),1);
 if(timestamps.some(t=>!Number.isSafeInteger(t)||t>now))throw Error('invalid reservation timestamp');
 const daily=timestamps.filter(t=>t>now-WINDOW).length;
 const monthly=timestamps.filter(t=>t>=start).length;
 // 20/day held back for OTP when processing certificate notices.
 const ceiling=kind==='certificate'?180:200;
 return {allowed:daily<ceiling&&monthly<2000,daily,monthly,ceiling};
}
module.exports={assessMailBudget};
