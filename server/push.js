import {generateRequestDetails} from 'web-push';
import {waitUntil} from '@vercel/functions';

// Only the browsers' own push services are contacted, never an address someone typed in.
const HOSTS=[/^fcm\.googleapis\.com$/,/^(.+\.)?push\.services\.mozilla\.com$/,/^.+\.notify\.windows\.com$/,/^(.+\.)?push\.apple\.com$/];
export const isPushEndpoint=v=>{try{const u=new URL(v);return u.protocol==='https:'&&!u.port&&!u.username&&HOSTS.some(h=>h.test(u.hostname));}catch{return false;}};
const CHAT=['mention','chat_reply','everyone','chat_message','announcement','pin'];
export function pushText(n){
 const i=n.group_id&&CHAT.includes(n.kind)?n.detail.indexOf(': '):-1,quiet=n.kind==='chat_message'&&n.count>1;
 return {title:i>0?n.detail.slice(0,i):'SheetFlow',body:(quiet?`(${n.count} new) `:'')+(i>0?n.detail.slice(i+2):n.detail),tag:n.kind==='chat_message'?'chat-'+n.group_id:'sf-'+n.id,url:'/'+(n.link||(n.lead_id?'#/leads?lead='+n.lead_id:'#/notifications')),silent:quiet};
}
export function createPush({env,service}){
 const ready=()=>!!(env.VAPID_PUBLIC_KEY&&env.VAPID_PRIVATE_KEY&&env.VAPID_SUBJECT);
 async function send(sub,payload){
  const d=generateRequestDetails({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},JSON.stringify(payload),{TTL:6*3600,urgency:'high',vapidDetails:{subject:env.VAPID_SUBJECT,publicKey:env.VAPID_PUBLIC_KEY,privateKey:env.VAPID_PRIVATE_KEY}});
  const r=await fetch(d.endpoint,{method:d.method,headers:Object.fromEntries(Object.entries(d.headers).filter(([k])=>k.toLowerCase()!=='content-length')),body:d.body,signal:AbortSignal.timeout(8000)});return r.status;
 }
 let running=null;
 async function drain(){
  if(!ready()||!service)return 0;let sent=0;
  for(let round=0;round<5;round++){
   const {data,error}=await service.rpc('sf_claim_push',{p_limit:50});if(error||!data?.length)break;
   await Promise.all(data.map(async n=>{
    const results=await Promise.all(n.subs.map(async s=>{try{if(!isPushEndpoint(s.endpoint))return 'gone';const code=await send(s,pushText(n));if(code===404||code===410||code===403)return 'gone';return code<300?'ok':'retry';}catch(e){console.error('Push:',e.name);return 'retry';}}));
    const by=v=>n.subs.filter((_,i)=>results[i]===v).map(s=>s.id);if(by('gone').length)await service.from('sf_push_subscriptions').delete().in('id',by('gone'));if(by('ok').length){sent+=by('ok').length;await service.from('sf_push_subscriptions').update({last_ok_at:new Date().toISOString()}).in('id',by('ok'));}
    // One slow device must not make the others ring twice, so a retry happens only when none was reached.
    if(by('ok').length||!by('retry').length)await service.rpc('sf_push_done',{p_id:n.id,p_queued:n.queued_at});
   }));
   if(data.length<50)break;
  }
  return sent;
 }
 // Runs after the response is sent, so nobody waits for a push service. A second call while one runs asks for one more round.
 let again=false;const soon=()=>{if(!ready())return;if(running){again=true;return;}running=(async()=>{do{again=false;await drain();}while(again);})().catch(e=>console.error('Push:',e.message)).finally(()=>{running=null;});waitUntil(running);};
 return {ready,drain,soon,key:()=>ready()?env.VAPID_PUBLIC_KEY:''};
}
