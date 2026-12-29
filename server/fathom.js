import express from 'express';
import {createHmac,timingSafeEqual} from 'node:crypto';
import {makeCallAI} from './call-ai.js';
import {OFF} from './access.js';

const API='https://api.fathom.ai/external/v1',UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,STEP='Meeting insights need one database step: run supabase/migrations/20270101_fathom_meetings.sql in the Supabase SQL Editor.';
const text=(v,n)=>String(v??'').trim().slice(0,n),mailOf=v=>text(v,254).toLowerCase(),web=v=>/^https:\/\/[^\s"<>]+$/i.test(String(v||''))?String(v).slice(0,1000):'';
const seconds=v=>{const p=String(v||'').split(':').map(Number);return p.length===3&&p.every(Number.isFinite)?p[0]*3600+p[1]*60+p[2]:0;};
// The same room opened with ?authuser=1 or in capitals is still the same meeting.
export const roomOf=v=>{try{const u=new URL(v);return (u.hostname.replace(/^www\./,'')+u.pathname).toLowerCase().replace(/\/+$/,'');}catch{return '';}};
export function verifyHook({secret,id,at,signature,body,now=Date.now()}){
 if(!secret||!id||!/^\d+$/.test(at||'')||Math.abs(now/1000-Number(at))>300)return false;const want=createHmac('sha256',Buffer.from(String(secret).replace(/^whsec_/,''),'base64')).update(`${id}.${at}.`).update(body).digest();
 return String(signature||'').split(' ').some(s=>{const got=Buffer.from(s.split(',')[1]||'','base64');return got.length===want.length&&timingSafeEqual(got,want);});
}
export function cleanMeeting(m){
 if(!Number.isSafeInteger(m?.recording_id)||m.recording_id<=0)return null;const start=new Date(m.recording_start_time||m.scheduled_start_time||m.created_at),end=new Date(m.recording_end_time||m.scheduled_end_time||'');if(isNaN(start))return null;
 const lines=Array.isArray(m.transcript)?m.transcript.slice(0,20000).map(l=>({speaker:text(l?.speaker?.display_name,100)||'Speaker',at:seconds(l?.timestamp),text:text(l?.text,4000)})).filter(l=>l.text):[];
 return {recording_id:m.recording_id,title:text(m.meeting_title||m.title,200)||'Meeting',url:web(m.share_url)||web(m.url),meeting_url:web(m.meeting_url)||null,started_at:start.toISOString(),ended_at:isNaN(end)?null:end.toISOString(),language:text(m.transcript_language,20),recorded_by:mailOf(m.recorded_by?.email),
  invitees:(Array.isArray(m.calendar_invitees)?m.calendar_invitees:[]).slice(0,100).map(i=>({name:text(i?.name||i?.matched_speaker_display_name,100),email:mailOf(i?.email),external:i?.is_external===true})).filter(i=>i.name||i.email),
  transcript:lines.length?lines:null,summary:text(m.default_summary?.markdown_formatted,30000),action_items:(Array.isArray(m.action_items)?m.action_items:[]).slice(0,100).map(a=>({text:text(a?.description,300),done:a?.completed===true,who:text(a?.assignee?.name||a?.assignee?.email,100),at:seconds(a?.recording_timestamp)})).filter(a=>a.text)};
}

export function createFathom({env,service,auth,wrap,fail,check:base,push={soon(){}}}){
 const ai=makeCallAI({env}),from=t=>service.from(t),key=()=>env.FATHOM_API_KEY||'';
 const check=r=>{try{return base(r);}catch(e){if(e.code==='MIGRATION')throw Object.assign(Error(STEP),{status:503,code:'FATHOM_MIGRATION'});throw e;}},rpc=async(n,a)=>check(await service.rpc(n,a)),uuid=v=>{if(!UUID.test(String(v||'')))throw fail(400,'Record is not valid');return v;};
 const state=async()=>check(await from('sf_fathom').select('*').eq('id',1).single()),save=p=>from('sf_fathom').update({...p,updated_at:new Date().toISOString()}).eq('id',1).then(check);
 async function api(path,{method='GET',body}={}){
  let r;try{r=await fetch(API+path,{method,headers:{'X-Api-Key':key(),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(25000)});}catch{throw fail(502,'Fathom could not be reached. Try again.');}
  if(!r.ok)throw Object.assign(fail(502,{401:'The Fathom API key is not valid.',429:'Fathom is busy. Try again in a minute.'}[r.status]||'Fathom did not accept the request ('+r.status+').'),{fathom:r.status});return r.status===204?null:r.json().catch(()=>null);
 }

 // ── Which lead is it? ── The same meeting link first, then the invited guests, then a lead's email address. Never a guess between two leads.
 async function match(m,members){
  const own=new Set(members.flatMap(x=>x.mails)),outside=[...new Set(m.invitees.filter(i=>i.email&&!own.has(i.email)).map(i=>i.email))],at=new Date(m.started_at).getTime(),around=h=>[new Date(at-h*36e5).toISOString(),new Date(at+h*36e5).toISOString()],[a,b]=around(6);
  const near=check(await from('sf_meetings').select('id,lead_id,meet_url,guests,starts_at,organizer_id,attendee_id').neq('status','cancelled').gte('starts_at',a).lte('starts_at',b).limit(500)),room=roomOf(m.meeting_url),gap=x=>Math.abs(new Date(x.starts_at)-at);
  const best=l=>l.sort((x,y)=>gap(x)-gap(y))[0],byLink=room&&best(near.filter(x=>x.meet_url&&roomOf(x.meet_url)===room)),byGuest=!byLink&&best(near.filter(x=>gap(x)<36e5&&(x.guests||[]).some(g=>outside.includes(mailOf(g.email))))),hit=byLink||byGuest||null;
  const people=[...new Set([...members.filter(x=>x.mails.includes(m.recorded_by)||m.invitees.some(i=>x.mails.includes(i.email))).map(x=>x.id),...(hit?[hit.organizer_id,hit.attendee_id]:[])])];
  let lead=hit?.lead_id||null,by=lead?byLink?'link':'guest':null;
  if(!lead&&outside.length){const l=check(await from('sf_leads').select('id,owner_id').in('email',outside).is('archived_at',null).limit(20)),mine=l.filter(x=>people.includes(x.owner_id)),one=l.length===1?l[0]:mine.length===1?mine[0]:null;if(one){lead=one.id;by='email';}}
  return {people,meeting_id:hit?.id||null,lead_id:lead,linked_by:by,outside:outside.length>0};
 }
 const team=async()=>{const [m,g]=await Promise.all([from('sf_members').select('id,name,email,role,status').then(check),from('sf_google_accounts').select('member_id,email').then(check)]);return m.map(x=>({...x,mails:[mailOf(x.email),...g.filter(y=>y.member_id===x.id&&y.email).map(y=>mailOf(y.email))]}));};
 const note=async(row,owner)=>{if(row.lead_id&&owner)await from('sf_activities').insert({owner_id:owner,lead_id:row.lead_id,kind:'meeting',status:'recorded',detail:row.title,metadata:{fathom:row.id},created_at:row.started_at});};
 async function store(raw,members){
  const m=cleanMeeting(raw);if(!m)return null;const old=check(await from('sf_fathom_meetings').select('id,lead_id,transcript,ai_status,hidden_at').eq('recording_id',m.recording_id).maybeSingle());
  // A second delivery only fills in what was missing. A lead chosen by a person is never replaced.
  if(old){const p={...(m.transcript&&!old.transcript?{transcript:m.transcript,...(old.lead_id&&old.ai_status==='none'&&ai.claudeReady()?{ai_status:'queued',ai_next:new Date().toISOString()}:{})}:{}),...(m.summary?{summary:m.summary}:{}),...(m.action_items.length?{action_items:m.action_items}:{})};if(Object.keys(p).length)check(await from('sf_fathom_meetings').update(p).eq('id',old.id));return null;}
  const {outside,...found}=await match(m,members),want=m.transcript&&ai.claudeReady()&&(found.lead_id||outside),ins=await from('sf_fathom_meetings').insert({...m,...found,ai_status:want?'queued':'none'}).select('id,title,lead_id,started_at,ended_at,people').single();
  if(ins.error?.code==='23505')return null;const row=check(ins);await note(row,row.people[0]||members.find(x=>x.role==='admin')?.id);
  // Old meetings from the first import do not ring anyone.
  if(Date.now()-new Date(row.ended_at||row.started_at)<864e5){const lead=row.lead_id?check(await from('sf_leads').select('name,company').eq('id',row.lead_id).maybeSingle()):null,to=members.filter(x=>x.status==='active'&&(x.role==='admin'||row.people.includes(x.id)));
   await Promise.all(to.map(x=>rpc('sf_notify',{p_to:x.id,p_actor:null,p_kind:'meeting_notes',p_detail:`Meeting recorded: ${row.title}${lead?` (${lead.name||lead.company})`:'. Choose its lead'}`,p_link:'#/meeting-insights?item='+row.id,p_lead:row.lead_id,p_dedupe:'fathom:'+m.recording_id})));push.soon();}
  return row;
 }
 async function sync(){
  const s=await state(),since=new Date(s.last_sync?new Date(s.last_sync).getTime()-2*864e5:Date.now()-30*864e5).toISOString(),began=Date.now(),members=await team();let cursor='',added=0,done=false;
  try{for(let page=0;page<8&&Date.now()-began<35000;page++){const d=await api('/meetings?'+new URLSearchParams({include_transcript:'true',include_summary:'true',include_action_items:'true',created_after:since,...(cursor?{cursor}:{})}));for(const m of d?.items||[])if(await store(m,members))added++;cursor=d?.next_cursor||'';if(!cursor){done=true;break;}}
   await save({...(done?{last_sync:new Date(began).toISOString()}:{}),last_error:''});return {added,more:!done};}catch(e){await save({last_error:String(e.message).slice(0,200)});throw e;}
 }
 // One run at a time, even with several people on the page.
 const turn=async minutes=>key()&&check(await from('sf_fathom').update({sync_at:new Date().toISOString()}).eq('id',1).lt('sync_at',new Date(Date.now()-minutes*60000).toISOString()).select('id')).length>0;
 async function work(limit=1){
  if(!ai.claudeReady())return 0;const day=await from('sf_fathom_meetings').select('id',{count:'exact',head:true}).gte('ai_at',new Date(Date.now()-864e5).toISOString());if((day.count||0)>=50)return 0;
  const jobs=check(await from('sf_fathom_meetings').select('*').eq('ai_status','queued').lte('ai_next',new Date().toISOString()).order('ai_next').limit(limit));let n=0;
  await Promise.all(jobs.map(async j=>{const lock=check(await from('sf_fathom_meetings').update({ai_next:new Date(Date.now()+120000).toISOString(),ai_at:new Date().toISOString()}).eq('id',j.id).eq('ai_attempts',j.ai_attempts).eq('ai_status','queued').lte('ai_next',new Date().toISOString()).select('id'));if(!lock.length)return;
   try{const lead=j.lead_id?check(await from('sf_leads').select('name,company').eq('id',j.lead_id).maybeSingle()):null,settings=check(await from('sf_workspace').select('call_settings').eq('id',1).single()).call_settings||{};
    check(await from('sf_fathom_meetings').update({insights:await ai.meeting(j,lead,settings.language),ai_status:'done',ai_error:''}).eq('id',j.id));n++;}
   catch(e){const tries=j.ai_attempts+1,again=tries<4&&e.retry!==false&&e.status!==401;console.error('Meeting insights:',e.name,e.status||'');await from('sf_fathom_meetings').update({ai_attempts:tries,ai_error:e.status===401?'The Claude API key is not valid.':String(e.message).slice(0,200),...(again?{ai_next:new Date(Date.now()+60000*2**tries).toISOString()}:{ai_status:'failed'})}).eq('id',j.id);}}));
  return n;
 }
 const tick=async()=>{if(!key())return null;try{return {sync:await turn(10)?await sync():null,insights:await work(2)};}catch(e){return e.code==='FATHOM_MIGRATION'?null:{error:String(e.message).slice(0,120)};}};

 // ── Fathom calls this when a meeting is ready ── The signature is checked over the exact bytes that arrived.
 const hook=[express.raw({type:()=>true,limit:'4mb'}),wrap(async(req,res)=>{
  const s=await state(),body=Buffer.isBuffer(req.body)?req.body:Buffer.alloc(0);if(!verifyHook({secret:s.webhook_secret,id:req.get('webhook-id'),at:req.get('webhook-timestamp'),signature:req.get('webhook-signature'),body}))throw fail(401,'Signature is not valid');
  let m;try{m=JSON.parse(body.toString('utf8'));}catch{throw fail(400,'Body is not valid');}await store(m,await team());res.json({ok:true});
 })];

 const r=express.Router(),isAdmin=req=>req.member.role==='admin',admin=(req,res,next)=>isAdmin(req)?next():next(fail(403,'Admin access required.')),scope=async req=>req.scope??=await rpc('sf_scope',{p_uid:req.uid});
 r.use(auth,(req,res,next)=>req.perms.includes('use_meetings')?next():next(fail(403,OFF)));
 const LIST='id,title,url,started_at,ended_at,recorded_by,people,invitees,lead_id,meeting_id,linked_by,insights,ai_status,ai_error,hidden_at';
 // The query itself can be awaited, so the list of people is read first and the query is never returned from an async function.
 const people=async req=>isAdmin(req)?null:scope(req),mine=(ids,q)=>ids?q.overlaps('people',ids):q;
 const names=async rows=>{const ids=[...new Set(rows.map(x=>x.lead_id).filter(Boolean))],l=ids.length?check(await from('sf_leads').select('id,name,company,email,phone').in('id',ids)):[];return rows.map(x=>({...x,lead:l.find(y=>y.id===x.lead_id)||null}));};
 const one=async(req,id)=>{const m=check(await mine(await people(req),from('sf_fathom_meetings').select('*').eq('id',uuid(id))).maybeSingle());if(!m)throw fail(404,'Meeting not found');return m;};
 r.get('/',wrap(async(req,res)=>{
  const [s,ids]=await Promise.all([state(),people(req)]),o=Math.max(0,Number(req.query.offset)||0);let q=mine(ids,from('sf_fathom_meetings').select(LIST,{count:'exact'}));
  if(req.query.lead)q=q.eq('lead_id',uuid(req.query.lead));q=req.query.tab==='hidden'?q.not('hidden_at','is',null):q.is('hidden_at',null);if(req.query.tab==='unlinked')q=q.is('lead_id',null);
  const x=await q.order('started_at',{ascending:false}).range(o,o+49);if(x.error)check(x);res.json({connected:!!key(),live:!!s.webhook_id,claude:ai.claudeReady(),last_sync:s.last_sync,...(isAdmin(req)?{error:s.last_error}:{}),rows:await names(x.data),total:x.count});
 }));
 // While someone looks at the page: fetch new meetings now and then, and move waiting insights forward.
 r.post('/process',wrap(async(req,res)=>{const added=await turn(10)?(await sync().catch(()=>({added:0}))).added:0;res.json({added,insights:await work(1)});}));
 r.post('/connect',admin,wrap(async(req,res)=>{
  if(!key())throw fail(503,'Add FATHOM_API_KEY in Vercel first, then redeploy.');const s=await state(),got=await sync();let live=!!s.webhook_id,warning=null;await save({sync_at:new Date().toISOString()});
  if(!live){const site=(env.APP_URL||'').replace(/\/$/,'');
   if(!/^https:\/\//.test(site))warning='New meetings arrive when someone opens this page. For instant delivery, set APP_URL in Vercel to your https address and connect again.';
   else{const make=triggered_for=>api('/webhooks',{method:'POST',body:{destination_url:site+'/api/fathom/hook',triggered_for,include_transcript:true,include_summary:true,include_action_items:true}}),basic=['my_recordings','shared_external_recordings'];
    // The team options exist only on Fathom team plans.
    let h;try{h=await make([...basic,'my_shared_with_team_recordings','shared_team_recordings']);}catch(e){if(e.fathom!==400)throw e;h=await make(basic);}
    if(!h?.secret)throw fail(502,'Fathom did not return the webhook details. Try again.');await save({webhook_id:String(h.id),webhook_secret:h.secret});live=true;}}
  await from('sf_audit').insert({actor_id:req.uid,action:'connect',entity:'meeting',summary:`Fathom connected, ${got.added} meetings added`});res.json({...got,live,warning});
 }));
 r.delete('/connect',admin,wrap(async(req,res)=>{const s=await state();if(s.webhook_id&&key())await api('/webhooks/'+encodeURIComponent(s.webhook_id),{method:'DELETE'}).catch(e=>{if(e.fathom!==404)throw e;});await save({webhook_id:null,webhook_secret:null});await from('sf_audit').insert({actor_id:req.uid,action:'disconnect',entity:'meeting',summary:'Fathom instant delivery turned off'});res.json({ok:true});}));
 r.get('/:id',wrap(async(req,res)=>res.json((await names([await one(req,req.params.id)]))[0])));
 r.patch('/:id',wrap(async(req,res)=>{
  const m=await one(req,req.params.id),b=req.body,p={};if('hidden' in b)p.hidden_at=b.hidden?new Date().toISOString():null;
  if('lead_id' in b){p.lead_id=b.lead_id?uuid(b.lead_id):null;p.linked_by=p.lead_id?'person':null;if(p.lead_id&&!await rpc('sf_sees_lead',{p_uid:req.uid,p_lead:p.lead_id}))throw fail(404,'Lead not available');if(p.lead_id&&m.transcript&&m.ai_status==='none'&&ai.claudeReady())Object.assign(p,{ai_status:'queued',ai_next:new Date().toISOString()});}
  if(!Object.keys(p).length)throw fail(400,'Nothing to change');check(await from('sf_fathom_meetings').update(p).eq('id',m.id));if(p.lead_id&&p.lead_id!==m.lead_id)await note({...m,...p},req.uid);res.json({ok:true});
 }));
 r.post('/:id/insights',wrap(async(req,res)=>{const m=await one(req,req.params.id);if(!ai.claudeReady())throw fail(503,'Claude is not set up. Add ANTHROPIC_API_KEY on the server.');if(!m.transcript)throw fail(409,'Fathom has not sent the transcript yet.');if(m.ai_status==='queued')throw fail(409,'The insights are already being made.');check(await from('sf_fathom_meetings').update({ai_status:'queued',ai_attempts:0,ai_error:'',ai_next:new Date().toISOString()}).eq('id',m.id));res.json({ok:true});}));
 return {web:r,hook,tick,ready:()=>!!key()};
}
