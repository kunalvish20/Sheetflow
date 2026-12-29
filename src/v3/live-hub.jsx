import React,{useEffect,useRef,useState} from 'react';
import {X,BellOff,BellRing,Volume2,VolumeX,Moon,MessagesSquare} from 'lucide-react';
import {useApp,Field,Options,Avatar,nameOf,time,dateTime} from './core.jsx';
import {live,isDnd} from './live.js';
import {canNotify,askNotify,ping} from './meeting-alerts.jsx';

const SOUND='sf-ping',SEEN='sf-ping-seen',CHAT=['mention','chat_reply','everyone','chat_message','announcement','pin'];
export const pingOn=()=>localStorage.getItem(SOUND)!=='off',setPing=on=>localStorage.setItem(SOUND,on?'on':'off');
export const splitDetail=n=>{const i=n.group_id&&CHAT.includes(n.kind)?n.detail.indexOf(': '):-1;return i>0?[n.detail.slice(0,i),n.detail.slice(i+2)]:['',n.detail];};
// With several tabs open only the first one rings.
const first=key=>{let last=[];try{last=JSON.parse(localStorage.getItem(SEEN))||[];}catch{/* start again */}if(last.includes(key))return false;localStorage.setItem(SEEN,JSON.stringify([...last.slice(-60),key]));return true;};
const worker=async()=>{try{return await navigator.serviceWorker?.getRegistration()||null;}catch{return null;}};

// ── Push: notifications while SheetFlow is closed ──
const bytes=k=>Uint8Array.from(atob(k.replaceAll('-','+').replaceAll('_','/').padEnd(Math.ceil(k.length/4)*4,'=')),c=>c.charCodeAt(0)),same=(a,b)=>a&&new Uint8Array(a).every((x,i)=>x===b[i]);
export const currentPush=async()=>(await worker())?.pushManager?.getSubscription().catch(()=>null)||null;
export async function enablePush(app){
 const key=app.boot.push_key,reg=await worker();if(!key||!reg?.pushManager)throw Error('Push notifications are not available in this browser.');let sub=await reg.pushManager.getSubscription();const want=bytes(key);
 if(sub&&!same(sub.options.applicationServerKey,want)){await sub.unsubscribe();sub=null;}sub??=await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:want});
 const {endpoint,keys}=sub.toJSON();await app.api('v3/chat/push',{method:'PUT',body:JSON.stringify({endpoint,keys,device:/Android/i.test(navigator.userAgent)?'Android':/iPhone|iPad/i.test(navigator.userAgent)?'iPhone':'Computer'})});return true;
}
export async function disablePush(app){const sub=await currentPush();if(!sub)return;await app?.api('v3/chat/push',{method:'DELETE',body:JSON.stringify({endpoint:sub.endpoint})}).catch(()=>{});await sub.unsubscribe().catch(()=>{});}

