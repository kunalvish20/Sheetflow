import React,{useEffect,useRef,useState} from 'react';
import {Video,X,BellRing} from 'lucide-react';
import {useApp,time} from './core.jsx';
import {alertKey,countdown,dueMeetings} from './alerts.js';

const SEEN='sf-alert-seen',DONE='sf-alert-done',SOUND='sf-alert-sound';
const read=k=>{try{return JSON.parse(localStorage.getItem(k))||{};}catch{return {};}};
const mark=(k,id)=>{const old=Date.now()-864e5,next={...Object.fromEntries(Object.entries(read(k)).filter(([,t])=>t>old)),[id]:Date.now()};localStorage.setItem(k,JSON.stringify(next));return next;};
export const soundOn=()=>localStorage.getItem(SOUND)!=='off',setSound=on=>localStorage.setItem(SOUND,on?'on':'off');
export const canNotify=()=>typeof Notification==='undefined'?'unsupported':Notification.permission;
export const askNotify=async()=>{try{return await Notification.requestPermission();}catch{return canNotify();}};

// Browsers allow sound only after a click or key press, so the audio is unlocked on the first one.
let audio;
const unlock=()=>{const A=window.AudioContext||window.webkitAudioContext;if(!A)return;audio??=new A();if(audio.state==='suspended')audio.resume().catch(()=>{});};
export function chime(){
 if(!audio||audio.state!=='running')return false;
 const at=audio.currentTime+.02;for(const [i,f] of [659.25,880,659.25,880].entries()){const o=audio.createOscillator(),g=audio.createGain(),t=at+i*.26;o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.22,t+.02);g.gain.exponentialRampToValueAtTime(.001,t+.24);o.connect(g).connect(audio.destination);o.start(t);o.stop(t+.25);}return true;
}
// A short, quieter sound for messages and other notifications.
export function ping(){if(!audio||audio.state!=='running')return false;const at=audio.currentTime+.02;for(const [i,f] of [740,988].entries()){const o=audio.createOscillator(),g=audio.createGain(),t=at+i*.1;o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.1,t+.015);g.gain.exponentialRampToValueAtTime(.001,t+.18);o.connect(g).connect(audio.destination);o.start(t);o.stop(t+.2);}return true;}
export async function systemNotice(m,now=Date.now()){
 if(canNotify()!=='granted')return false;
 const title=countdown(m.starts_at,now)+': '+m.title,options={body:[[m.client_name,m.company].filter(Boolean).join(', '),time(m.starts_at)].filter(Boolean).join(' · '),icon:'/icon.svg',tag:'meeting-'+alertKey(m),requireInteraction:true,data:{join:m.meet_url?'/meet/'+m.slug:'',page:'/#/meetings'}};
 // Phones accept notifications only through the service worker.
 try{const reg=await navigator.serviceWorker?.getRegistration();if(reg?.active){await reg.showNotification(title,{...options,actions:m.meet_url?[{action:'join',title:'Join'}]:[]});return true;}}catch{/* use the plain notification below */}
 try{const n=new Notification(title,options);n.onclick=()=>{window.focus();location.hash='#/meetings';n.close();};return true;}catch{return false;}
}
export function MeetingAlerts(){
 const {api,me,prefs,version,go,can}=useApp(),off=!can('use_meetings'),[meetings,setMeetings]=useState([]),[now,setNow]=useState(Date.now()),[done,setDone]=useState(()=>read(DONE)),[test,setTest]=useState(null),muted=prefs.muted_kinds?.includes('meeting_reminder'),title=useRef(null);
 // Runs in background tabs too. Only the next few minutes are asked for.
 useEffect(()=>{if(muted||off)return;let stop=false;const load=()=>api('v3/meetings?'+new URLSearchParams({from:new Date(Date.now()-10*60000).toISOString(),to:new Date(Date.now()+20*60000).toISOString()})).then(r=>{if(!stop)setMeetings(r);}).catch(()=>{}),wake=()=>{if(document.visibilityState==='visible'){setNow(Date.now());load();}};load();const a=setInterval(load,60000);document.addEventListener('visibilitychange',wake);addEventListener('online',load);return()=>{stop=true;clearInterval(a);document.removeEventListener('visibilitychange',wake);removeEventListener('online',load);};},[version,muted,off]);
 useEffect(()=>{const t=setInterval(()=>setNow(Date.now()),5000),other=e=>{if(e.key===DONE)setDone(read(DONE));},demo=e=>{setNow(Date.now());setTest(e.detail);};addEventListener('storage',other);addEventListener('sf-test-alert',demo);addEventListener('pointerdown',unlock);addEventListener('keydown',unlock);return()=>{clearInterval(t);removeEventListener('storage',other);removeEventListener('sf-test-alert',demo);removeEventListener('pointerdown',unlock);removeEventListener('keydown',unlock);};},[]);
 const due=[...(test?[test]:[]),...(muted?[]:dueMeetings(meetings,me,now,done))],keys=due.map(alertKey).join();
 useEffect(()=>{
  // With several tabs open, only the first one to notice makes a sound.
  const fresh=due.filter(m=>m!==test&&!read(SEEN)[alertKey(m)]);if(!fresh.length)return;for(const m of fresh)mark(SEEN,alertKey(m));if(soundOn())chime();if(document.hidden||!document.hasFocus())for(const m of fresh)systemNotice(m);
 },[keys]);
 useEffect(()=>{if(!due.length)return;const flip=setInterval(()=>{if(!document.hidden){if(title.current!==null){document.title=title.current;title.current=null;}return;}title.current??=document.title;document.title=document.title.startsWith('⏰')?title.current:'⏰ '+countdown(due[0].starts_at,Date.now());},1500);return()=>{clearInterval(flip);if(title.current!==null){document.title=title.current;title.current=null;}};},[keys]);
 if(!due.length)return null;
 const close=m=>m===test?setTest(null):setDone(mark(DONE,alertKey(m)));
 return <div className="x-alerts" role="alert" aria-live="assertive">{due.slice(0,3).map(m=><section key={alertKey(m)}><span className="x-alerticon"><BellRing size={19}/></span><div><strong>{countdown(m.starts_at,now)}</strong><p>{m.title}</p><small>{[[m.client_name,m.company].filter(Boolean).join(', '),time(m.starts_at)].filter(Boolean).join(' · ')}</small><footer>{m.meet_url?<a className="x-btn primary" href={'/meet/'+m.slug} target="_blank" rel="noreferrer" onClick={()=>close(m)}><Video size={15}/>Join meeting</a>:<button className="x-btn primary" onClick={()=>{close(m);go('meetings');}}>Open meeting</button>}<button className="x-btn" onClick={()=>close(m)}>Got it</button></footer></div><button className="x-icon" aria-label="Close alert" onClick={()=>close(m)}><X size={16}/></button></section>)}</div>;
}
export function AlertSettings(){
 const {notify,prefs}=useApp(),[sound,set]=useState(soundOn),[state,setState]=useState(canNotify),off=prefs.muted_kinds?.includes('meeting_reminder');
 const allow=async()=>{const r=await askNotify();setState(r);if(r==='granted')notify('Notifications are on for this device');};
 const test=()=>{const start=new Date(Date.now()+5*60000-1000),m={id:'test-'+Date.now(),title:'This is a test alert',client_name:'',company:'SheetFlow',starts_at:start.toISOString(),ends_at:new Date(+start+18e5).toISOString()};dispatchEvent(new CustomEvent('sf-test-alert',{detail:m}));if(sound&&!chime())setTimeout(chime,250);systemNotice(m);};
 return <section className="x-panel"><header><div><h2><BellRing size={17}/>Meeting alerts on this device</h2><p>A popup five minutes before each meeting you attend, while SheetFlow is open in a tab.</p></div></header>{off&&<p className="x-note">Meeting reminders are turned off in Notifications below, so only the test alert will show.</p>}
 <label className="x-inline"><input type="checkbox" checked={sound} onChange={e=>{setSound(e.target.checked);set(e.target.checked);}}/>Play a sound</label>
 <div className="x-mini"><div><strong>Notification outside this tab</strong><small>{{granted:'On. You will see it even when you are in another tab or app.',denied:'Blocked. Allow notifications for this site from the icon beside the web address.',default:'Shows an alert when you are in another tab or app.',unsupported:'This browser does not support it. On iPhone, add SheetFlow to the Home Screen first.'}[state]}</small></div>{state==='default'&&<button className="x-btn" onClick={allow}>Allow</button>}</div><button className="x-btn" onClick={test}>Test alert</button></section>;
}
export function AlertPrompt(){
 const [state,setState]=useState(canNotify),[hide,setHide]=useState(()=>localStorage.getItem('sf-alert-asked')==='1');if(state!=='default'||hide)return null;const stop=()=>{localStorage.setItem('sf-alert-asked','1');setHide(true);};
 return <div className="x-callbar"><BellRing size={18}/><div><strong>Get a notification 5 minutes before meetings</strong><small>Works when you are in another tab or app, while SheetFlow is open.</small></div><button className="x-btn primary" onClick={async()=>{setState(await askNotify());stop();}}>Allow</button><button className="x-btn" onClick={stop}>Not now</button></div>;
}
