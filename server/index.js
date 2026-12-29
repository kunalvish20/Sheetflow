import './load-env.js';
import express from 'express';
import {createClient} from '@supabase/supabase-js';
import {GoogleAuth} from 'google-auth-library';
import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseSheet} from './sheet.js';
import nodemailer from 'nodemailer';
import {makeGoogle} from './google.js';
import {createV3,meetRoute,googleCallback} from './v3.js';
import {cleanPhone} from './clean.js';
import {createCalls} from './calls.js';
import {createChat} from './chat.js';
import {createPush} from './push.js';
import {createFathom} from './fathom.js';
import {createEmployees} from './employees.js';
import {permsFor,OFF} from './access.js';
const app=express();app.disable('x-powered-by');app.set('trust proxy',1);
app.use((req,res,next)=>{res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'SAMEORIGIN'});next();});
// One small in-memory limiter per server process: stops runaway clients, not a distributed attack.
const hits=new Map();setInterval(()=>hits.clear(),60000).unref();
app.use(['/api','/meet'],(req,res,next)=>{const k=(req.headers.authorization||'').slice(-24)||req.ip,n=(hits.get(k)||0)+1;hits.set(k,n);if(n>600)return res.status(429).json({error:'Too many requests. Wait a minute and try again.'});next();});
// Signed over its exact bytes, so it is read before anything turns the body into JSON.
app.post('/api/fathom/hook',(req,res,next)=>{const [raw,run]=fathom.hook;raw(req,res,e=>e?next(e):run(req,res,next));});
const smallBody=express.json({limit:'32kb'}),mediumBody=express.json({limit:'256kb'}),largeBody=express.json({limit:'4mb'});
app.use((req,res,next)=>(/^\/api\/v3\/(import|imports|assign|bulk)(\/|$)/.test(req.path)?largeBody:/^\/api\/(v3|phone)\//.test(req.path)?mediumBody:smallBody)(req,res,next));
const env=process.env,url=env.VITE_SUPABASE_URL,anon=env.VITE_SUPABASE_ANON_KEY;
const ready=!!(url&&anon&&env.SUPABASE_SERVICE_ROLE_KEY&&!url.includes('YOUR_PROJECT')&&!anon.includes('YOUR_'));
const db=(key=anon,token)=>createClient(url,key,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},...(token?{global:{headers:{Authorization:`Bearer ${token}`}}}:{})});
const service=ready?db(env.SUPABASE_SERVICE_ROLE_KEY):null;
// Missing v3 tables or functions mean the database migration has not been run yet.
const MIGRATION='Database update needed: run supabase/migrations/20261228_v3_platform.sql in the Supabase SQL Editor.';
const check=({data,error})=>{if(error){if(['PGRST202','PGRST205','42P01','42703'].includes(error.code))throw Object.assign(Error(MIGRATION),{status:503,code:'MIGRATION'});throw Object.assign(Error(error.message),['P0001','23514','23503','22P02'].includes(error.code)?{status:400}:{});}return data;};
const wrap=fn=>(req,res,next)=>Promise.resolve(fn(req,res,next)).catch(next);
const fail=(code,msg)=>Object.assign(Error(msg),{status:code});
const requireEnv=(...keys)=>{if(keys.some(k=>!env[k]))throw fail(503,'Missing server configuration: '+keys.filter(k=>!env[k]).join(', '));};
app.use('/api',(req,res,next)=>{res.set('Cache-Control','no-store');next();});
app.get('/api/health',(req,res)=>res.json({configured:ready}));
// Remembering a checked sign-in saves two trips to Supabase on every click. Changing someone's access clears it at once.
const sessions=new Map(),SIGNIN_MS=60000,MEMBER_MS=10000;
const forgetMembers=()=>{for(const s of sessions.values())s.memberAt=0;};
async function identify(token){
 let s=sessions.get(token);const now=Date.now();
 if(!s||now-s.at>SIGNIN_MS){const client=s?.client||db(anon,token);const {data,error}=await client.auth.getUser(token);if(error||!data.user){sessions.delete(token);throw fail(401,'Session expired. Sign in again.');}s={client,uid:data.user.id,at:now,member:s?.member,memberAt:s?.memberAt||0};if(sessions.size>=500)sessions.delete(sessions.keys().next().value);sessions.set(token,s);}
 // What the person may do is read together with who they are, so checking it costs no extra trip.
 if(now-s.memberAt>MEMBER_MS){const [m,w]=await Promise.all([service.from('sf_members').select('*').eq('id',s.uid).maybeSingle(),service.from('sf_workspace').select('role_perms').eq('id',1).maybeSingle()]);s.member=check(m);s.perms=s.member?permsFor(s.member.role,w.data?.role_perms||{},s.member.access||{}):[];s.memberAt=now;}
 return s;
}
const signingIn=new Map();
const auth=wrap(async(req,res,next)=>{if(!ready)throw fail(503,'Configure Supabase server credentials.');const token=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];if(!token)throw fail(401,'Sign in first.');let p=signingIn.get(token);if(!p){p=identify(token).finally(()=>signingIn.delete(token));signingIn.set(token,p);}const s=await p;req.db=s.client;req.uid=s.uid;req.member=s.member;req.perms=s.perms;if(req.member?.status!=='active')throw fail(403,'Your account needs admin approval.');next();});
const admin=(req,res,next)=>req.member.role==='admin'?next():next(fail(403,'Admin access required.'));
const may=p=>(req,res,next)=>req.perms.includes(p)?next():next(fail(403,OFF));
// Someone the admin already added opens their own account with the first sign-in.
app.post('/api/join',wrap(async(req,res)=>{
 if(!ready)throw fail(503,'Configure Supabase server credentials.');const token=req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];if(!token)throw fail(401,'Sign in first.');const {member:m}=await identify(token);
 if(m?.status!=='pending'||!m.approved_at)return res.json({status:m?.status||'pending'});
 check(await service.rpc('sf_set_member',{p_id:m.id,p_role:m.role,p_status:'active'}));check(await service.from('sf_members').update({approved_at:null}).eq('id',m.id));forgetMembers();
 await service.from('sf_audit').insert({actor_id:m.id,action:'joined',entity:'member',entity_id:m.id,summary:(m.name||m.email)+' signed in for the first time'});res.json({status:'active'});
}));
const emailProvider=()=>env.EMAIL_PROVIDER?.toLowerCase()||(env.SMTP_USER&&env.SMTP_PASS?'smtp':'resend');
const emailReady=()=>!!(env.EMAIL_FROM&&(emailProvider()==='smtp'?env.SMTP_USER&&env.SMTP_PASS&&env.SMTP_HOST:emailProvider()==='resend'&&env.RESEND_API_KEY));
async function sendMail({to,subject,text,key}){
 if(emailProvider()==='smtp'){
  const port=Number(env.SMTP_PORT||587),secure=env.SMTP_SECURE==='true'||port===465;
  const transport=nodemailer.createTransport({host:env.SMTP_HOST,port,secure,requireTLS:!secure,auth:{user:env.SMTP_USER,pass:env.SMTP_PASS.replace(/\s/g,'')},connectionTimeout:15000,greetingTimeout:15000,socketTimeout:30000});
  const info=await transport.sendMail({from:env.EMAIL_FROM,to,subject,text});
  if(!info.accepted?.length)throw Object.assign(Error('No recipient accepted'),{code:'EENVELOPE'});
  return info.messageId;
 }
 const resp=await fetch('https://api.resend.com/emails',{method:'POST',headers:{Authorization:`Bearer ${env.RESEND_API_KEY}`,'Content-Type':'application/json','Idempotency-Key':key},body:JSON.stringify({from:env.EMAIL_FROM,to:[to],subject,text}),signal:AbortSignal.timeout(20000)});
 if(!resp.ok)throw Object.assign(Error('Provider rejected the email'),{code:'EREJECTED'});
 return (await resp.json()).id;
}
const googleReady=()=>!!(env.GOOGLE_SERVICE_ACCOUNT_EMAIL&&env.GOOGLE_PRIVATE_KEY);
const sourcesFor=async(req)=>{let q=service.from('sf_sources').select('*').order('created_at');if(req.member.role!=='admin')q=q.eq('owner_id',req.uid);return check(await q);};
const getSource=async(req,id)=>{const s=check(await service.from('sf_sources').select('*').eq('id',id).maybeSingle());if(!s||(req.member.role!=='admin'&&s.owner_id!==req.uid))throw fail(404,'Source not found');return s;};
const sheetId=v=>{const raw=String(v||'').trim();const id=raw.match(/^https:\/\/docs\.google\.com\/spreadsheets\/d\/([A-Za-z0-9_-]+)(?:\/|$)/)?.[1]||raw;if(!/^[A-Za-z0-9_-]{15,200}$/.test(id))throw fail(400,'Enter a valid Google Sheet ID or URL');return id;};
const mappingOf=v=>{const out={};for(const f of ['id','name','email','phone','company'])if(typeof v?.[f]==='string'&&v[f].length<=200&&v[f].trim())out[f]=v[f].trim();return out;};
const google=makeGoogle({env,service,check,fail});
app.get('/api/config',auth,wrap(async(req,res)=>{const sources=await sourcesFor(req);const latest=sources.filter(s=>s.last_sync).sort((a,b)=>b.last_sync.localeCompare(a.last_sync))[0];res.json({sheets:sources.some(s=>s.enabled)&&googleReady(),googleReady:googleReady(),serviceEmail:env.GOOGLE_SERVICE_ACCOUNT_EMAIL||'',email:emailReady(),emailProvider:emailProvider(),emailFrom:env.EMAIL_FROM||'',cron:true,range:sources.length+' source(s)',sources,latest:latest||{}});}));
app.get('/api/roster',auth,wrap(async(req,res)=>res.json(check(await service.from('sf_members').select('id,name,email,role,status').eq('status','active').order('name')))));
app.get('/api/sources',auth,wrap(async(req,res)=>res.json(await sourcesFor(req))));
app.post('/api/sources',auth,may('import'),wrap(async(req,res)=>{const label=String(req.body.label||'').trim(),tab=String(req.body.tab||'').trim();if(!label||label.length>100||!tab||tab.length>100||/[\r\n]/.test(tab))throw fail(400,'Enter a label and exact sheet tab name.');const id=sheetId(req.body.sheetId);const extra={};if(req.body.personal===true){await google.sheetTabs(req.uid,id);extra.google_member_id=req.uid;}for(const k of ['list_id','campaign_id'])if(req.body[k])extra[k]=String(req.body[k]);if(req.body.dedupe===true)extra.dedupe=true;const saved=await service.from('sf_sources').insert({owner_id:req.uid,label,tab,sheet_id:id,enabled:req.member.role==='admin',mapping:mappingOf(req.body.mapping),...extra}).select().single();if(saved.error?.code==='23505')throw fail(409,'This worksheet is already connected.');res.json(check(saved));}));
app.patch('/api/sources/:id',auth,wrap(async(req,res)=>{const s=await getSource(req,req.params.id);const patch={};if('tab' in req.body){patch.tab=String(req.body.tab||'').trim();if(!patch.tab||patch.tab.length>100||/[\r\n]/.test(patch.tab))throw fail(400,'Enter the worksheet name');patch.last_error=null;/* rows get a new identity under a new worksheet name, so match people already in the CRM */patch.dedupe=true;}if('mapping' in req.body)patch.mapping=mappingOf(req.body.mapping);if('enabled' in req.body){if(req.member.role!=='admin'&&req.body.enabled!==false)throw fail(403,'Admin must approve or resume sources.');patch.enabled=req.body.enabled===true;}if('label' in req.body){patch.label=String(req.body.label||'').trim().slice(0,100);if(!patch.label)throw fail(400,'Label required');}res.json(check(await service.from('sf_sources').update(patch).eq('id',s.id).select().single()));}));
const locks=new Set(),lastAttempt=new Map();
async function robotValues(s){requireEnv('GOOGLE_SERVICE_ACCOUNT_EMAIL','GOOGLE_PRIVATE_KEY');const robot=new GoogleAuth({credentials:{client_email:env.GOOGLE_SERVICE_ACCOUNT_EMAIL,private_key:env.GOOGLE_PRIVATE_KEY.replace(/\\n/g,'\n')},scopes:['https://www.googleapis.com/auth/spreadsheets.readonly']});const ga=await robot.getClient();const range="'"+s.tab.replaceAll("'","''")+"'!A:ZZ";return (await ga.request({url:`https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(s.sheet_id)}/values/${encodeURIComponent(range)}?valueRenderOption=FORMATTED_VALUE`,timeout:25000})).data.values||[];}
async function syncSource(s){if(!s.enabled)return {skipped:0};if(locks.has(s.id)||Date.now()-(lastAttempt.get(s.id)||0)<20000)return {busy:true};locks.add(s.id);lastAttempt.set(s.id,Date.now());try{const m=check(await service.from('sf_members').select('status').eq('id',s.owner_id).single());if(m.status!=='active')throw Error('Source owner is not active');const values=s.google_member_id?await google.sheetValues(s.google_member_id,s.sheet_id,s.tab):await robotValues(s);const parsed=parseSheet(values,s.mapping,s.sheet_id+'|'+s.tab);for(const row of parsed.rows){const p=cleanPhone(row.phone);if(p.ok)row.phone=p.phone;}let result={inserted:0,updated:0,unchanged:0};for(let i=0;i<parsed.rows.length;i+=200){const x=check(await service.rpc('sf_import',{p_source:s.id,p_rows:parsed.rows.slice(i,i+200)}));for(const k of Object.keys(result))result[k]+=x[k]||0;}const summary={...result,skipped:parsed.skipped,duplicates:parsed.duplicates};check(await service.from('sf_sources').update({headers:parsed.headers,last_sync:new Date().toISOString(),sync_summary:summary,last_error:null}).eq('id',s.id));await service.from('sf_sync_runs').insert({source_id:s.id,summary});return summary;}catch(e){const raw=String(e?.response?.data?.error?.message||e.message||'Sync failed'),msg=(/Unable to parse range/i.test(raw)?`Worksheet “${s.tab}” was not found in this spreadsheet. Use Change worksheet to enter the current name.`:raw).slice(0,300);await service.from('sf_sources').update({last_error:msg}).eq('id',s.id);await service.from('sf_sync_runs').insert({source_id:s.id,error:msg});if(s.last_error!==msg)await service.rpc('sf_notify',{p_to:s.owner_id,p_actor:null,p_kind:'sync_failed',p_detail:`Sheet sync failed: ${s.label}. ${msg}`,p_link:'#/data-dump'});throw Error(msg);}finally{locks.delete(s.id);}}
async function syncList(sources){const result={inserted:0,updated:0,unchanged:0,skipped:0,errors:[],busy:false};for(const s of sources.filter(x=>x.enabled)){try{const x=await syncSource(s);for(const k of ['inserted','updated','unchanged','skipped'])result[k]+=x[k]||0;result.busy||=!!x.busy;}catch(e){result.errors.push(s.label+': '+e.message);}}return result;}
app.post('/api/sync',auth,wrap(async(req,res)=>res.json(await syncList(await sourcesFor(req)))));
app.post('/api/sources/:id/sync',auth,wrap(async(req,res)=>{const s=await getSource(req,req.params.id);if(!s.enabled)throw fail(409,'Source is paused or awaiting approval.');res.json(await syncSource(s));}));
// Emails for people who turned on email notifications. A failed send is retried up to five times.
async function sendOutbox(){if(!emailReady())return 0;const claimed=await service.rpc('sf_claim_outbox',{p_limit:20});if(claimed.error)return 0;let sent=0;for(const m of claimed.data||[]){let patch;try{await sendMail({to:m.to,subject:m.subject,text:m.body+(m.link&&env.APP_URL?`\n\nOpen: ${env.APP_URL.replace(/\/$/,'')}/${m.link}`:''),key:m.id});patch={status:'accepted',last_error:''};sent++;}catch(e){patch={status:m.attempts>=5?'failed':'queued',next_at:new Date(Date.now()+60000*2**m.attempts).toISOString(),last_error:String(e.code||e.message).slice(0,200)};}await service.from('sf_outbox').update(patch).eq('id',m.id);}return sent;}
let tickBusy=false;async function tick(){if(!ready)throw fail(503,'Configure Supabase server credentials.');if(tickBusy)return {busy:true};tickBusy=true;try{const enabled=check(await service.from('sf_sources').select('*').eq('enabled',true).order('created_at')).filter(s=>s.google_member_id?google.configured():googleReady());const sync=enabled.length?await syncList(enabled):null;const reminders=await service.rpc('sf_emit_due_notifications');if(reminders.error&&reminders.error.code!=='PGRST202')throw Error(reminders.error.message);return {sync,reminders:reminders.data||0,emails:await sendOutbox(),calls:await calls.tick(),fathom:await fathom.tick(),push:await push.drain()};}finally{tickBusy=false;}}
export function startBackgroundJobs(){const timer=setInterval(()=>tick().catch(e=>console.error('Background tasks:',e.message)),Math.max(60,Number(env.SYNC_INTERVAL_SECONDS)||60)*1000);timer.unref();return timer;}
app.get('/api/cron',wrap(async(req,res)=>{if(!env.CRON_SECRET||req.headers.authorization!==`Bearer ${env.CRON_SECRET}`)throw fail(401,'Unauthorized');res.json(await tick());}));
app.get('/api/team',auth,admin,wrap(async(req,res)=>{const members=check(await service.from('sf_members').select('*').order('created_at'));res.json(members);}));
app.patch('/api/team/:id',auth,admin,wrap(async(req,res)=>{const {role,status}=req.body;if(!['sales','member','manager'].includes(role)||!['active','disabled','pending'].includes(status))throw fail(400,'Invalid role or status');check(await service.rpc('sf_set_member',{p_id:req.params.id,p_role:role,p_status:status}));forgetMembers();res.json({ok:true});}));
app.post('/api/assign',auth,admin,wrap(async(req,res)=>{check(await service.rpc('sf_assign',{p_lead:req.body.leadId,p_member:req.body.memberId,p_actor:req.uid}));res.json({ok:true});}));
const canLead=async(req,leadId)=>{const row=check(await req.db.from('sf_leads').select('id,owner_id').eq('id',leadId).maybeSingle());if(!row)throw fail(404,'Lead not available');return row;};
const notifyMentions=async(req,leadId,body,previous='')=>{const handles=[...new Set([...body.matchAll(/@([a-z0-9._-]+)/gi)].map(m=>m[1].toLowerCase()))];const old=new Set([...previous.matchAll(/@([a-z0-9._-]+)/gi)].map(m=>m[1].toLowerCase()));if(!handles.length)return;const lead=await canLead(req,leadId);const members=check(await service.from('sf_members').select('id,email,role,status').eq('status','active'));const permitted=[];for(const m of members)if(m.id===lead.owner_id||m.role==='admin'||(handles.includes(m.email.split('@')[0].toLowerCase())&&(await service.rpc('sf_sees_lead',{p_uid:m.id,p_lead:leadId})).data===true))permitted.push(m);const preferences=check(await service.from('sf_preferences').select('owner_id,notify_mentions').in('owner_id',permitted.map(m=>m.id)));const muted=new Set(preferences.filter(p=>p.notify_mentions===false).map(p=>p.owner_id));const rows=permitted.filter(m=>m.id!==req.uid&&!muted.has(m.id)&&handles.includes(m.email.split('@')[0].toLowerCase())&&!old.has(m.email.split('@')[0].toLowerCase())).map(m=>({recipient_id:m.id,actor_id:req.uid,lead_id:leadId,kind:'mention',detail:'You were mentioned in an internal note.'}));if(rows.length)check(await service.from('sf_notifications').insert(rows));};
app.post('/api/notes',auth,wrap(async(req,res)=>{const leadId=String(req.body.leadId||''),body=String(req.body.body||'').trim();if(!body||body.length>10000)throw fail(400,'Note must be 1–10,000 characters.');await canLead(req,leadId);const row=check(await service.from('sf_notes').insert({lead_id:leadId,author_id:req.uid,body}).select().single());await notifyMentions(req,leadId,body);res.json(row);}));
app.patch('/api/notes/:id',auth,wrap(async(req,res)=>{const note=check(await service.from('sf_notes').select('*').eq('id',req.params.id).maybeSingle());if(!note)throw fail(404,'Note not found');await canLead(req,note.lead_id);if(note.author_id!==req.uid&&req.member.role!=='admin')throw fail(403,'Only the author or admin can edit this note.');const patch={};if('body' in req.body){const body=String(req.body.body||'').trim();if(!body||body.length>10000)throw fail(400,'Note must be 1–10,000 characters.');patch.body=body;}if('pinned' in req.body)patch.pinned=req.body.pinned===true;if(!Object.keys(patch).length)throw fail(400,'No changes provided');const row=check(await service.from('sf_notes').update(patch).eq('id',note.id).select().single());if(patch.body)await notifyMentions(req,note.lead_id,patch.body,note.body);res.json(row);}));
app.delete('/api/notes/:id',auth,wrap(async(req,res)=>{const note=check(await service.from('sf_notes').select('*').eq('id',req.params.id).maybeSingle());if(!note)throw fail(404,'Note not found');await canLead(req,note.lead_id);if(note.author_id!==req.uid&&req.member.role!=='admin')throw fail(403,'Only the author or admin can delete this note.');check(await service.from('sf_notes').delete().eq('id',note.id));res.json({ok:true});}));
const rate=new Map();
app.post('/api/email',auth,may('send_email'),wrap(async(req,res)=>{
 if(!emailReady())throw fail(503,'Configure the selected email provider on the server.');const {leadId,subject,body}=req.body;if(typeof subject!=='string'||!subject.trim()||subject.length>200||/[\r\n]/.test(subject)||typeof body!=='string'||!body.trim()||body.length>15000||typeof leadId!=='string')return res.status(400).json({error:'Enter a valid subject and message.'});
 const lead=check(await req.db.from('sf_leads').select('id,email').eq('id',leadId).single());if(!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(lead.email))return res.status(400).json({error:'Lead has no valid email address.'});
 const hits=(rate.get(req.uid)||[]).filter(t=>Date.now()-t<60000);if(hits.length>=10)return res.status(429).json({error:'Email limit: 10 attempts per minute.'});hits.push(Date.now());rate.set(req.uid,hits);
 const log=check(await service.from('sf_activities').insert({owner_id:req.uid,lead_id:leadId,kind:'email',status:'sending',detail:subject,metadata:{subject,body,to:lead.email,from:env.EMAIL_FROM}}).select('id').single());
 let providerId;
 try {
  providerId=await sendMail({to:lead.email,subject,text:body,key:log.id});
 } catch(e){
  const rejected=['EAUTH','EENVELOPE','EREJECTED'].includes(e.code)||Number(e.responseCode)>=400;
  await service.from('sf_activities').update({status:rejected?'failed':'unknown',detail:subject+(rejected?' — provider rejected request':' (provider response unavailable; verify before retrying)')}).eq('id',log.id);
  return res.status(502).json({error:rejected?'Email provider rejected request. Check sender, credentials and provider limits.':'Email result unknown. Check your email provider before retrying.'});
 }
 const saved=await service.from('sf_activities').update({status:'accepted',provider_id:providerId||null}).eq('id',log.id);res.json({id:providerId,warning:saved.error?'Email accepted but activity update failed. Check provider before retrying.':null});
}));
const push=createPush({env,service}),calls=createCalls({env,service,auth,wrap,fail,check,push}),fathom=createFathom({env,service,auth,wrap,fail,check,push});
app.get('/api/google/callback',googleCallback({google,wrap,env}));
app.get(['/meet/:slug','/api/meet/:slug'],meetRoute({service,wrap}));
app.use('/api/v3/employees',createEmployees({env,service,auth,admin,wrap,fail,check,forgetMembers,sendMail,emailReady}));
app.use('/api/v3/calls',calls.web);
app.use('/api/v3/fathom',fathom.web);
app.use('/api/v3/chat',createChat({service,auth,wrap,fail,check,push}));
app.use('/api/phone',calls.phone);
app.use('/api/v3',createV3({env,service,auth,wrap,fail,check,google,sendMail,emailReady,sheetId,forgetMembers,push}));
app.use('/api',(req,res)=>res.status(404).json({error:'Unknown API route'}));
const dist=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../dist');if(existsSync(dist)){app.use('/assets',express.static(path.join(dist,'assets'),{immutable:true,maxAge:'1y'}));app.use(express.static(dist));app.get('*',(req,res)=>res.sendFile(path.join(dist,'index.html')));}
app.use((err,req,res,next)=>{console.error('Request failed:',err?.code||err?.name||'Error',req.path);const msg=err?.response?.data?.error?.message||err.message||'Request failed';res.status(err.status||500).json({error:String(msg).slice(0,300),...(['MIGRATION','CALLS_MIGRATION','HUB_MIGRATION','ACCESS_MIGRATION','FATHOM_MIGRATION'].includes(err.code)?{code:err.code}:{})});});
export default app;
