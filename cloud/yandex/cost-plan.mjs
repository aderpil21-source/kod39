// Offline planning only. Does not create cloud resources or make network requests.
// Usage: node cloud/yandex/cost-plan.mjs
const attendees=500;
const durationMinutes=90;
const assumptions={attendees,durationMinutes,gamePollSeconds:15,accountRefreshesPerPerson:12,otherCallsPerPerson:16,operatorCalls:1000,averageDurationMs:250,memoryGiB:0.25,mailPerPerson:3};
const calls=attendees*(Math.ceil(durationMinutes*60/assumptions.gamePollSeconds)+assumptions.accountRefreshesPerPerson+assumptions.otherCallsPerPerson)+assumptions.operatorCalls;
const computeGiBHours=calls*assumptions.averageDurationMs/1000*assumptions.memoryGiB/3600;
const mail=attendees*assumptions.mailPerPerson;
console.log(JSON.stringify({assumptions,calls,computeGiBHours,mail,freeTier:{calls:1000000,computeGiBHours:10,mail:2000},warning:"Estimates only. YDB RU, billed durations, egress, shared DPO usage and external abuse are not bounded by this calculation. No zero-cost guarantee. Do not deploy until measured and approved."},null,2));