async function desktop(n){
 if(canNotify()!=='granted'||await currentPush())return;const [title,body]=splitDetail(n),options={body,icon:'/icon.svg',tag:n.kind==='chat_message'?'chat-'+n.group_id:'sf-'+n.id,data:{page:'/'+(n.link||'#/notifications')}},reg=await worker();
 try{if(reg?.active)return await reg.showNotification(title||'SheetFlow',options);}catch{/* use the plain notification below */}
 try{const x=new Notification(title||'SheetFlow',options);x.onclick=()=>{window.focus();location.hash=(n.link||'#/notifications').slice(1);x.close();};}catch{/* phones allow only the service worker */}
}
export function LiveHub({onNotification,onGroupRead,open}){
 const app=useApp(),{boot,me,supabase,api,prefs}=app,[cards,setCards]=useState([]),latest=useRef();latest.current={prefs,onNotification,onGroupRead,route:app.route};
 useEffect(()=>{
  if(!boot.hub)return;const chat=app.can('use_chat');
  live.start({supabase,api,uid:me,chat,onRead:id=>latest.current.onGroupRead(id),onNotification:n=>{
   const {prefs,route}=latest.current,s=live.get(),reading=n.group_id&&route.page==='chat'&&s.open===n.group_id&&document.hasFocus();latest.current.onNotification(n,reading);
   if(reading||n.kind==='meeting_reminder'||isDnd(prefs))return;setCards(l=>[...l.filter(x=>x.id!==n.id),n].slice(-3));if(!first(n.id+n.created_at))return;if(pingOn())ping();if(document.hidden||!document.hasFocus())desktop(n);
  }});
  const said=e=>{if(e.data?.type==='sf-open'&&typeof e.data.url==='string'&&e.data.url.startsWith('/#/'))location.hash=e.data.url.slice(2);};navigator.serviceWorker?.addEventListener('message',said);
  return()=>{navigator.serviceWorker?.removeEventListener('message',said);live.stop();};
 },[boot.hub,me,app.can('use_chat')]);
 // The browser may replace its push address at any time, so an existing one is confirmed once per visit.
 useEffect(()=>{if(boot.hub&&boot.push_key&&canNotify()==='granted')currentPush().then(s=>s&&enablePush(app)).catch(()=>{});},[boot.hub,boot.push_key]);
 useEffect(()=>{if(!cards.length)return;const t=setTimeout(()=>setCards([]),7000);return()=>clearTimeout(t);},[cards]);
 useEffect(()=>{if(app.route.page==='chat')setCards(l=>l.filter(n=>n.group_id!==app.route.params.group));},[app.route]);
 if(!cards.length)return null;
 return <div className="x-pings" role="status" aria-live="polite">{cards.map(n=>{const [title,body]=splitDetail(n);return <section key={n.id}><button onClick={()=>{setCards(l=>l.filter(x=>x.id!==n.id));open(n);}}>{n.actor_id?<Avatar name={nameOf(app.members,n.actor_id)}/>:<span className="x-pingicon"><BellRing size={16}/></span>}<span>{title&&<strong>{title}{n.count>1?` (${n.count})`:''}</strong>}<small>{body}</small></span></button><button className="x-icon" aria-label="Dismiss" onClick={()=>setCards(l=>l.filter(x=>x.id!==n.id))}><X size={14}/></button></section>;})}</div>;
}
const later=h=>new Date(Date.now()+h*36e5).toISOString(),morning=()=>{const d=new Date();d.setDate(d.getDate()+1);d.setHours(9,0,0,0);return d.toISOString();};
export function QuietControls(){
 const {prefs,savePreferences,boot}=useApp(),[sound,setSound]=useState(pingOn),dnd=isDnd(prefs);if(!boot.hub)return null;const timed=prefs.dnd_until&&new Date(prefs.dnd_until)>new Date();
 return <div className="x-quiet"><button className="x-link" aria-pressed={!sound} onClick={()=>{setPing(!sound);setSound(!sound);if(!sound)ping();}}>{sound?<Volume2 size={14}/>:<VolumeX size={14}/>}{sound?'Sound on':'Sound off'}</button>
 {dnd?<span className="x-link"><Moon size={14}/>{timed?<>Quiet until {dateTime(prefs.dnd_until)}<button className="x-link" onClick={()=>savePreferences({dnd_until:null})}>Turn off</button></>:'Quiet hours'}</span>:<label className="x-link"><BellOff size={14}/><select aria-label="Do not disturb" value="" onChange={e=>e.target.value&&savePreferences({dnd_until:e.target.value==='am'?morning():later(+e.target.value)})}><Options empty="Do not disturb" items={[['1','For 1 hour'],['4','For 4 hours'],['am','Until tomorrow 9 AM']]}/></select></label>}</div>;
}
export function LiveSettings(){
 const app=useApp(),{prefs,savePreferences,boot,notify}=app,[state,setState]=useState(canNotify),[on,setOn]=useState(false),[busy,setBusy]=useState(false),[from,setFrom]=useState(prefs.quiet_from?.slice(0,5)||''),[to,setTo]=useState(prefs.quiet_to?.slice(0,5)||'');
 useEffect(()=>{currentPush().then(s=>setOn(!!s));},[]);useEffect(()=>{setFrom(prefs.quiet_from?.slice(0,5)||'');setTo(prefs.quiet_to?.slice(0,5)||'');},[prefs.quiet_from,prefs.quiet_to]);if(!boot.hub)return null;
 const flip=async()=>{setBusy(true);try{if(on){await disablePush(app);setOn(false);}else{const p=await askNotify();setState(p);if(p!=='granted')throw Error('Allow notifications for this site first, from the icon beside the web address.');await enablePush(app);setOn(true);notify('This device will now get notifications even when SheetFlow is closed');}}catch(e){notify(e.message,true);}finally{setBusy(false);}};
 return <section className="x-panel"><header><div><h2><MessagesSquare size={17}/>Chat and live notifications</h2><p>Nothing is lost while these are quiet. Everything stays in your notification history.</p></div></header>
 <QuietControls/><label className="x-inline"><input type="checkbox" checked={prefs.mentions_only===true} onChange={e=>savePreferences({mentions_only:e.target.checked})}/>For chat, notify me only about mentions, replies and announcements</label>
 <div className="x-mini"><div><strong>Notifications when SheetFlow is closed</strong><small>{!boot.push_key?(app.isAdmin?'Needs the VAPID keys on the server. Steps: docs/CHAT_AND_RESOURCES.md':'Your admin has not set this up yet.'):state==='denied'?'Blocked. Allow notifications for this site from the icon beside the web address.':state==='unsupported'?'This browser does not support it. On iPhone, add SheetFlow to the Home Screen first.':on?'On for this device.':'Off for this device.'}</small></div>{boot.push_key&&!['denied','unsupported'].includes(state)&&<button className="x-btn" disabled={busy} onClick={flip}>{on?'Turn off':'Turn on'}</button>}</div>
 <form className="x-form2" onSubmit={e=>{e.preventDefault();savePreferences({quiet_from:from||null,quiet_to:to||null});notify(from&&to?'Quiet hours saved':'Quiet hours turned off');}}><Field label="Quiet hours from"><input type="time" value={from} onChange={e=>setFrom(e.target.value)}/></Field><Field label="To"><input type="time" value={to} onChange={e=>setTo(e.target.value)}/></Field><button className="x-btn">Save quiet hours</button></form></section>;
}
