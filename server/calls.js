import express from 'express';
import {createHash,randomBytes,randomInt,randomUUID} from 'node:crypto';
import {cleanPhone,cleanRow} from './clean.js';
import {makeCallAI,transcriptText} from './call-ai.js';
import {OFF} from './access.js';

const BUCKET='sheetflow-calls',MAX=50*1024*1024,UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const AUDIO={mp3:'audio/mpeg',mpeg:'audio/mpeg',mpga:'audio/mpeg',m4a:'audio/mp4',mp4:'audio/mp4',aac:'audio/aac',amr:'audio/amr',ogg:'audio/ogg',opus:'audio/ogg',wav:'audio/wav','3gp':'audio/3gpp','3gpp':'audio/3gpp',flac:'audio/flac',webm:'audio/webm'};
const LETTERS='ABCDEFGHJKMNPQRSTUVWXYZ23456789',hash=v=>createHash('sha256').update(String(v)).digest('hex');
export const DEFAULTS={recording:false,ai:false,retention_days:90,daily_limit:100,min_seconds:20,language:'hinglish'};
export const settingsOf=s=>({...DEFAULTS,...(s||{})});
// A renamed file is rejected: the first bytes must be a real audio format.
export function isAudio(b){const s=b.subarray(0,12).toString('latin1');return s.startsWith('ID3')||(b[0]===0xff&&(b[1]&0xe0)===0xe0)||s.slice(4,8)==='ftyp'||s.startsWith('#!AMR')||s.startsWith('OggS')||(s.startsWith('RIFF')&&s.slice(8)==='WAVE')||s.startsWith('fLaC')||b.subarray(0,4).toString('hex')==='1a45dfa3';}
const RESULT={answered:1,no_answer:1,missed:1,declined:1};

