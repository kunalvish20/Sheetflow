import {useSyncExternalStore} from 'react';

// One live connection for the whole app. The chat page, the sidebar badge and the bell all read from here,
// so opening a page never opens a second subscription.
const KEEP=240,PAGE=40;
const newKey=()=>crypto.randomUUID?.()||'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g,()=>(crypto.getRandomValues(new Uint8Array(1))[0]%16).toString(16));
export function mergeMessages(list,incoming){
 const by=new Map(list.map(m=>[m.id,m]));for(const m of incoming)by.set(m.id,m);return [...by.values()].sort((a,b)=>a.seq-b.seq);
}
// Only a few hundred messages are kept on the page. Scrolling loads the next part and lets go of the far end.
export const trim=(w,end)=>w.messages.length<=KEEP?w:end==='new'?{...w,messages:w.messages.slice(0,KEEP),newer:true}:{...w,messages:w.messages.slice(-KEEP),older:true};
export function isDnd(prefs,now=new Date()){
 if(prefs?.dnd_until&&new Date(prefs.dnd_until)>now)return true;const f=prefs?.quiet_from?.slice(0,5),t=prefs?.quiet_to?.slice(0,5);if(!f||!t||f===t)return false;
 let at;try{at=new Intl.DateTimeFormat('en-GB',{hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:prefs.time_zone||'Asia/Kolkata'}).format(now);}catch{at=now.toTimeString().slice(0,5);}return f<t?at>=f&&at<t:at>=f||at<t;
}
export function createLive(){
 let state={status:'off',groups:null,settings:{},error:null,online:new Set(),typing:{},windows:{},pending:{},details:{},open:null};
 const subs=new Set(),set=p=>{state={...state,...(typeof p==='function'?p(state):p)};for(const f of subs)f();};
 let ctx=null,channels=[],typingChannel=null,timers=new Set(),poll=null,homeTimer=null,wasDown=false,chain={},acks={},lastTyped=0,detailTimer=null;
 const wait=(f,ms)=>{const t=setTimeout(()=>{timers.delete(t);f();},ms);timers.add(t);return t;};
 const group=(id,p)=>set(s=>({groups:s.groups?.map(g=>g.id===id?{...g,...(typeof p==='function'?p(g):p)}:g)})),win=(id,p)=>set(s=>({windows:{...s.windows,[id]:{...s.windows[id],...(typeof p==='function'?p(s.windows[id]||{messages:[]}):p)}}}));
 const post=(path,body,method='POST')=>ctx.api('v3/chat/'+path,{method,...(body?{body:JSON.stringify(body)}:{})});
 const queueKey=()=>'sf-chat-queue-'+ctx.uid,saveQueue=()=>{try{localStorage.setItem(queueKey(),JSON.stringify(Object.values(state.pending).flat().filter(p=>!p.files?.length&&p.state!=='failed')));}catch{/* storage full: the message still sends, it only will not survive a reload */}};

 async function home(){const me=ctx;/* chat turned off for this person: only notifications use the live connection */if(me.chat===false)return;try{const h=await me.api('v3/chat');if(ctx!==me)return;set({groups:h.groups,settings:h.settings,error:null});}catch(e){if(ctx===me)set({error:e.message});}}
 const homeSoon=()=>{clearTimeout(homeTimer);homeTimer=setTimeout(()=>ctx&&home(),250);};
 async function page(id,q=''){return ctx.api(`v3/chat/groups/${id}/messages?limit=${PAGE}${q}`);}
 async function load(id,around){
  win(id,w=>({loading:true,error:null,messages:w.messages}));
  try{const p=await page(id,around?'&around='+around:'');if(!ctx)return;win(id,{messages:p.messages,older:p.older,newer:p.newer,loading:false,loaded:true});}catch(e){win(id,{loading:false,error:e.message});}
 }
 async function detail(id){try{const d=await ctx.api('v3/chat/groups/'+id);set(s=>({details:{...s.details,[id]:d}}));}catch{/* the panel keeps what it had */}}
 const detailSoon=id=>{clearTimeout(detailTimer);detailTimer=setTimeout(()=>ctx&&state.open===id&&detail(id),500);};
 // After any gap: fresh counters, then only the messages after the last one this browser has.
 async function resync(){
  if(!ctx)return;await home();const id=state.open,w=id&&state.windows[id];if(!w?.loaded||!state.groups?.some(g=>g.id===id))return;
  try{if(!w.newer){const last=w.messages.at(-1)?.seq||0,p=await page(id,'&after='+last);if(p.newer)return load(id);if(p.messages.length)win(id,x=>trim({...x,messages:mergeMessages(x.messages,p.messages)},'old'));}
   // Edits, reactions and deletions made meanwhile, for what is on screen.
   const fresh=await page(id,w.newer?'&around='+(w.messages[Math.floor(w.messages.length/2)]?.seq||1):'');const known=new Set(state.windows[id].messages.map(m=>m.id));win(id,x=>({messages:mergeMessages(x.messages,fresh.messages.filter(m=>known.has(m.id)))}));detail(id);
  }catch{/* tried again on the next reconnect or poll */}
 }
 function receive(m){
  const mine=m.sender_id===ctx.uid,w=state.windows[m.group_id];
  if(mine)dropPending(m.group_id,m.key);
  if(w?.loaded&&!w.newer){const last=w.messages.at(-1)?.seq||0;if(m.seq>last+1&&w.messages.length)page(m.group_id,'&after='+last).then(p=>win(m.group_id,x=>trim({...x,messages:mergeMessages(x.messages,p.messages)},'old'))).catch(()=>{});win(m.group_id,x=>trim({...x,messages:mergeMessages(x.messages,[m])},'old'));}
  const g=state.groups?.find(x=>x.id===m.group_id);if(!g)return homeSoon();if(m.seq<=g.last_seq&&g.last?.seq>=m.seq)return;
  const forMe=!mine&&(m.everyone||m.mentions.includes(ctx.uid));
  group(m.group_id,{last_seq:m.seq,last_at:m.created_at,last:{seq:m.seq,sender_id:m.sender_id,body:m.body.slice(0,120),deleted:false,extra:m.resource?'resource':m.files.length?'file':null},...(mine?{unread:0,mentions:0}:{unread:Math.min(100,g.unread+1),mentions:g.mentions+(forMe?1:0)})});
  if(!mine)ack(m.group_id,0,m.seq);stopTyping(m.group_id,m.sender_id);if(state.open===m.group_id&&(m.resource||m.files.length))detailSoon(m.group_id);
 }
 function change(m){
  win(m.group_id,w=>({messages:w.messages.map(x=>x.id===m.id?m:x.reply?.id===m.id?{...x,reply:{...x.reply,body:m.body.slice(0,160),deleted:m.deleted}}:x)}));
  const g=state.groups?.find(x=>x.id===m.group_id);if(g?.last?.seq===m.seq)group(m.group_id,{last:{...g.last,body:m.body.slice(0,120),deleted:m.deleted}});if(state.open===m.group_id)detailSoon(m.group_id);
 }
 // Reading and delivery are reported together, at most once every moment per group.
 function ack(id,read,delivered){
  const a=acks[id]??={read:0,delivered:0};a.read=Math.max(a.read,read);a.delivered=Math.max(a.delivered,delivered,read);if(a.timer)return;
  a.timer=wait(async()=>{const x={read:a.read,delivered:a.delivered};delete acks[id];try{await post(`groups/${id}/read`,x);}catch{/* sent again with the next message */}},read?350:1500);
 }
 const stopTyping=(id,uid)=>set(s=>{const t={...s.typing[id]};if(!(uid in t))return {};delete t[uid];return {typing:{...s.typing,[id]:t}};});

 // ── Sending ── A message shows at once. Its key makes a repeat harmless, so retrying can never post it twice.
 const pending=(id,f)=>{set(s=>({pending:{...s.pending,[id]:f(s.pending[id]||[])}}));saveQueue();},dropPending=(id,key)=>{if(state.pending[id]?.some(p=>p.key===key))pending(id,l=>l.filter(p=>p.key!==key));},mark=(id,key,p)=>pending(id,l=>l.map(x=>x.key===key?{...x,...p}:x));
 function push(id,p){
  chain[id]=(chain[id]||Promise.resolve()).then(async()=>{
   if(!ctx||!state.pending[id]?.some(x=>x.key===p.key&&x.state!=='failed'))return;if(navigator.onLine===false)return mark(id,p.key,{state:'waiting'});mark(id,p.key,{state:'sending'});
   try{receive(await post(`groups/${id}/messages`,{key:p.key,body:p.body,...(p.reply?{reply_to:p.reply.id}:{}),...(p.resource?{resource_id:p.resource.id}:{}),...(p.files?.length?{files:p.files.map(f=>({path:f.path,filename:f.filename}))}:{}),...(p.kind==='announcement'?{kind:p.kind}:{})}));}
   catch(e){if(e.status&&e.status<500)mark(id,p.key,{state:'failed',error:e.message});else{mark(id,p.key,{state:'waiting'});const n=(p.tries=(p.tries||0)+1);if(n<8)wait(()=>push(id,p),Math.min(30000,1000*2**n));else mark(id,p.key,{state:'failed',error:'Could not reach the server'});}}
  });return chain[id];
 }
 const flush=()=>{for(const [id,l] of Object.entries(state.pending))for(const p of l)if(p.state==='waiting')push(id,p);};
 const act=async(path,body,method)=>{const m=await post(path,body,method);change(m);return m;};

 const online=()=>{ctx?.supabase.realtime.connect();resync();flush();},visible=()=>{if(document.visibilityState==='visible'&&(state.status!=='live'||Date.now()-lastSync>60000)){lastSync=Date.now();resync();flush();}};let lastSync=0;
 async function start(options){
  if(ctx?.uid===options.uid)return;stop();ctx=options;const me=ctx,{supabase,uid}=ctx;set({status:'connecting'});
  try{for(const p of JSON.parse(localStorage.getItem(queueKey())||'[]'))set(s=>({pending:{...s.pending,[p.group_id]:[...(s.pending[p.group_id]||[]),{...p,state:'waiting'}]}}));}catch{localStorage.removeItem(queueKey());}
  await home();if(ctx!==me)return;flush();await supabase.realtime.setAuth();if(ctx!==me)return;
  const feed=supabase.channel('user:'+uid,{config:{private:true}});
  feed.on('broadcast',{event:'message'},x=>receive(x.payload.m)).on('broadcast',{event:'message_update'},x=>change(x.payload.m)).on('broadcast',{event:'notification'},x=>ctx?.onNotification?.(x.payload.n))
   .on('broadcast',{event:'read'},({payload:p})=>{set(s=>{const d=s.details[p.group_id];return d?{details:{...s.details,[p.group_id]:{...d,members:d.members.map(m=>m.id===p.member_id?{...m,read:p.read,delivered:p.delivered}:m)}}}:{};});if(p.member_id===uid){const g=state.groups?.find(x=>x.id===p.group_id);if(g&&p.read>=g.last_seq)group(p.group_id,{unread:0,mentions:0,last_read_seq:p.read});}})
   .on('broadcast',{event:'groups'},({payload:p})=>{if(p.removed)set(s=>{const windows={...s.windows},details={...s.details},pend={...s.pending};delete windows[p.removed];delete details[p.removed];delete pend[p.removed];return {windows,details,pending:pend,groups:s.groups?.filter(g=>g.id!==p.removed)};});homeSoon();if(state.open&&state.open!==p.removed)detailSoon(state.open);})
   .subscribe(s=>{
    if(ctx!==me)return;const live=s==='SUBSCRIBED';set({status:live?'live':'down'});
    if(live){clearInterval(poll);poll=null;if(wasDown){resync();flush();}wasDown=false;}
    // Without a live connection the chat still refreshes, slowly, while someone is looking at it.
    else{wasDown=true;poll??=setInterval(()=>{if(document.visibilityState==='visible'&&navigator.onLine!==false){resync();flush();}},15000);}
   });
  const team=supabase.channel('team',{config:{private:true,presence:{key:uid}}});team.on('presence',{event:'sync'},()=>set({online:new Set(Object.keys(team.presenceState()))})).subscribe(s=>{if(s==='SUBSCRIBED')team.track({at:Date.now()});else set({online:new Set()});});
  channels=[feed,team];addEventListener('online',online);addEventListener('offline',goneOffline);document.addEventListener('visibilitychange',visible);
 }
 const goneOffline=()=>set({status:'down'});
 function stop(){
  if(!ctx)return;for(const c of [...channels,typingChannel])if(c)ctx.supabase.removeChannel(c);channels=[];typingChannel=null;for(const t of timers)clearTimeout(t);timers=new Set();clearInterval(poll);poll=null;clearTimeout(homeTimer);clearTimeout(detailTimer);chain={};acks={};wasDown=false;
  removeEventListener('online',online);removeEventListener('offline',goneOffline);document.removeEventListener('visibilitychange',visible);ctx=null;set({status:'off',groups:null,windows:{},pending:{},details:{},open:null,online:new Set(),typing:{}});
 }
 function open(id){
  if(state.open===id||!ctx)return;if(typingChannel){ctx.supabase.removeChannel(typingChannel);typingChannel=null;}set({open:id});if(!id)return;const w=state.windows[id];
  if(!w?.loaded||w.newer||(w.messages.at(-1)?.seq||0)<(state.groups?.find(g=>g.id===id)?.last_seq||0))load(id);detail(id);
  const ch=typingChannel=ctx.supabase.channel('typing:'+id,{config:{private:true}});
  ch.on('broadcast',{event:'typing'},({payload})=>{const u=payload?.id;if(typeof u!=='string'||u===ctx?.uid)return;const until=Date.now()+4500;set(s=>({typing:{...s.typing,[id]:{...s.typing[id],[u]:until}}}));wait(()=>{if(state.typing[id]?.[u]===until)stopTyping(id,u);},4600);}).subscribe();
 }
 return {
  subscribe:f=>{subs.add(f);return()=>subs.delete(f);},get:()=>state,start,stop,open,reload:id=>load(id),refreshDetail:detail,home:()=>home(),resync,
  async older(id){const w=state.windows[id];if(!w?.older||w.busy)return;win(id,{busy:true});try{const p=await page(id,'&before='+w.messages[0].seq);win(id,x=>trim({...x,messages:mergeMessages(x.messages,p.messages),older:p.older,busy:false},'new'));}catch{win(id,{busy:false});}},
  async newer(id){const w=state.windows[id];if(!w?.newer||w.busy)return;win(id,{busy:true});try{const p=await page(id,'&after='+w.messages.at(-1).seq);win(id,x=>trim({...x,messages:mergeMessages(x.messages,p.messages),newer:p.newer,busy:false},'old'));}catch{win(id,{busy:false});}},
  async jump(id,seq){if(!state.windows[id]?.messages.some(m=>m.seq===seq))await load(id,seq);},latest:id=>state.windows[id]?.newer?load(id):Promise.resolve(),
  seen(id,seq){const g=state.groups?.find(x=>x.id===id);if(!g||seq<=g.last_read_seq&&!g.unread)return;group(id,{unread:0,mentions:0,last_read_seq:Math.max(g.last_read_seq,seq)});ack(id,seq,seq);ctx?.onRead?.(id);},
  send(id,m){const p={key:newKey(),group_id:id,sender_id:ctx.uid,created_at:new Date().toISOString(),state:'sending',kind:'text',files:[],...m};pending(id,l=>[...l,p]);lastTyped=0;return push(id,p);},
  retry(id,key){const p=state.pending[id]?.find(x=>x.key===key);if(p){mark(id,key,{state:'sending',error:null});push(id,{...p,tries:0});}},discard:dropPending,
  edit:(m,body)=>act('messages/'+m.id,{body},'PATCH'),remove:m=>act('messages/'+m.id,null,'DELETE'),pin:(m,on)=>act(`messages/${m.id}/pin`,{on}),
  // Reactions show at once and go back if the server refuses.
  async react(m,emoji,on){const uid=ctx.uid,list=m.reactions.map(r=>r.emoji===emoji?{...r,by:on?[...new Set([...r.by,uid])]:r.by.filter(x=>x!==uid)}:r);if(on&&!m.reactions.some(r=>r.emoji===emoji))list.push({emoji,by:[uid]});change({...m,reactions:list.filter(r=>r.by.length)});try{await act(`messages/${m.id}/react`,{emoji,on});}catch(e){change(m);throw e;}},
  notifyMode:(id,mode)=>{group(id,{notify:mode});return post(`groups/${id}/notify`,{mode},'PUT');},
  typing(){if(!typingChannel||typingChannel.state!=='joined'||Date.now()-lastTyped<2500)return;lastTyped=Date.now();typingChannel.send({type:'broadcast',event:'typing',payload:{id:ctx.uid}});}
 };
}
export const live=createLive();
export const useLive=()=>useSyncExternalStore(live.subscribe,live.get,live.get);