export function createCalls({env,service,auth,wrap,fail,check:base,push={soon(){}}}){
 const ai=makeCallAI({env}),from=t=>service.from(t);
 const check=r=>{try{return base(r);}catch(e){if(e.code==='MIGRATION')throw Object.assign(Error('Calls need one database step: run supabase/migrations/20261229_phone_calls.sql in the Supabase SQL Editor.'),{status:503,code:'CALLS_MIGRATION'});throw e;}};
 const rpc=async(n,a)=>check(await service.rpc(n,a)),uuid=v=>{if(!UUID.test(String(v||'')))throw fail(400,'Record is not valid');return v;},text=(v,n)=>String(v??'').trim().slice(0,n);
 const settings=async()=>settingsOf(check(await from('sf_workspace').select('call_settings').eq('id',1).single()).call_settings);
 const scope=async req=>req.scope??=await rpc('sf_scope',{p_uid:req.uid});
 const audit=(uid,action,summary,after=null)=>from('sf_audit').insert({actor_id:uid,action,entity:'call',summary,after});

 // ── Recordings ──
 const extOf=n=>String(n||'').split('.').pop().toLowerCase();
 async function uploadLink(call,body,hand=false){
  const s=await settings();if(!s.recording)throw fail(403,'Call recording is turned off by your admin.');const ext=extOf(body.filename);if(!AUDIO[ext])throw fail(400,'Use an audio file such as MP3, M4A, AMR, OGG or WAV.');
  if(!(Number(body.size)>0)||Number(body.size)>MAX)throw fail(400,'The recording must be 50 MB or smaller');if(call.recording_status==='uploaded')throw fail(409,'This call already has a recording');
  const path=`${call.member_id}/${call.id}/${hand?'hand-':''}${randomUUID()}.${ext}`,x=check(await service.storage.from(BUCKET).createSignedUploadUrl(path));return {path,url:x.signedUrl,token:x.token,bucket:BUCKET,mime:AUDIO[ext]};
 }
 async function finishUpload(call,body){
  const path=String(body.path||'');if(!path.startsWith(`${call.member_id}/${call.id}/`)||path.includes('..'))throw fail(400,'Recording is not valid');if(call.recording_status==='uploaded')return call;
  const signed=check(await service.storage.from(BUCKET).createSignedUrl(path,60)),r=await fetch(signed.signedUrl,{headers:{Range:'bytes=0-1023'},signal:AbortSignal.timeout(15000)});if(!r.ok)throw fail(400,'The upload did not finish. Try again.');
  const size=Number(r.headers.get('content-range')?.split('/')[1]||r.headers.get('content-length')||0),head=Buffer.from(await r.arrayBuffer()).subarray(0,1024);
  if(size>MAX||!isAudio(head)){await service.storage.from(BUCKET).remove([path]);throw fail(400,'This file is not a supported audio recording');}
  const s=await settings(),want=s.ai&&ai.speechReady()&&call.duration>=s.min_seconds;
  return check(await from('sf_phone_calls').update({recording_status:'uploaded',path,mime:AUDIO[extOf(path)],size,ai_status:want?'queued':'none',ai_next:new Date().toISOString(),ai_attempts:0,ai_error:''}).eq('id',call.id).select().single());
 }

 // ── Text and summary: small steps, so no request waits for a whole call ──
 async function step(call,s){
  const save=p=>from('sf_phone_calls').update(p).eq('id',call.id).then(check),soon=sec=>new Date(Date.now()+sec*1000).toISOString();
  if(call.ai_status==='queued'){
   if(!ai.speechReady())return save({ai_next:soon(3600)});
   const day=await from('sf_phone_calls').select('id',{count:'exact',head:true}).gte('ai_at',new Date(Date.now()-864e5).toISOString());if((day.count||0)>=s.daily_limit)return save({ai_next:soon(3600),ai_error:'Waiting: today\'s summary limit is reached'});
   const signed=check(await service.storage.from(BUCKET).createSignedUrl(call.path,120)),r=await fetch(signed.signedUrl,{signal:AbortSignal.timeout(30000)});if(!r.ok)throw Object.assign(Error('The recording could not be read'),{retry:true});
   return save({ai_status:'transcribing',ai_job:await ai.startTranscript(Buffer.from(await r.arrayBuffer()),extOf(call.path)),ai_at:new Date().toISOString(),ai_next:soon(20),ai_error:''});
  }
  if(call.ai_status==='transcribing'){if(Date.now()-new Date(call.ai_at)>864e5)throw Object.assign(Error('Speech to text did not finish in a day'),{retry:false});const t=await ai.readTranscript(call.ai_job);if(!t)return save({ai_next:soon(20)});if(!t.lines.length)return save({ai_status:'done',transcript:t,ai_error:'No speech was found in this recording'});call={...call,ai_status:'transcribed',transcript:t};await save({ai_status:'transcribed',transcript:t,ai_next:soon(ai.claudeReady()?90:3600)});}
  if(call.ai_status==='transcribed'&&ai.claudeReady()){const v=check(await from('sf_v_phone_calls').select('direction,started_at,duration,member_name,lead_name,company').eq('id',call.id).single());return save({ai_status:'done',summary:await ai.summarize(v,call.transcript,s.language),ai_error:'',ai_attempts:0});}
  if(call.ai_status==='transcribed')return save({ai_next:soon(3600)});
 }
 async function work(limit=2){
  const s=await settings();if(!s.ai)return 0;const jobs=await rpc('sf_claim_call_jobs',{p_limit:limit});
  await Promise.all(jobs.map(j=>step(j,s).catch(async e=>{const n=j.ai_attempts+1,again=e.retry!==false&&n<4&&(e.retry||e.status>=500||e.status===429||e.name==='TimeoutError'||e.constructor?.name?.includes('Connection')||e instanceof SyntaxError);console.error('Call AI:',e.name,e.status||'');await from('sf_phone_calls').update({ai_attempts:n,ai_error:String(e.message).slice(0,200),...(again?{ai_next:new Date(Date.now()+60000*2**n).toISOString()}:{ai_status:'failed'})}).eq('id',j.id);})));return jobs.length;
 }
 async function expire(){const s=await settings();if(!s.retention_days)return 0;const old=check(await from('sf_phone_calls').select('id,path').eq('recording_status','uploaded').lt('created_at',new Date(Date.now()-s.retention_days*864e5).toISOString()).limit(100)).filter(x=>x.path);if(!old.length)return 0;check(await service.storage.from(BUCKET).remove(old.map(x=>x.path)));check(await from('sf_phone_calls').update({recording_status:'deleted',path:null}).in('id',old.map(x=>x.id)));return old.length;}
 // A missing migration must not stop the other background work.
 const tick=async()=>{try{const alerts=await rpc('sf_phone_alerts',{});return {alerts,expired:await expire(),jobs:await work(4)};}catch(e){return e.code==='CALLS_MIGRATION'?null:{error:String(e.message).slice(0,120)};}};
 const process=wrap(async(req,res)=>res.json({jobs:await work(1)}));
 // A call can come from a lead that belongs to someone else: the call is shown, that lead's details are not.
 const mask=async(uid,rows)=>{const ids=[...new Set(rows.map(r=>r.lead_id))];if(!ids.length)return rows;const hidden=new Set(await rpc('sf_hidden_leads',{p_uid:uid,p_leads:ids}));return rows.map(r=>hidden.has(r.lead_id)?{...r,lead_name:'Lead of another person',company:'',stage:null,hidden:true}:r);};

 // ── Phone app ──
 const phone=express.Router(),tries=new Map();setInterval(()=>tries.clear(),60000).unref();
 phone.post('/pair',wrap(async(req,res)=>{
  const n=(tries.get(req.ip)||0)+1;tries.set(req.ip,n);if(n>10)throw fail(429,'Too many attempts. Wait a minute.');
  const code=text(req.body.code,20).toUpperCase().replace(/[^A-Z0-9]/g,''),row=check(await from('sf_phone_codes').delete().eq('code_hash',hash(code)).select())[0];if(!row||new Date(row.expires_at)<new Date())throw fail(400,'This code is wrong or expired. Get a new one from Calls → Phones.');
  const m=check(await from('sf_members').select('id,name,email,status').eq('id',row.member_id).single());if(m.status!=='active')throw fail(403,'Your account needs admin approval.');
  const token=randomBytes(32).toString('base64url'),p=check(await from('sf_phones').insert({member_id:m.id,token_hash:hash(token),name:text(req.body.name,80)||'Android phone',android:text(req.body.android,20),app_version:text(req.body.app_version,20)}).select('id,name').single());
  await audit(m.id,'connect phone',p.name);res.json({token,name:m.name||m.email,phone:p.name});
 }));
 phone.use(wrap(async(req,res,next)=>{
  const t=req.headers.authorization?.match(/^Bearer ([\w-]{30,})$/)?.[1],p=t&&check(await from('sf_phones').select('*').eq('token_hash',hash(t)).is('revoked_at',null).maybeSingle());if(!p)throw Object.assign(fail(401,'This phone is not connected. Connect it again with a new code.'));
  const [x,on]=await Promise.all([from('sf_members').select('id,name,email,status').eq('id',p.member_id).single(),service.rpc('sf_may',{p_uid:p.member_id,p_perm:'use_calls'})]),m=check(x);if(m.status!=='active')throw fail(403,'Your account is not active.');if(on.data===false)throw fail(403,OFF);req.phone=p;req.uid=m.id;req.member=m;
  if(Date.now()-new Date(p.last_seen)>60000||typeof req.body?.recording_ready==='boolean')await from('sf_phones').update({last_seen:new Date().toISOString(),...(req.body?.app_version?{app_version:text(req.body.app_version,20)}:{}),...(typeof req.body?.recording_ready==='boolean'?{recording_ready:req.body.recording_ready}:{})}).eq('id',p.id);next();
 }));
 const mine=async req=>{const c=check(await from('sf_phone_calls').select('*').eq('id',uuid(req.params.id)).eq('member_id',req.uid).maybeSingle());if(!c)throw fail(404,'Call not found');return c;};
 phone.post('/calls',wrap(async(req,res)=>{
  const list=req.body.calls;if(!Array.isArray(list)||list.length>200)throw fail(400,'Send up to 200 calls at a time');
  const good=[],bad=[];for(const c of list){const n=cleanPhone(c.number),at=new Date(c.started_at);if(!n.ok||!n.phone||isNaN(at)||at>Date.now()+6e5||at<Date.now()-60*864e5||!['in','out'].includes(c.direction)||!RESULT[c.result])bad.push({key:text(c.key,80),status:'ignored'});else good.push({key:text(c.key,80),number:n.phone,direction:c.direction,result:c.result,started_at:at.toISOString(),duration:Math.max(0,Math.min(86400,Math.round(Number(c.duration)||0)))});}
  const saved=good.length?await rpc('sf_record_calls',{p_phone:req.phone.id,p_calls:good}):[],s=await settings();res.json({results:[...saved,...bad],recording:s.recording});
 }));
 phone.post('/calls/:id/upload',wrap(async(req,res)=>res.json(await uploadLink(await mine(req),req.body))));
 phone.post('/calls/:id/uploaded',wrap(async(req,res)=>{await finishUpload(await mine(req),req.body);res.json({ok:true});}));
 phone.post('/process',process);
 phone.post('/calls/:id/not-found',wrap(async(req,res)=>{const c=await mine(req);if(c.recording_status==='waiting')check(await from('sf_phone_calls').update({recording_status:'not_found'}).eq('id',c.id));res.json({ok:true});}));
 phone.post('/calls/:id/note',wrap(async(req,res)=>{const c=await mine(req),note=text(req.body.note,2000);check(await from('sf_phone_calls').update({note}).eq('id',c.id));if(note&&note!==c.note)check(await from('sf_notes').insert({lead_id:c.lead_id,author_id:req.uid,body:note}));res.json({ok:true});}));
 const CARD='id,lead_id,lead_name,company,stage,phone,direction,result,started_at,duration,conversation_no,needs_callback,recording_status,ai_status,summary,note,member_name';
 const brief=c=>({...c,summary:c.summary?.headline||'',next_step:c.summary?.next_step||''});
 phone.get('/home',wrap(async(req,res)=>{
  const day=new Date(new Date().toLocaleDateString('en-CA',{timeZone:'Asia/Kolkata'})+'T00:00:00+05:30').toISOString(),mineV=()=>from('sf_v_phone_calls').select(CARD).eq('member_id',req.uid);
  const [recent,missed,today,s,rep]=await Promise.all([mineV().order('started_at',{ascending:false}).limit(60).then(check),mineV().eq('needs_callback',true).order('started_at',{ascending:false}).limit(50).then(check),from('sf_phone_calls').select('result,duration').eq('member_id',req.uid).gte('started_at',day).then(check),settings(),rpc('sf_call_report',{p_uid:req.uid,p_from:day,p_to:new Date().toISOString()})]);
  const me=rep.people.find(p=>p.id===req.uid)||{};const [callback,latest]=[await mask(req.uid,missed),await mask(req.uid,recent)];res.json({name:req.member.name||req.member.email,recording:s.recording,today:{calls:today.length,answered:today.filter(c=>c.result==='answered').length,missed:today.filter(c=>['missed','declined'].includes(c.result)).length,talk:today.reduce((a,c)=>a+c.duration,0)},month:{won:me.month_won||0,revenue:Number(me.month_revenue||0),target:Number(me.target||0)},missed:callback.map(brief),recent:latest.map(brief)});
 }));
 // What to know before speaking: who it is, their stage, and what was said before.
 async function context(uid,number){
  const n=cleanPhone(number);if(!n.ok||!n.phone)return {known:false};const id=await rpc('sf_lead_for_number',{p_uid:uid,p_number:n.phone});if(!id)return {known:false,number:n.phone};
  if(!await rpc('sf_sees_lead',{p_uid:uid,p_lead:id}))return {known:true,limited:true,number:n.phone};
  const [l,calls]=await Promise.all([from('sf_v_leads').select('id,name,company,stage,deal_value,follow_up_at,owner_name').eq('id',id).single().then(check),from('sf_v_phone_calls').select(CARD).eq('lead_id',id).order('started_at',{ascending:false}).limit(30).then(check)]);
  return {known:true,number:n.phone,lead:l,conversations:calls.filter(c=>c.result==='answered').length,talk:calls.reduce((a,c)=>a+c.duration,0),calls:calls.map(brief)};
 }
 phone.get('/context',wrap(async(req,res)=>res.json(await context(req.uid,req.query.number))));
 phone.post('/leads',wrap(async(req,res)=>{if((await service.rpc('sf_may',{p_uid:req.uid,p_perm:'add_leads'})).data===false)throw fail(403,OFF);const c=cleanRow({row_no:1,name:req.body.name,company:req.body.company,phone:req.body.number});if(c.error)throw fail(400,c.error);if(!c.name)throw fail(400,'Enter a name');if(await rpc('sf_find_duplicate',{p_phone:c.phone,p_email:'',p_company:null,p_match_company:false}))throw fail(409,'This number is already in the CRM.');const l=check(await from('sf_leads').insert({owner_id:req.uid,name:c.name,company:c.company,phone:c.phone,source:'Phone call'}).select('id').single());await audit(req.uid,'create lead',c.name+' added from the phone app');res.json(l);}));
 phone.delete('/',wrap(async(req,res)=>{check(await from('sf_phones').update({revoked_at:new Date().toISOString()}).eq('id',req.phone.id));res.json({ok:true});}));
 phone.use((req,res)=>res.status(404).json({error:'Unknown API route'}));

 // ── Website ── A recording that a person uploads is marked in its file name; the phone app's own uploads are not.
 const byHand=p=>/\/hand-[^/]+$/.test(p||'');
 async function tellAdmins(req,call){
  const [admins,v]=await Promise.all([from('sf_members').select('id').eq('role','admin').eq('status','active').then(check),from('sf_v_phone_calls').select('lead_id,lead_name,phone,duration').eq('id',call.id).single().then(check)]),who=req.member.name||req.member.email,min=Math.max(1,Math.round(v.duration/60));
  await audit(req.uid,'upload recording',`${v.lead_name||v.phone}: recording uploaded by hand`,{call:call.id});
  await Promise.all(admins.map(a=>rpc('sf_notify',{p_to:a.id,p_actor:req.uid,p_kind:'recording_upload',p_detail:`${who} uploaded a call recording: ${v.lead_name||v.phone}, ${min} min`,p_link:'#/calls?tab=all&call='+call.id,p_lead:v.lead_id,p_dedupe:'recording:'+call.path})));push.soon();
 }
 const web=express.Router();web.use(auth,(req,res,next)=>req.perms.includes('use_calls')?next():next(fail(403,OFF)));
 const admin=(req,res,next)=>req.member.role==='admin'?next():next(fail(403,'Admin access required.'));
 const visible=async(req,id,cols='*')=>{const c=check(await from('sf_phone_calls').select(cols).eq('id',uuid(id)).maybeSingle());if(!c||!(await scope(req)).includes(c.member_id))throw fail(404,'Call not found');return c;};
 web.get('/setup',wrap(async(req,res)=>{const ids=await scope(req),[s,phones]=await Promise.all([settings(),from('sf_phones').select('id,member_id,name,android,app_version,recording_ready,last_seen,created_at').is('revoked_at',null).in('member_id',ids).order('last_seen',{ascending:false}).then(check)]);res.json({settings:s,phones,speech:ai.speechReady(),claude:ai.claudeReady()});}));
 web.put('/settings',admin,wrap(async(req,res)=>{const b=req.body,s=settingsOf(await settings()),int=(v,a,z,d)=>{const n=Math.round(Number(v));return Number.isFinite(n)?Math.max(a,Math.min(z,n)):d;};if(b.recording===true&&!s.recording&&b.consent!==true)throw fail(400,'Confirm that customers and employees are told about recording.');const next={recording:b.recording===true,ai:b.ai===true,retention_days:int(b.retention_days,0,3650,90),daily_limit:int(b.daily_limit,1,5000,100),min_seconds:int(b.min_seconds,0,600,20),language:['hinglish','english','hindi'].includes(b.language)?b.language:'hinglish'};check(await from('sf_workspace').update({call_settings:next}).eq('id',1));await audit(req.uid,'call settings',next.recording?'Call recording is on':'Call recording is off',{...next,consent_confirmed:b.consent===true});res.json(next);}));
 web.post('/phones/code',wrap(async(req,res)=>{const code=Array.from({length:8},()=>LETTERS[randomInt(LETTERS.length)]).join('');check(await from('sf_phone_codes').delete().eq('member_id',req.uid));check(await from('sf_phone_codes').insert({code_hash:hash(code),member_id:req.uid,expires_at:new Date(Date.now()+600000).toISOString()}));res.json({code:code.slice(0,4)+'-'+code.slice(4)});}));
 web.delete('/phones/:id',wrap(async(req,res)=>{const p=check(await from('sf_phones').select('member_id,name').eq('id',uuid(req.params.id)).maybeSingle());if(!p||!(p.member_id===req.uid||req.member.role==='admin'))throw fail(404,'Phone not found');check(await from('sf_phones').update({revoked_at:new Date().toISOString()}).eq('id',req.params.id));await audit(req.uid,'disconnect phone',p.name);res.json({ok:true});}));
 web.get('/report',wrap(async(req,res)=>{const d=v=>{const x=new Date(v);return isNaN(x)?null:x.toISOString();};res.json(await rpc('sf_call_report',{p_uid:req.uid,p_from:d(req.query.from)||new Date(Date.now()-30*864e5).toISOString(),p_to:d(req.query.to)||new Date().toISOString()}));}));
 web.get('/',wrap(async(req,res)=>{
  const ids=await scope(req),q0=from('sf_v_phone_calls').select('*',{count:'exact'});let q=q0.in('member_id',req.query.member?[uuid(req.query.member)].filter(i=>ids.includes(i)):ids);
  if(req.query.lead)q=q.eq('lead_id',uuid(req.query.lead));if(req.query.callback==='1')q=q.eq('needs_callback',true);if(RESULT[req.query.result])q=q.eq('result',req.query.result);if(req.query.recorded==='1')q=q.eq('recording_status','uploaded');
  const o=Math.max(0,Number(req.query.offset)||0),r=await q.order('started_at',{ascending:false}).range(o,o+49);if(r.error)check(r);
  const saved=r.data.filter(c=>c.recording_status==='uploaded').map(c=>c.id),[rows,paths]=await Promise.all([mask(req.uid,r.data),saved.length?from('sf_phone_calls').select('id,path').in('id',saved).then(check):[]]);res.json({rows:rows.map(c=>({...c,by_hand:paths.some(p=>p.id===c.id&&byHand(p.path))})),total:r.count});
 }));
 web.post('/',wrap(async(req,res)=>{const b=req.body,lead=uuid(b.lead_id);if(!await rpc('sf_sees_lead',{p_uid:req.uid,p_lead:lead}))throw fail(404,'Lead not available');const l=check(await from('sf_leads').select('phone').eq('id',lead).single());if(!l.phone)throw fail(400,'Add a phone number to this lead first');const at=new Date(b.started_at);if(isNaN(at)||at>new Date())throw fail(400,'Choose when the call happened');const s=await settings();
  const c=await from('sf_phone_calls').insert({member_id:req.uid,lead_id:lead,phone:l.phone,direction:b.direction==='in'?'in':'out',result:'answered',started_at:at.toISOString(),duration:Math.max(1,Math.min(86400,Math.round(Number(b.duration)||0))),recording_status:s.recording?'waiting':'none'}).select().single();if(c.error?.code==='23505')throw fail(409,'This call is already saved');const row=check(c);check(await from('sf_activities').insert({owner_id:req.uid,lead_id:lead,kind:'call',status:'Answered',detail:'Call added by hand',metadata:{duration_seconds:row.duration,phone_call:row.id},created_at:row.started_at}));res.json({id:row.id});}));
 web.post('/process',process);
 web.post('/ask',wrap(async(req,res)=>{
  const question=text(req.body.question,500);if(!question)throw fail(400,'Type a question');if(!ai.claudeReady())throw fail(503,'Claude is not set up. Add ANTHROPIC_API_KEY on the server.');const used=await from('sf_audit').select('id',{count:'exact',head:true}).eq('action','ask claude').gte('created_at',new Date(Date.now()-864e5).toISOString());if((used.count||0)>=100)throw fail(429,'Today\'s limit of 100 questions is reached.');
  const start=new Date(Date.now()-30*864e5).toISOString(),now=new Date().toISOString(),ids=await scope(req),[s,calls,sales,recent,meets]=await Promise.all([settings(),rpc('sf_call_report',{p_uid:req.uid,p_from:start,p_to:now}),rpc('sf_report',{p_uid:req.uid,p_from:start,p_to:now}),from('sf_v_phone_calls').select('member_name,started_at,duration,stage,summary').in('member_id',ids).eq('ai_status','done').order('started_at',{ascending:false}).limit(60).then(check),env.FATHOM_API_KEY&&req.perms.includes('use_meetings')?(req.member.role==='admin'?q=>q:q=>q.overlaps('people',ids))(from('sf_fathom_meetings').select('started_at,insights').eq('ai_status','done').is('hidden_at',null).gte('started_at',start)).order('started_at',{ascending:false}).limit(40).then(x=>x.data||[]):[]]);
  // Names of customers and phone numbers are left out on purpose.
  const data={period:'last 30 days',today:now.slice(0,10),calls:{totals:calls.totals,people:calls.people.map(({id,phone_seen,...p})=>p),days:calls.days},sales:{totals:sales.totals,stages:sales.stages.map(x=>({pipeline:x.pname,stage:x.name,count:x.count,value:x.value,age_days:x.age_days})),people:sales.people.map(({id,...p})=>p)},call_summaries:recent.map(c=>({by:c.member_name,on:c.started_at.slice(0,10),minutes:Math.round(c.duration/60),stage:c.stage,headline:c.summary?.headline,needs:c.summary?.needs,objections:c.summary?.objections,interest:c.summary?.interest,next_step:c.summary?.next_step})),meeting_notes:meets.map(m=>({on:m.started_at.slice(0,10),headline:m.insights?.headline,needs:m.insights?.needs,budget:m.insights?.budget,objections:m.insights?.objections,interest:m.insights?.interest,next_step:m.insights?.next_step}))};
  await audit(req.uid,'ask claude',question.slice(0,200));try{res.json({answer:await ai.analyse(question,data,s.language)});}catch(e){console.error('Ask Claude:',e.name,e.status||'');throw fail(e.status===401?503:502,e.status===401?'The Claude API key is not valid.':e.retry===false?e.message:'Claude could not answer right now. Try again in a minute.');}
 }));
 web.get('/:id',wrap(async(req,res)=>{const c=await visible(req,req.params.id),[v]=await mask(req.uid,[check(await from('sf_v_phone_calls').select('*').eq('id',c.id).single())]);let url=null;if(c.recording_status==='uploaded'){url=check(await service.storage.from(BUCKET).createSignedUrl(c.path,600)).signedUrl;await audit(req.uid,'open recording',v.lead_name||'Call',{call:c.id});}res.json({...v,transcript:c.transcript,url,by_hand:byHand(c.path)});}));
 web.get('/:id/transcript',wrap(async(req,res)=>{const c=await visible(req,req.params.id);res.json({text:c.transcript?transcriptText(c.transcript):''});}));
 web.post('/:id/upload',wrap(async(req,res)=>res.json(await uploadLink(await visible(req,req.params.id),req.body,true))));
 web.post('/:id/uploaded',wrap(async(req,res)=>{const c=await visible(req,req.params.id),saved=await finishUpload(c,req.body);if(c.recording_status!=='uploaded')await tellAdmins(req,saved).catch(e=>console.error('Recording notice:',e.message));res.json({ok:true});}));
 web.post('/:id/retry',wrap(async(req,res)=>{const c=await visible(req,req.params.id);if(c.recording_status!=='uploaded')throw fail(409,'This call has no recording');if(!ai.speechReady())throw fail(503,'Speech to text is not set up. Add SARVAM_API_KEY on the server.');if(!(await settings()).ai)throw fail(409,'Summaries are turned off in Calls → Setup.');if(['queued','transcribing'].includes(c.ai_status))throw fail(409,'This call is already being processed');check(await from('sf_phone_calls').update({ai_status:c.transcript?.lines?.length?'transcribed':'queued',ai_attempts:0,ai_error:'',ai_next:new Date().toISOString()}).eq('id',c.id));res.json({ok:true});}));
 web.delete('/:id/recording',admin,wrap(async(req,res)=>{const c=await visible(req,req.params.id);if(c.path)check(await service.storage.from(BUCKET).remove([c.path]));check(await from('sf_phone_calls').update({recording_status:'deleted',path:null,transcript:null,summary:null,ai_status:'none',ai_job:null}).eq('id',c.id));await audit(req.uid,'delete recording','Recording, transcript and summary deleted',{call:c.id});res.json({ok:true});}));
 return {phone,web,tick};
}
