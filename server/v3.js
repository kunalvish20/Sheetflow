import express from 'express';
import {randomBytes,randomUUID} from 'node:crypto';
import {cleanRow,cleanPhone} from './clean.js';
import {planAssignments} from './plan.js';
import {hash,isMeetUrl} from './google.js';
import {TEAM,MINE,isLayout,layoutId,cleanLayout} from './layout.js';
import {contentMatches,makeUploads} from './files.js';
import {hubCheck} from './chat.js';
import {permsFor,cleanRoles,pathNeeds,allowed,LEAD_PAGES,OFF} from './access.js';

export const slugify=s=>String(s||'').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'').slice(0,40).replace(/-+$/,'');
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL=/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;
const BUCKET='sheetflow-resources';
export {contentMatches};

export function createV3({env,service,auth,wrap,fail,check,google,sendMail,emailReady,sheetId,forgetMembers=()=>{},push={soon(){},key:()=>''}}){
 const r=express.Router();
 const rpc=async(name,args)=>check(await service.rpc(name,args));
 const from=t=>service.from(t);
 const str=(v,max,label,required)=>{const s=String(v??'').trim();if(required&&!s)throw fail(400,label+' is required');if(s.length>max)throw fail(400,`${label} must be ${max} characters or fewer`);return s;};
 const uuid=(v,label='Record')=>{if(!UUID.test(String(v||'')))throw fail(400,label+' is not valid');return v;};
 const opt=(v,label)=>v?uuid(v,label):null;
 const pick=(v,list,label)=>{if(!list.includes(v))throw fail(400,label+' is not valid');return v;};
 const when=(v,label,required)=>{if(!v){if(required)throw fail(400,label+' is required');return null;}const d=new Date(v);if(isNaN(d))throw fail(400,label+' is not a valid date');return d.toISOString();};
 const day=(v,label)=>{if(!v)return null;if(!/^\d{4}-\d{2}-\d{2}$/.test(v)||isNaN(new Date(v)))throw fail(400,label+' is not a valid date');return v;};
 const money=(v,label)=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);if(!Number.isFinite(n)||n<0||n>=1e12)throw fail(400,label+' must be a positive number');return n;};
 const tags=v=>[...new Set((Array.isArray(v)?v:[]).map(t=>String(t).trim().slice(0,40)).filter(Boolean))].slice(0,20);
 const workspace=async()=>check(await from('sf_workspace').select('*').eq('id',1).single());
 const isAdmin=req=>req.member.role==='admin';
 const name=req=>req.member.name||req.member.email;
 const can=p=>(req,res,next)=>next(req.perms.includes(p)?undefined:fail(403,'You do not have permission for this. Ask your admin.'));
 const seesRecords=(req,entity)=>{if(!allowed(req.perms,entity==='deals'?['use_pipelines']:LEAD_PAGES))throw fail(403,OFF);};
 const admin=(req,res,next)=>isAdmin(req)?next():next(fail(403,'Admin access required.'));
 const scope=async req=>req.scope??=await rpc('sf_scope',{p_uid:req.uid});
 const seesLead=async(req,id)=>{if(!await rpc('sf_sees_lead',{p_uid:req.uid,p_lead:uuid(id,'Lead')}))throw fail(404,'Lead not available');return id;};
 const seesPipeline=async(req,id)=>{if(!await rpc('sf_sees_pipeline',{p_uid:req.uid,p_pipeline:uuid(id,'Pipeline')}))throw fail(404,'Pipeline not available');return id;};
 const activeMember=async id=>{const m=check(await from('sf_members').select('*').eq('id',uuid(id,'Team member')).maybeSingle());if(m?.status!=='active')throw fail(400,'Choose an active team member');return m;};
 const act=async(req,lead,kind,status,detail='',metadata={})=>{if(lead)check(await from('sf_activities').insert({owner_id:req.uid,lead_id:lead,kind,status,detail:String(detail).slice(0,500),metadata}));};
 const audit=async(req,action,entity,id,summary='',before=null,after=null)=>{const {error}=await from('sf_audit').insert({actor_id:req.uid,action,entity,entity_id:id?String(id):null,summary:String(summary).slice(0,300),before,after});if(error)console.error('Audit log:',error.code);};
 const notify=(req,to,kind,detail,link='',lead=null,dedupe=null)=>rpc('sf_notify',{p_to:to,p_actor:req.uid,p_kind:kind,p_detail:detail,p_link:link,p_lead:lead,p_dedupe:dedupe});
 const query=(req,entity,q)=>rpc('sf_query',{p_uid:req.uid,p_entity:pick(entity,['leads','deals'],'Record type'),p_q:q&&typeof q==='object'?q:{}});
 const selection=async(req,entity,b)=>{const ids=b.all?await query(req,entity,{...b.all,ids:'true'}):b.ids;if(!Array.isArray(ids)||!ids.length)throw fail(400,'Select at least one record');if(ids.length>10000)throw fail(400,'Select at most 10,000 records');ids.forEach(i=>uuid(i));return ids;};
 const rows=async(table,col,ids,cols='*')=>{const out=[];for(let i=0;i<ids.length;i+=150)out.push(...check(await from(table).select(cols).in(col,ids.slice(i,i+150))));return out;};
 const today=()=>new Date().toISOString();
 // Resources attached to a record: its private files, plus hub resources this person may open.
 const linked=async(req,links)=>{if(!links.length)return [];const [rows,vis]=await Promise.all([from('sf_resources').select('id,title,kind,url,category,access').in('id',links.map(x=>x.resource_id)).is('archived_at',null).then(check),service.rpc('sf_visible_resources',{p_uid:req.uid})]);return rows.filter(x=>vis.error||x.access==='private'||vis.data.includes(x.id)).map(({access,...x})=>x);};
 r.use(auth);
 // Pages an admin turned off for this person are closed here too, not only hidden in the menu.
 r.use((req,res,next)=>{const list=pathNeeds(req.method,req.path);next(!list||allowed(req.perms,list)?undefined:fail(403,OFF));});

 // ── Workspace ──
 r.get('/boot',wrap(async(req,res)=>{
  const [ws,mineIds,members,teams,pipelines,pm,stages,fields,lists,lm,campaigns,g,views]=await Promise.all([workspace(),scope(req),rpc('sf_workload',{}),from('sf_teams').select('*').order('name').then(check),from('sf_pipelines').select('*').is('archived_at',null).order('position').then(check),from('sf_pipeline_members').select('*').then(check),from('sf_stages').select('*').order('position').then(check),from('sf_custom_fields').select('*').order('position').then(check),
   from('sf_lists').select('id,name,owner_id,campaign_id').is('archived_at',null).order('name').then(check),from('sf_list_members').select('*').then(check),from('sf_campaigns').select('id,name,status,channel').is('archived_at',null).order('name').then(check),google.configured()?google.account(req.uid):null,from('sf_views').select('*').order('name').then(check)]);
  const mine=pipelines.filter(p=>!p.restricted||isAdmin(req)||p.owner_id===req.uid||pm.some(x=>x.pipeline_id===p.id&&x.member_id===req.uid));
  res.json({me:req.uid,workspace:isAdmin(req)?ws:{brand:ws.brand},perms:permsFor(req.member.role,ws.role_perms,req.member.access||{}),scope:mineIds,members,teams,lists:lists.map(l=>({...l,members:lm.filter(x=>x.list_id===l.id).map(x=>x.member_id)})),campaigns,views:views.filter(v=>!isLayout(v)&&(v.shared||v.owner_id===req.uid)),
   layouts:Object.fromEntries(mine.map(p=>[p.id,{team:views.find(v=>v.pipeline_id===p.id&&v.name===TEAM)?.config||null,mine:views.find(v=>v.pipeline_id===p.id&&v.name===MINE&&v.owner_id===req.uid)?.config||null}])),
   pipelines:mine.map(p=>({...p,members:pm.filter(x=>x.pipeline_id===p.id).map(x=>x.member_id),stages:stages.filter(s=>s.pipeline_id===p.id),fields:fields.filter(f=>f.pipeline_id===p.id)})),
   google:{configured:google.configured(),missing:isAdmin(req)?google.missing():[],redirect:isAdmin(req)?google.redirectUri():'',connected:g?.status==='connected',status:g?.status||'none',email:g?.email||'',scopes:g?.scopes||[],calendar_id:g?.calendar_id||''},email:emailReady(),hub:'chat_settings' in ws,fathom:!!env.FATHOM_API_KEY,push_key:push.key()});push.soon();
 }));
 r.patch('/workspace',admin,wrap(async(req,res)=>{
  const before=await workspace(),p={updated_at:today()};
  if('brand' in req.body){p.brand=slugify(req.body.brand);if(!p.brand)throw fail(400,'Company name for meeting links is required');}
  if('seat_limit' in req.body){p.seat_limit=Number(req.body.seat_limit);if(!Number.isInteger(p.seat_limit)||p.seat_limit<1||p.seat_limit>500)throw fail(400,'Seats must be between 1 and 500');}
  if('role_perms' in req.body){p.role_perms=cleanRoles(req.body.role_perms);}
  const row=check(await from('sf_workspace').update(p).eq('id',1).select().single());forgetMembers();await audit(req,'update','workspace',1,'Workspace settings changed',before,row);res.json(row);
 }));
 r.post('/teams',admin,wrap(async(req,res)=>{const row=check(await from('sf_teams').insert({name:str(req.body.name,80,'Team name',true),manager_id:opt(req.body.manager_id)}).select().single());await audit(req,'create','team',row.id,row.name);res.json(row);}));
 r.patch('/teams/:id',admin,wrap(async(req,res)=>{const p={};if('name' in req.body)p.name=str(req.body.name,80,'Team name',true);if('manager_id' in req.body)p.manager_id=opt(req.body.manager_id);const row=check(await from('sf_teams').update(p).eq('id',uuid(req.params.id)).select().single());await audit(req,'update','team',row.id,row.name,null,p);res.json(row);}));
 r.delete('/teams/:id',admin,wrap(async(req,res)=>{check(await from('sf_teams').delete().eq('id',uuid(req.params.id)));await audit(req,'delete','team',req.params.id);res.json({ok:true});}));
 r.patch('/members/:id',admin,wrap(async(req,res)=>{const p={};if('team_id' in req.body)p.team_id=opt(req.body.team_id);if('monthly_target' in req.body)p.monthly_target=money(req.body.monthly_target,'Target');check(await from('sf_members').update(p).eq('id',uuid(req.params.id)));await audit(req,'update','member',req.params.id,'Team or target changed',null,p);res.json({ok:true});}));
 r.put('/availability',wrap(async(req,res)=>{
  const p={availability:pick(req.body.availability,['available','busy','on_leave','unavailable','custom'],'Status'),availability_note:str(req.body.note,120,'Status note'),away_from:when(req.body.away_from,'Start'),away_until:when(req.body.away_until,'End')};
  if(p.away_from&&p.away_until&&p.away_until<=p.away_from)throw fail(400,'Leave must end after it starts');if(p.availability==='available')p.away_from=p.away_until=null;
  check(await from('sf_members').update(p).eq('id',req.uid));forgetMembers();await audit(req,'availability','member',req.uid,p.availability,null,p);res.json({ok:true});
 }));
 r.get('/search',wrap(async(req,res)=>{const q=str(req.query.q,80,'Search');const page={lead:LEAD_PAGES,deal:['use_pipelines'],company:['use_contacts'],meeting:['use_meetings'],task:['use_tasks']};res.json(q.length<2?[]:(await rpc('sf_search',{p_uid:req.uid,p_q:q})).filter(x=>!page[x.type]||allowed(req.perms,page[x.type])));}));
 r.get('/audit',can('view_audit'),wrap(async(req,res)=>{let q=from('sf_audit').select('*',{count:'exact'}).order('id',{ascending:false});if(req.query.actor)q=q.eq('actor_id',uuid(req.query.actor));if(req.query.entity)q=q.eq('entity',String(req.query.entity).slice(0,40));if(req.query.q)q=q.ilike('summary','%'+String(req.query.q).slice(0,80).replace(/[%_\\]/g,'\\$&')+'%');if(req.query.from)q=q.gte('created_at',when(req.query.from,'From'));const o=Math.max(0,Number(req.query.offset)||0);const x=await q.range(o,o+49);if(x.error)check(x);res.json({rows:x.data,total:x.count});}));

 // ── Leads, deals, saved views ──
 r.post('/query',wrap(async(req,res)=>{seesRecords(req,req.body.entity);res.json(await query(req,req.body.entity,{...req.body.q,ids:undefined}));}));
 r.post('/export',can('export'),wrap(async(req,res)=>{seesRecords(req,req.body.entity);const out=[];for(let offset=0;offset<10000;offset+=1000){const x=await query(req,req.body.entity,{...req.body.q,ids:undefined,limit:1000,offset});out.push(...x.rows);if(out.length>=x.total)break;}await audit(req,'export',req.body.entity,null,out.length+' records exported');res.json({rows:out});}));
 r.get('/leads/:id',wrap(async(req,res)=>{
  const id=uuid(req.params.id,'Lead'),allowed=seesLead(req,id),by=t=>from(t).select('*').eq('lead_id',id);
  // Loads start together with the access check; nothing is returned unless the check passes.
  const loads=Promise.all([from('sf_v_leads').select('*').eq('id',id).single().then(check),by('sf_activities').order('created_at',{ascending:false}).limit(200).then(check),by('sf_notes').order('created_at',{ascending:false}).then(check),by('sf_followups').order('due_at').then(check),from('sf_v_deals').select('*').eq('lead_id',id).order('created_at').then(check),by('sf_meetings').order('starts_at',{ascending:false}).then(check),by('sf_tasks').order('created_at',{ascending:false}).then(check),by('sf_collaborators').then(check),from('sf_resource_links').select('resource_id').eq('entity','lead').eq('entity_id',id).then(check)]);
  loads.catch(()=>{});await allowed;
  const [lead,activities,notes,followups,deals,meetings,tasks,collaborators,links]=await loads;
  const pls=[...new Set(deals.map(d=>d.pipeline_id))],seen=await Promise.all(pls.map(p=>rpc('sf_sees_pipeline',{p_uid:req.uid,p_pipeline:p}))),visible=deals.filter(d=>seen[pls.indexOf(d.pipeline_id)]);
  const resources=await linked(req,links);
  const shown=(p,list)=>req.perms.includes(p)?list:[];
  res.json({lead,activities,notes,followups,deals:shown('use_pipelines',visible),meetings:shown('use_meetings',meetings),tasks:shown('use_tasks',tasks),collaborators,resources});
 }));
 r.post('/leads',can('add_leads'),wrap(async(req,res)=>{
  const b=req.body,c=cleanRow({row_no:1,name:b.name,email:b.email,phone:b.phone,company:b.company,deal_value:b.deal_value});if(c.error&&!(c.name&&!c.phone&&!c.email))throw fail(400,c.error);
  if(!b.force&&(c.phone||c.email)){const dup=await rpc('sf_find_duplicate',{p_phone:c.phone,p_email:c.email,p_company:null,p_match_company:false});if(dup){const seen=await rpc('sf_sees_lead',{p_uid:req.uid,p_lead:dup});return res.status(409).json({error:seen?'A lead with this phone or email already exists.':'A teammate already has a lead with this phone or email.',duplicate:seen?dup:null});}}
  if(b.pipeline_id)await seesPipeline(req,b.pipeline_id);if(b.list_id)await listAccess(req,b.list_id);
  const row=check(await req.db.from('sf_leads').insert({owner_id:req.uid,name:c.name,email:c.email,phone:c.phone,company:c.company,deal_value:c.deal_value,priority:pick(b.priority||'normal',['hot','warm','cold','high','normal'],'Priority')}).select('id').single());
  // Every hand-added lead starts in the default pipeline; move that deal when another pipeline was chosen.
  if(b.pipeline_id){const st=check(await from('sf_stages').select('id').eq('pipeline_id',b.pipeline_id).order('position').limit(1))[0];check(await from('sf_deals').update({pipeline_id:b.pipeline_id,stage_id:opt(b.stage_id)||st.id,updated_by:req.uid}).eq('lead_id',row.id));}
  if(b.list_id)await rpc('sf_bulk',{p_actor:req.uid,p_entity:'leads',p_ids:[row.id],p_action:'add_list',p_args:{value:b.list_id}});
  if(b.campaign_id)await rpc('sf_bulk',{p_actor:req.uid,p_entity:'leads',p_ids:[row.id],p_action:'campaign',p_args:{value:uuid(b.campaign_id)}});
  if(String(b.note||'').trim())check(await from('sf_notes').insert({lead_id:row.id,author_id:req.uid,body:str(b.note,10000,'Note')}));
  await audit(req,'create','lead',row.id,'Lead added');res.json(row);
 }));
 r.patch('/leads/:id',wrap(async(req,res)=>{
  const id=await seesLead(req,req.params.id),b=req.body,p={};
  for(const [k,n] of [['name',200],['email',254],['company',200]])if(k in b)p[k]=str(b[k],n,k);
  if(p.email&&!EMAIL.test(p.email))throw fail(400,'Email is not valid');
  if('phone' in b){const c=cleanPhone(b.phone);if(!c.ok)throw fail(400,c.reason);p.phone=c.phone;}
  if('priority' in b)p.priority=pick(b.priority,['hot','warm','cold','high','normal'],'Priority');if('tags' in b)p.tags=tags(b.tags);if('deal_value' in b)p.deal_value=money(b.deal_value,'Value');
  if('stage' in b)p.stage=pick(b.stage,['new','contacted','interested','qualified','follow_up','proposal','negotiation','won','lost'],'Status');
  if(!Object.keys(p).length)throw fail(400,'Nothing to change');
  check(await req.db.from('sf_leads').update(p).eq('id',id).select('id').single());res.json({ok:true});
 }));
 r.post('/deals',wrap(async(req,res)=>{
  const b=req.body,lead=await seesLead(req,b.lead_id),pl=await seesPipeline(req,b.pipeline_id);
  const id=await rpc('sf_add_deal',{p_lead:lead,p_pipeline:pl,p_stage:opt(b.stage_id),p_actor:req.uid,p_title:str(b.title,200,'Title')});
  const p={updated_by:req.uid};if(b.value!==undefined&&b.value!=='')p.value=money(b.value,'Value');if(b.owner_id)p.owner_id=(await activeMember(b.owner_id)).id;check(await from('sf_deals').update(p).eq('id',id));
  await act(req,lead,'deal','created',b.title||'New deal');res.json({id});
 }));
 r.patch('/deals/:id',wrap(async(req,res)=>{
  const id=uuid(req.params.id,'Deal'),d=check(await from('sf_deals').select('*').eq('id',id).maybeSingle()),b=req.body;if(!d)throw fail(404,'Deal not found');
  await seesPipeline(req,d.pipeline_id);if(!(await scope(req)).includes(d.owner_id))await seesLead(req,d.lead_id);
  const p={updated_by:req.uid};
  if('title' in b)p.title=str(b.title,200,'Title',true);if('value' in b)p.value=money(b.value,'Value');if('priority' in b)p.priority=pick(b.priority,['hot','warm','cold','high','normal'],'Priority');if('tags' in b)p.tags=tags(b.tags);if('expected_close' in b)p.expected_close=day(b.expected_close,'Closing date');if('lost_reason' in b)p.lost_reason=str(b.lost_reason,500,'Lost reason');if('campaign_id' in b)p.campaign_id=opt(b.campaign_id);
  if('owner_id' in b)p.owner_id=(await activeMember(b.owner_id)).id;
  if(b.custom&&typeof b.custom==='object'){const defs=check(await from('sf_custom_fields').select('key,type,options').eq('pipeline_id',d.pipeline_id));p.custom={...d.custom};for(const f of defs)if(f.key in b.custom){const v=str(b.custom[f.key],1000,f.key);if(v&&f.type==='number'&&!Number.isFinite(Number(v)))throw fail(400,'Enter a number');if(v&&f.type==='select'&&!f.options.includes(v))throw fail(400,'Choose a listed option');p.custom[f.key]=v;}}
  if(b.stage_id&&b.stage_id!==d.stage_id){
   const s=check(await from('sf_stages').select('*').eq('id',uuid(b.stage_id,'Stage')).maybeSingle());if(!s)throw fail(404,'Stage not found');await seesPipeline(req,s.pipeline_id);
   const next={...d,...p},lack=s.required_fields.filter(f=>!String((f in {value:1,expected_close:1,lost_reason:1,title:1}?next[f]:next.custom?.[f])??'').trim());
   if(lack.length)return res.status(422).json({error:`Before moving to ${s.name}, add: ${lack.map(f=>f.replaceAll('_',' ')).join(', ')}`,missing:lack});
   p.stage_id=s.id;p.pipeline_id=s.pipeline_id;
  }
  let q=from('sf_deals').update(p).eq('id',id);if(b.version)q=q.eq('version',Number(b.version));
  const saved=check(await q.select('id,version'));if(!saved.length)throw fail(409,'Someone else just changed this deal. The latest version is loaded now.');
  if(p.owner_id&&p.owner_id!==d.owner_id){await act(req,d.lead_id,'deal','owner changed',d.title);await notify(req,p.owner_id,'deal_assigned',`${name(req)} assigned the deal “${d.title}” to you`,'#/pipelines?pipeline='+d.pipeline_id+'&lead='+d.lead_id,d.lead_id);}
  res.json(saved[0]);
 }));
 r.get('/deals/:id/history',wrap(async(req,res)=>{const d=check(await from('sf_deals').select('lead_id').eq('id',uuid(req.params.id)).maybeSingle());if(!d)throw fail(404,'Deal not found');await seesLead(req,d.lead_id);res.json(check(await from('sf_deal_history').select('*').eq('deal_id',req.params.id).order('created_at',{ascending:false})));}));
 // Pipeline layouts: everyone has their own; people who manage pipelines also set the team default.
 r.put('/layout/:pipeline',wrap(async(req,res)=>{
  const id=await seesPipeline(req,req.params.pipeline),team=req.body.scope==='team',config=cleanLayout(req.body.config);
  if(team&&!req.perms.includes('manage_pipelines'))throw fail(403,'Only people who manage pipelines can set the team layout.');
  check(await from('sf_views').upsert({id:layoutId(id,team?null:req.uid),owner_id:req.uid,entity:'deals',pipeline_id:id,name:team?TEAM:MINE,shared:team,config,updated_at:today()}));
  if(team){if(req.body.replace===true)check(await from('sf_views').delete().eq('pipeline_id',id).eq('name',MINE));await audit(req,'update','pipeline',id,'Team layout saved'+(req.body.replace===true?' and applied to everyone':''));}
  res.json({config});
 }));
 r.delete('/layout/:pipeline',wrap(async(req,res)=>{check(await from('sf_views').delete().eq('id',layoutId(uuid(req.params.pipeline),req.uid)));res.json({ok:true});}));
 r.post('/views',wrap(async(req,res)=>{const b=req.body,row={owner_id:req.uid,entity:pick(b.entity,['leads','deals'],'View type'),pipeline_id:opt(b.pipeline_id),name:str(b.name,60,'View name',true).replace(/^_+/,'')||'View',shared:b.shared===true,config:b.config&&JSON.stringify(b.config).length<20000?b.config:{}};res.json(check(await from('sf_views').insert(row).select().single()));}));
 const ownView=async req=>{const v=check(await from('sf_views').select('*').eq('id',uuid(req.params.id)).maybeSingle());if(!v||(v.owner_id!==req.uid&&!isAdmin(req)))throw fail(404,'View not found');return v;};
 r.patch('/views/:id',wrap(async(req,res)=>{const v=await ownView(req),b=req.body,p={updated_at:today()};if(isLayout(v))throw fail(404,'View not found');if('name' in b)p.name=str(b.name,60,'View name',true).replace(/^_+/,'')||'View';if('shared' in b)p.shared=b.shared===true;if(b.config&&JSON.stringify(b.config).length<20000)p.config=b.config;if('is_default' in b){p.is_default=b.is_default===true;if(p.is_default)check(await from('sf_views').update({is_default:false}).eq('owner_id',v.owner_id).eq('entity',v.entity));}res.json(check(await from('sf_views').update(p).eq('id',v.id).select().single()));}));
 r.delete('/views/:id',wrap(async(req,res)=>{const v=await ownView(req);check(await from('sf_views').delete().eq('id',v.id));res.json({ok:true});}));

 // ── Assignment and bulk actions ──
 r.post('/assign/preview',can('bulk_actions'),wrap(async(req,res)=>{
  const ids=await selection(req,'leads',req.body),mine=await scope(req),found=await rows('sf_leads','id',ids,'id,owner_id,stage'),leads=found.filter(l=>mine.includes(l.owner_id)).map(l=>({...l,closed:['won','lost'].includes(l.stage)}));
  if(!leads.length)throw fail(403,'You can assign only leads that you or your team own.');
  const load=await rpc('sf_workload',{}),want=Array.isArray(req.body.members)?req.body.members:[];const members=want.map(id=>load.find(m=>m.id===id)).filter(Boolean);
  const plan=planAssignments({leads,members,mode:req.body.mode,includeAway:req.body.include_away===true});res.json({...plan,selected:ids.length,denied:ids.length-leads.length});
 }));
 const assign=async(req,items,note,key)=>rpc('sf_apply_assignments',{p_actor:req.uid,p_items:items,p_key:key||null,p_note:note||''});
 r.post('/assign',can('bulk_actions'),wrap(async(req,res)=>{const items=req.body.items;if(!Array.isArray(items)||!items.length||items.length>10000)throw fail(400,'Nothing to assign');res.json(await assign(req,items.map(i=>({lead:uuid(i.lead),member:uuid(i.member),owner:opt(i.owner)})),str(req.body.note,500,'Note'),str(req.body.key,80,'Key',true)));}));
 r.post('/bulk',can('bulk_actions'),wrap(async(req,res)=>{
  seesRecords(req,req.body.entity);
  const b=req.body,args=b.args||{},ids=await selection(req,b.entity,b);
  if(['priority'].includes(b.action))pick(args.value,['hot','warm','cold','high','normal'],'Priority');if(['add_tags','remove_tags'].includes(b.action))args.value=tags(args.value);
  if(['add_list','remove_list'].includes(b.action))await listAccess(req,args.value);if(b.action==='follow_up')args.value=when(args.value,'Follow-up date',true);if(['campaign','pipeline','owner'].includes(b.action))uuid(args.value);
  res.json(await rpc('sf_bulk',{p_actor:req.uid,p_entity:b.entity,p_ids:ids,p_action:String(b.action),p_args:args,p_key:str(b.key,80,'Key')||null}));
 }));

 // ── Lead lists ──
 async function listAccess(req,id){const l=check(await from('sf_lists').select('*').eq('id',uuid(id,'List')).maybeSingle());if(!l)throw fail(404,'List not found');if(!isAdmin(req)&&l.owner_id!==req.uid&&!(await scope(req)).includes(l.owner_id)&&!check(await from('sf_list_members').select('member_id').eq('list_id',id).eq('member_id',req.uid).maybeSingle()))throw fail(403,'Ask the list owner for access.');return l;}
 r.get('/lists',wrap(async(req,res)=>{
  const mine=await scope(req),[lists,lm,rep]=await Promise.all([from('sf_lists').select('*').order('created_at',{ascending:false}).then(check),from('sf_list_members').select('*').then(check),rpc('sf_report',{p_uid:req.uid,p_from:'2000-01-01',p_to:today()})]);
  res.json(lists.filter(l=>mine.includes(l.owner_id)||lm.some(x=>x.list_id===l.id&&x.member_id===req.uid)).map(l=>({...l,members:lm.filter(x=>x.list_id===l.id).map(x=>x.member_id),stats:rep.lists.find(x=>x.id===l.id)||{leads:0,contacted:0,won:0}})));
 }));
 const setMembers=async(table,col,id,members)=>{const want=[...new Set((members||[]).map(m=>uuid(m)))];check(await from(table).delete().eq(col,id));if(want.length)check(await from(table).insert(want.map(member_id=>({[col]:id,member_id}))));};
 const unique=async p=>{const x=await p;if(x.error?.code==='23505')throw fail(409,'That name is already used.');return check(x);};
 r.post('/lists',can('manage_lists'),wrap(async(req,res)=>{const b=req.body,row=await unique(from('sf_lists').insert({name:str(b.name,120,'List name',true),description:str(b.description,1000,'Description'),campaign_id:opt(b.campaign_id),owner_id:req.uid}).select().single());if(b.members)await setMembers('sf_list_members','list_id',row.id,b.members);await audit(req,'create','list',row.id,row.name);res.json(row);}));
 r.patch('/lists/:id',can('manage_lists'),wrap(async(req,res)=>{const l=await listAccess(req,req.params.id),b=req.body,p={updated_at:today()};if(!(await scope(req)).includes(l.owner_id))throw fail(403,'Only the list owner can change it.');if('name' in b)p.name=str(b.name,120,'List name',true);if('description' in b)p.description=str(b.description,1000,'Description');if('campaign_id' in b)p.campaign_id=opt(b.campaign_id);if('archived' in b)p.archived_at=b.archived?today():null;const row=await unique(from('sf_lists').update(p).eq('id',l.id).select().single());if(b.members)await setMembers('sf_list_members','list_id',l.id,b.members);
  if(b.campaign_id){for(let o=0;;o+=1000){const x=check(await from('sf_list_leads').select('lead_id').eq('list_id',l.id).order('lead_id').range(o,o+999));if(x.length)await rpc('sf_bulk',{p_actor:req.uid,p_entity:'leads',p_ids:x.map(i=>i.lead_id),p_action:'campaign',p_args:{value:b.campaign_id}});if(x.length<1000)break;}}
  await audit(req,'update','list',l.id,row.name,l,row);res.json(row);}));

 // ── Campaigns ──
 r.get('/campaigns',wrap(async(req,res)=>{const [c,rep]=await Promise.all([from('sf_campaigns').select('*').order('created_at',{ascending:false}).then(check),rpc('sf_report',{p_uid:req.uid,p_from:'2000-01-01',p_to:today()})]);res.json(c.map(x=>({...x,stats:rep.campaigns.find(y=>y.id===x.id)||{leads:0,qualified:0,won:0,revenue:0}})));}));
 const campaign=b=>{const p={};if('name' in b)p.name=str(b.name,120,'Campaign name',true);if('description' in b)p.description=str(b.description,2000,'Description');if('channel' in b)p.channel=pick(b.channel,['manual','google_ads','meta_ads','website','email','linkedin','referral','custom'],'Channel');if('status' in b)p.status=pick(b.status,['planned','active','paused','completed'],'Status');if('start_on' in b)p.start_on=day(b.start_on,'Start date');if('end_on' in b)p.end_on=day(b.end_on,'End date');if('cost' in b)p.cost=money(b.cost,'Cost');if('archived' in b)p.archived_at=b.archived?today():null;if(p.start_on&&p.end_on&&p.end_on<p.start_on)throw fail(400,'End date must be after the start date');return p;};
 r.post('/campaigns',can('manage_campaigns'),wrap(async(req,res)=>{const row=check(await from('sf_campaigns').insert({...campaign({name:'',...req.body}),owner_id:req.body.owner_id?(await activeMember(req.body.owner_id)).id:req.uid}).select().single());await audit(req,'create','campaign',row.id,row.name);res.json(row);}));
 r.patch('/campaigns/:id',can('manage_campaigns'),wrap(async(req,res)=>{const before=check(await from('sf_campaigns').select('*').eq('id',uuid(req.params.id)).maybeSingle());if(!before)throw fail(404,'Campaign not found');const p={...campaign(req.body),updated_at:today()};if(req.body.owner_id)p.owner_id=(await activeMember(req.body.owner_id)).id;const row=check(await from('sf_campaigns').update(p).eq('id',before.id).select().single());await audit(req,'update','campaign',row.id,row.name,before,row);res.json(row);}));

 // ── Pipelines ──
 const COLOR=/^#[0-9a-f]{6}$/i,CATS=['new','contacted','interested','qualified','follow_up','proposal','negotiation','won','lost'];
 const pipeline=b=>{const p={};if('name' in b)p.name=str(b.name,80,'Pipeline name',true);if('description' in b)p.description=str(b.description,500,'Description');if('color' in b){if(!COLOR.test(b.color))throw fail(400,'Choose a color');p.color=b.color;}if('owner_id' in b)p.owner_id=opt(b.owner_id);if('restricted' in b)p.restricted=b.restricted===true;if('target' in b)p.target=money(b.target,'Target');return p;};
 async function saveStages(id,stages){
  if(!Array.isArray(stages)||!stages.length||stages.length>30)throw fail(400,'A pipeline needs 1 to 30 stages');
  const now=check(await from('sf_stages').select('id').eq('pipeline_id',id)),keep=new Set(stages.map(s=>s.id).filter(Boolean)),gone=now.filter(s=>!keep.has(s.id));
  const clean=stages.map((s,i)=>({...(now.some(n=>n.id===s.id)?{id:s.id}:{id:randomUUID()}),pipeline_id:id,name:str(s.name,60,'Stage name',true),color:COLOR.test(s.color)?s.color:'#78877c',category:pick(s.category,CATS,'Stage type'),probability:Math.max(0,Math.min(100,Math.round(Number(s.probability)||0))),required_fields:(s.required_fields||[]).map(f=>str(f,40,'Field')).filter(Boolean).slice(0,10),position:i}));
  for(const s of gone){const n=await from('sf_deals').select('id',{count:'exact',head:true}).eq('stage_id',s.id);if(n.count)throw fail(409,'Move the deals out of a stage before removing it.');}
  check(await from('sf_stages').upsert(clean));for(const s of gone)check(await from('sf_stages').delete().eq('id',s.id));
 }
 r.post('/pipelines',can('manage_pipelines'),wrap(async(req,res)=>{
  const b=req.body,row=check(await from('sf_pipelines').insert({...pipeline({name:'',...b}),position:99}).select().single());
  try{await saveStages(row.id,b.stages?.length?b.stages:[['New lead','#5275b7','new',5],['Contacted','#9b752f','contacted',10],['Qualified','#775db0','qualified',30],['Meeting scheduled','#3f7cac','qualified',40],['Meeting completed','#2c8d89','qualified',50],['Proposal sent','#b0642f','proposal',65],['Negotiation','#5c79a0','negotiation',80],['Won','#41845a','won',100],['Lost','#ac6664','lost',0]].map(([name,color,category,probability])=>({name,color,category,probability})));}catch(e){await from('sf_pipelines').delete().eq('id',row.id);throw e;}
  if(b.members)await setMembers('sf_pipeline_members','pipeline_id',row.id,b.members);await audit(req,'create','pipeline',row.id,row.name);res.json(row);
 }));
 r.patch('/pipelines/:id',can('manage_pipelines'),wrap(async(req,res)=>{
  const id=await seesPipeline(req,req.params.id),b=req.body,before=check(await from('sf_pipelines').select('*').eq('id',id).single()),p=pipeline(b);
  if(b.archived){if(before.is_default)throw fail(400,'The default pipeline cannot be archived.');p.archived_at=today();}
  if(Object.keys(p).length)check(await from('sf_pipelines').update(p).eq('id',id));if(b.stages)await saveStages(id,b.stages);if(b.members)await setMembers('sf_pipeline_members','pipeline_id',id,b.members);
  if(b.fields){const now=check(await from('sf_custom_fields').select('id,key').eq('pipeline_id',id)),clean=b.fields.slice(0,40).map((f,i)=>({id:now.find(n=>n.id===f.id)?.id||randomUUID(),pipeline_id:id,key:now.find(n=>n.id===f.id)?.key||('f_'+slugify(f.label).replaceAll('-','_')).slice(0,40),label:str(f.label,60,'Field name',true),type:pick(f.type,['text','number','date','select','checkbox'],'Field type'),options:tags(f.options),position:i}));if(new Set(clean.map(f=>f.key)).size!==clean.length)throw fail(400,'Two fields have the same name');const gone=now.filter(n=>!clean.some(c=>c.id===n.id));for(const g of gone)check(await from('sf_custom_fields').delete().eq('id',g.id));if(clean.length)check(await from('sf_custom_fields').upsert(clean));}
  await audit(req,'update','pipeline',id,before.name,before,p);res.json({ok:true});
 }));

 // ── Import centre ──
 const cleaned=(req)=>{const list=req.body.rows;if(!Array.isArray(list)||!list.length||list.length>500)throw fail(400,'Send 1 to 500 rows at a time');const seen=new Set();return list.map(x=>{const c=cleanRow(x,{country:/^[A-Z]{2}$/.test(req.body.country||'')?req.body.country:'IN',required:(req.body.required||[]).slice(0,20).map(String),types:req.body.types||{}});if(!Number.isInteger(c.row_no)||c.row_no<1||seen.has(c.row_no))throw fail(400,'Row numbers must be unique');seen.add(c.row_no);return c;});};
 r.post('/import/preview',can('import'),wrap(async(req,res)=>{const list=cleaned(req),ok=list.filter(x=>!x.error),dup=ok.length?await rpc('sf_import_check',{p_uid:req.uid,p_rows:ok.map(({row_no,phone,email,company})=>({row_no,phone,email,company})),p_company:req.body.match_company===true}):{};res.json(list.map(x=>({...x,duplicate:dup[x.row_no]||null})));}));
 r.post('/imports',can('import'),wrap(async(req,res)=>{
  const b=req.body,key=str(b.key,80,'Import key',true);let row=check(await from('sf_imports').select('*').eq('created_by',req.uid).eq('idempotency_key',key).maybeSingle());if(row)return res.json(row);
  if(b.list_id)await listAccess(req,b.list_id);if(b.pipeline_id)await seesPipeline(req,b.pipeline_id);if(b.assign_mode==='member')await activeMember(b.assign_to);
  row=check(await from('sf_imports').insert({idempotency_key:key,created_by:req.uid,source:str(b.source,80,'Source',true),filename:str(b.filename,200,'File name'),list_id:opt(b.list_id),campaign_id:opt(b.campaign_id),pipeline_id:opt(b.pipeline_id),duplicate_mode:pick(b.duplicate_mode||'skip',['skip','merge','update','review','create'],'Duplicate handling'),match_company:b.match_company===true,assign_mode:pick(b.assign_mode||'me',['me','round_robin','member'],'Assignment'),assign_to:b.assign_mode==='member'?b.assign_to:null,total:Math.max(0,Math.min(1e6,Number(b.total)||0))}).select().single());
  await audit(req,'import','lead',row.id,`Import started: ${row.source} ${row.filename}`);res.json(row);
 }));
 const ownImport=async req=>{const i=check(await from('sf_imports').select('*').eq('id',uuid(req.params.id)).maybeSingle());if(!i||!(await scope(req)).includes(i.created_by))throw fail(404,'Import not found');return i;};
 r.post('/imports/:id/rows',can('import'),wrap(async(req,res)=>{const i=await ownImport(req);if(i.created_by!==req.uid)throw fail(403,'Only the person who started this import can continue it.');await rpc('sf_import_batch',{p_import:i.id,p_rows:cleaned(req)});res.json({ok:true});}));
 r.post('/imports/:id/finish',can('import'),wrap(async(req,res)=>{const i=await ownImport(req);const s=(await rpc('sf_import_stats',{p_ids:[i.id]}))[i.id]||{};if(i.status==='running'){check(await from('sf_imports').update({status:'completed',finished_at:today()}).eq('id',i.id));await rpc('sf_notify',{p_to:i.created_by,p_actor:null,p_kind:'import',p_detail:`Import finished: ${s.imported||0} new, ${(s.updated||0)+(s.merged||0)} updated, ${s.invalid||0} invalid`,p_link:'#/data-dump',p_dedupe:'import:'+i.id});}res.json(s);}));
 r.get('/imports',can('import'),wrap(async(req,res)=>{const list=check(await from('sf_imports').select('*').in('created_by',await scope(req)).order('created_at',{ascending:false}).limit(100));const s=list.length?await rpc('sf_import_stats',{p_ids:list.map(i=>i.id)}):{};res.json(list.map(i=>({...i,stats:s[i.id]||{}})));}));
 r.get('/imports/:id/rows',can('import'),wrap(async(req,res)=>{const i=await ownImport(req);const out=[];for(let o=0;o<20000;o+=1000){const x=check(await from('sf_import_rows').select('row_no,status,reason,lead_id,data').eq('import_id',i.id).in('status',['invalid','failed','review','skipped']).order('row_no').range(o,o+999));out.push(...x);if(x.length<1000)break;}res.json(out);}));
 r.post('/imports/:id/resolve',can('import'),wrap(async(req,res)=>{const i=await ownImport(req),row=check(await from('sf_import_rows').select('*').eq('import_id',i.id).eq('row_no',Number(req.body.row_no)).maybeSingle());if(row?.status!=='review')throw fail(409,'This row was already reviewed.');res.json({status:await rpc('sf_import_row',{p_import:i.id,p_row:row.data,p_mode:pick(req.body.action,['create','merge','update','skip'],'Action')})});}));

 // ── Google ──
 r.post('/google/connect',wrap(async(req,res)=>{const x=await google.start(req.uid,req.body.feature);res.cookie('sf_google',x.cookie,{httpOnly:true,sameSite:'lax',secure:req.secure||req.headers['x-forwarded-proto']==='https',maxAge:600000,path:'/api/google'});res.json({url:x.url});}));
 r.delete('/google',wrap(async(req,res)=>{await google.disconnect(req.uid);await audit(req,'disconnect','google',req.uid,'Google account disconnected');res.json({ok:true});}));
 r.get('/google/calendars',wrap(async(req,res)=>res.json(await google.calendars(req.uid))));
 r.patch('/google',wrap(async(req,res)=>{const id=str(req.body.calendar_id,300,'Calendar',true);if(!(await google.calendars(req.uid)).some(c=>c.id===id))throw fail(400,'Choose one of your calendars');check(await from('sf_google_accounts').update({calendar_id:id}).eq('member_id',req.uid));res.json({ok:true});}));
 r.post('/google/sheet',can('import'),wrap(async(req,res)=>{const id=sheetId(req.body.sheet);if(!req.body.tab)return res.json(await google.sheetTabs(req.uid,id));const v=await google.sheetValues(req.uid,id,str(req.body.tab,100,'Worksheet',true));res.json({values:v.slice(0,20001),truncated:v.length>20001});}));
 r.get('/sync-runs/:id',wrap(async(req,res)=>{const s=check(await from('sf_sources').select('owner_id').eq('id',uuid(req.params.id)).maybeSingle());if(!s||(!isAdmin(req)&&s.owner_id!==req.uid))throw fail(404,'Source not found');res.json(check(await from('sf_sync_runs').select('*').eq('source_id',req.params.id).order('created_at',{ascending:false}).limit(20)));}));

 // ── Meetings ──
 const guests=v=>{const list=(Array.isArray(v)?v:[]).map(g=>({email:String(g.email||g).trim().toLowerCase()})).filter(g=>g.email);if(list.length>30)throw fail(400,'Invite at most 30 guests');for(const g of list)if(!EMAIL.test(g.email))throw fail(400,'Guest email is not valid: '+g.email.slice(0,60));return [...new Map(list.map(g=>[g.email,g])).values()];};
 const people=async m=>{const out=m.guests.map(g=>g.email);if(m.attendee_id!==m.organizer_id){const a=await google.account(m.attendee_id).catch(()=>null),u=check(await from('sf_members').select('email').eq('id',m.attendee_id).single());out.push(a?.email||u.email);}return [...new Set(out)];};
 const getMeeting=async(req,id)=>{const m=check(await from('sf_meetings').select('*').eq('id',uuid(id,'Meeting')).maybeSingle());if(!m)throw fail(404,'Meeting not found');const s=await scope(req);if(!s.includes(m.organizer_id)&&!s.includes(m.attendee_id)&&!(m.lead_id&&await rpc('sf_sees_lead',{p_uid:req.uid,p_lead:m.lead_id})))throw fail(404,'Meeting not found');return m;};
 const editMeeting=async(req,id)=>{const m=await getMeeting(req,id),s=await scope(req);if(!s.includes(m.organizer_id)&&!s.includes(m.attendee_id))throw fail(403,'Only the organizer or attendee can change this meeting.');return m;};
 const saveMeeting=async(id,p)=>check(await from('sf_meetings').update({...p,updated_at:today()}).eq('id',id).select().single());
 const clash=async(uid,a,b,except)=>{let q=from('sf_meetings').select('id,title,starts_at').eq('attendee_id',uid).eq('status','scheduled').lt('starts_at',b).gt('ends_at',a).limit(3);if(except)q=q.neq('id',except);return check(await q);};
 async function provision(m){try{return await saveMeeting(m.id,await google.createEvent(m,await people(m)));}catch(e){return saveMeeting(m.id,{conference_status:'failed',conference_error:String(e.message).slice(0,300)});}}
 r.get('/meetings',wrap(async(req,res)=>{const s=await scope(req),ids=s.join(',');let q=from('sf_meetings').select('*').or(`organizer_id.in.(${ids}),attendee_id.in.(${ids})`).order('starts_at');if(req.query.from)q=q.gte('starts_at',when(req.query.from,'From'));if(req.query.to)q=q.lte('starts_at',when(req.query.to,'To'));res.json(check(await q.limit(1000)));}));
 r.post('/meetings',wrap(async(req,res)=>{
  const b=req.body,starts=b.instant?new Date().toISOString():when(b.starts_at,'Start time',true),ends=b.instant?new Date(Date.now()+30*60000).toISOString():when(b.ends_at,'End time',true);
  if(ends<=starts)throw fail(400,'Meeting must end after it starts');if(!b.instant&&new Date(ends)<new Date())throw fail(400,'Choose a time in the future');
  try{new Intl.DateTimeFormat('en',{timeZone:b.time_zone||'Asia/Kolkata'});}catch{throw fail(400,'Time zone is not valid');}
  const lead=b.lead_id?await seesLead(req,b.lead_id):null,l=lead?check(await from('sf_leads').select('name,company,email').eq('id',lead).single()):{};
  const attendee=(await activeMember(b.attendee_id||req.uid)).id,company=str(b.company??l.company,200,'Company'),client=str(b.client_name??l.name,200,'Client');
  if(b.manual_url&&!isMeetUrl(b.manual_url))throw fail(400,'Paste a link that starts with https://meet.google.com/');
  const base=[(await workspace()).brand,slugify(company||client)||'meeting'].join('-');
  const account=google.configured()?await google.account(req.uid):null,live=account?.status==='connected'&&!b.manual_url;
  const row={title:str(b.title,200,'Title')||`Meeting with ${company||client||'client'}`,lead_id:lead,deal_id:opt(b.deal_id),company,client_name:client,organizer_id:req.uid,attendee_id:attendee,starts_at:starts,ends_at:ends,time_zone:b.time_zone||'Asia/Kolkata',description:str(b.description,5000,'Description'),agenda:str(b.agenda,5000,'Agenda'),guests:guests(b.guests),reminder_minutes:Math.max(0,Math.min(10080,Math.round(Number(b.reminder_minutes??15)||0))),conference_status:b.manual_url?'manual':live?'pending':'none',meet_url:b.manual_url||null};
  if(row.deal_id){const d=check(await from('sf_deals').select('lead_id').eq('id',row.deal_id).maybeSingle());if(!d||d.lead_id!==lead)throw fail(400,'Deal does not belong to this lead');}
  let m;for(let i=0;!m;i++){const x=await from('sf_meetings').insert({...row,slug:i?`${base}-${randomBytes(2+i).toString('hex')}`:base}).select().single();if(x.error?.code==='23505'&&i<5)continue;m=check(x);}
  if(live)m=await provision(m);
  await act(req,lead,'meeting','scheduled',m.title,{meeting_id:m.id,starts_at:m.starts_at});
  if(attendee!==req.uid)await notify(req,attendee,'meeting_invite',`${name(req)} invited you to “${m.title}”`,'#/meetings',lead);
  res.json({...m,conflicts:await clash(attendee,starts,ends,m.id)});
 }));
 r.patch('/meetings/:id',wrap(async(req,res)=>{
  const m=await editMeeting(req,req.params.id),b=req.body,p={};if(m.status==='cancelled'&&(b.status||b.starts_at))throw fail(409,'This meeting was cancelled. Schedule a new one.');
  if('title' in b)p.title=str(b.title,200,'Title',true);if('description' in b)p.description=str(b.description,5000,'Description');if('agenda' in b)p.agenda=str(b.agenda,5000,'Agenda');if('notes' in b)p.notes=str(b.notes,20000,'Notes');if('guests' in b)p.guests=guests(b.guests);
  if('starts_at' in b||'ends_at' in b){p.starts_at=when(b.starts_at||m.starts_at,'Start time',true);p.ends_at=when(b.ends_at||m.ends_at,'End time',true);if(p.ends_at<=p.starts_at)throw fail(400,'Meeting must end after it starts');if(new Date(p.starts_at).getTime()!==new Date(m.starts_at).getTime())p.reminded_at=null;}
  if('manual_url' in b){if(!isMeetUrl(b.manual_url))throw fail(400,'Paste a link that starts with https://meet.google.com/');p.meet_url=b.manual_url;p.conference_status='manual';p.conference_error='';}
  if('status' in b)p.status=pick(b.status,['scheduled','completed','cancelled','no_show'],'Status');
  const next={...m,...p};let warning=null;
  // Google is changed first: if it refuses, the CRM keeps showing the time that is really on the calendar.
  if(m.google_event_id){try{if(p.status==='cancelled'&&m.status!=='cancelled')await google.cancelEvent(m);else if(['title','description','agenda','guests','starts_at'].some(k=>k in p))await google.updateEvent(next,await people(next));}catch(e){if(p.status==='cancelled'||'starts_at' in p)throw e;warning=e.message;}}
  const row=await saveMeeting(m.id,p);
  if(p.starts_at){await act(req,m.lead_id,'meeting','rescheduled',m.title,{before:m.starts_at,after:p.starts_at});for(const u of new Set([m.organizer_id,m.attendee_id]))await notify(req,u,'meeting_invite',`“${m.title}” was rescheduled`,'#/meetings',m.lead_id);}
  if(p.status&&p.status!==m.status){await act(req,m.lead_id,'meeting',p.status.replace('_',' '),m.title);if(p.status==='cancelled')for(const u of new Set([m.organizer_id,m.attendee_id]))await notify(req,u,'meeting_invite',`“${m.title}” was cancelled`,'#/meetings',m.lead_id);}
  res.json({...row,warning});
 }));
 r.post('/meetings/:id/conference',wrap(async(req,res)=>{let m=await editMeeting(req,req.params.id);if(m.status!=='scheduled')throw fail(409,'This meeting is not scheduled.');if(m.google_event_id){const c=await google.refreshEvent(m);return res.json(await saveMeeting(m.id,c));}if((await google.account(m.organizer_id))?.status!=='connected')throw fail(409,m.organizer_id===req.uid?'Connect your Google account in Settings → Integrations first.':'The organizer must connect a Google account first.');res.json(await provision(m));}));
 r.post('/meetings/:id/invite',wrap(async(req,res)=>{const m=await editMeeting(req,req.params.id);if(!emailReady())throw fail(503,'Email is not configured on the server.');if(!m.meet_url)throw fail(409,'Create the meeting link before sending it.');if(!m.guests.length)throw fail(400,'Add a guest email first.');const link=base(req)+'/meet/'+m.slug,at=new Intl.DateTimeFormat('en-IN',{dateStyle:'full',timeStyle:'short',timeZone:m.time_zone}).format(new Date(m.starts_at));let sent=0;const failed=[];for(const g of m.guests){try{await sendMail({to:g.email,subject:m.title.replace(/[\r\n]+/g,' '),text:`You are invited to “${m.title}”.\n\nWhen: ${at} (${m.time_zone})\nJoin: ${link}\n${m.agenda?`\nAgenda:\n${m.agenda}\n`:''}\n${name(req)}`,key:`${m.id}:${g.email}:${m.starts_at}`});sent++;}catch{failed.push(g.email);}}await act(req,m.lead_id,'meeting','invitation sent',m.title);res.json({sent,failed});}));
 const base=req=>(env.APP_URL||`${req.protocol}://${req.get('host')}`).replace(/\/$/,'');

 // ── Tasks ──
 const taskFields=async(req,b,create)=>{const p={};if(create||'title' in b)p.title=str(b.title,200,'Task',true);if('description' in b)p.description=str(b.description,5000,'Description');if('priority' in b)p.priority=pick(b.priority,['low','normal','high','urgent'],'Priority');if('due_at' in b){p.due_at=when(b.due_at,'Due date');p.reminded_at=null;}if('recurrence' in b){p.recurrence=pick(b.recurrence,['none','daily','weekly','monthly'],'Repeat');if(p.recurrence!=='none'&&!b.due_at&&create)throw fail(400,'A repeating task needs a due date');}for(const k of ['lead_id','deal_id','meeting_id'])if(k in b)p[k]=opt(b[k]);if(p.lead_id)await seesLead(req,p.lead_id);if(p.meeting_id)await getMeeting(req,p.meeting_id);if(p.deal_id){const d=check(await from('sf_deals').select('lead_id').eq('id',p.deal_id).maybeSingle());if(!d)throw fail(404,'Deal not found');await seesLead(req,d.lead_id);p.lead_id=d.lead_id;}return p;};
 const getTask=async(req,id)=>{const t=check(await from('sf_tasks').select('*').eq('id',uuid(id,'Task')).maybeSingle()),s=await scope(req);if(!t||!(s.includes(t.assignee_id)||s.includes(t.created_by)))throw fail(404,'Task not found');return t;};
 const delegation=(req,x)=>from('sf_delegations').insert({mode:'permanent',note:'',...x,created_by:req.uid}).select().single().then(check);
 r.get('/tasks',wrap(async(req,res)=>{const ids=(await scope(req)).join(',');const q=done=>{let x=from('sf_tasks').select('*').or(`assignee_id.in.(${ids}),created_by.in.(${ids})`);return (done?x.in('status',['done','cancelled']).order('updated_at',{ascending:false}).limit(200):x.in('status',['open','in_progress']).order('due_at',{ascending:true,nullsFirst:false}).limit(1000)).then(check);};const [open,done]=await Promise.all([q(false),q(true)]),all=[...open,...done],lids=[...new Set(all.map(t=>t.lead_id).filter(Boolean))],leads=lids.length?await rows('sf_leads','id',lids,'id,name,company'):[];res.json(all.map(t=>({...t,lead:leads.find(l=>l.id===t.lead_id)||null})));}));
 r.post('/tasks',wrap(async(req,res)=>{const p=await taskFields(req,req.body,true),to=(await activeMember(req.body.assignee_id||req.uid)).id;const t=check(await from('sf_tasks').insert({...p,assignee_id:to,created_by:req.uid}).select().single());if(to!==req.uid){await delegation(req,{kind:'task',record_id:t.id,title:t.title,from_id:req.uid,to_id:to,note:str(req.body.note,1000,'Note')});await notify(req,to,'task_assigned',`${name(req)} assigned you: ${t.title}`,'#/tasks',t.lead_id);}await act(req,t.lead_id,'task','created',t.title);res.json(t);}));
 r.patch('/tasks/:id',wrap(async(req,res)=>{
  const t=await getTask(req,req.params.id),p={...await taskFields(req,req.body,false),updated_at:today()};if('status' in req.body){p.status=pick(req.body.status,['open','in_progress','done','cancelled'],'Status');p.completed_at=p.status==='done'?today():null;}
  // Only the first request that closes a task creates its next repeat.
  const closed=['done','cancelled'],first=p.status==='done'&&!closed.includes(t.status);let q=from('sf_tasks').update(p).eq('id',t.id);if(first)q=q.in('status',['open','in_progress']);const saved=check(await q.select());if(!saved.length)return res.json(t);
  if(first&&t.recurrence!=='none'){const due=new Date(t.due_at||Date.now());do{if(t.recurrence==='daily')due.setUTCDate(due.getUTCDate()+1);else if(t.recurrence==='weekly')due.setUTCDate(due.getUTCDate()+7);else{const d=due.getUTCDate();due.setUTCDate(1);due.setUTCMonth(due.getUTCMonth()+1);due.setUTCDate(Math.min(d,new Date(Date.UTC(due.getUTCFullYear(),due.getUTCMonth()+1,0)).getUTCDate()));}}while(due<new Date());
   check(await from('sf_tasks').insert({title:t.title,description:t.description,assignee_id:t.assignee_id,created_by:t.created_by,lead_id:t.lead_id,deal_id:t.deal_id,priority:t.priority,recurrence:t.recurrence,series_id:t.series_id||t.id,due_at:due.toISOString()}));}
  if(p.status&&p.status!==t.status){await act(req,t.lead_id,'task',p.status.replace('_',' '),t.title);if(p.status==='done')await notify(req,t.created_by,'task_done',`${name(req)} completed: ${t.title}`,'#/tasks',t.lead_id);}
  res.json(saved[0]);
 }));

 // ── Collaboration ──
 async function delegate(req,{kind,id,to,mode='permanent',ends_at=null,note='',handover_id=null}){
  const target=(await activeMember(to)).id,mine=await scope(req);let from_id,title,lead=null,calendar=null;
  if(mode==='temporary'&&!ends_at)throw fail(400,'Choose when temporary cover ends');
  if(kind==='meeting'){const m=await editMeeting(req,id);if(m.status!=='scheduled')throw fail(409,'Only scheduled meetings can be delegated');from_id=m.attendee_id;title=m.title;lead=m.lead_id;if(from_id!==target){const next=await saveMeeting(m.id,{attendee_id:target,reminded_at:null});if(m.google_event_id){try{await google.updateEvent(next,await people(next));calendar='updated';}catch{calendar='failed';}}}}
  else if(kind==='task'){const t=await getTask(req,id);from_id=t.assignee_id;title=t.title;lead=t.lead_id;if(['done','cancelled'].includes(t.status))throw fail(409,'This task is already closed');check(await from('sf_tasks').update({assignee_id:target,reminded_at:null,updated_at:today()}).eq('id',t.id));}
  else if(kind==='followup'){const f=check(await from('sf_followups').select('*').eq('id',uuid(id)).maybeSingle());if(!f||f.status!=='pending'||!mine.includes(f.owner_id))throw fail(404,'Follow-up not available');from_id=f.owner_id;title=f.title;lead=f.lead_id;check(await from('sf_followups').update({owner_id:target,reminded_at:null}).eq('id',f.id));}
  else if(kind==='lead'){lead=await seesLead(req,id);const l=check(await from('sf_leads').select('name,email,owner_id').eq('id',lead).single());if(!mine.includes(l.owner_id))throw fail(403,'Only the lead owner or their manager can hand over this lead');from_id=l.owner_id;title=l.name||l.email||'Lead';if(from_id!==target){if(mode==='temporary')check(await from('sf_collaborators').upsert({lead_id:lead,member_id:target,kind:'delegate',ends_at,note,added_by:req.uid}));else{const x=await assign(req,[{lead,member:target,owner:from_id}],note);if(!x.assigned)throw fail(409,'The lead changed owner. Reload and try again.');}}}
  else throw fail(400,'Choose what to delegate');
  if(from_id===target)throw fail(400,'This person already has it');
  const d=await delegation(req,{kind,record_id:id,title,from_id,to_id:target,mode,ends_at,note,handover_id});
  if(kind!=='lead'||mode==='temporary')await act(req,lead,kind==='lead'?'assignment':kind==='followup'?'follow_up':kind,'delegated',title,{from:from_id,to:target,mode});
  return {...d,calendar,lead_id:lead};
 }
 r.get('/delegations',wrap(async(req,res)=>{const ids=(await scope(req)).join(',');res.json(check(await from('sf_delegations').select('*').or(`to_id.in.(${ids}),from_id.in.(${ids}),created_by.in.(${ids})`).order('created_at',{ascending:false}).limit(300)));}));
 r.post('/delegations',wrap(async(req,res)=>{const b=req.body,d=await delegate(req,{kind:b.kind,id:b.id,to:b.to,mode:pick(b.mode||'permanent',['temporary','permanent'],'Duration'),ends_at:when(b.ends_at,'End'),note:str(b.note,2000,'Note')});await notify(req,d.to_id,'delegation',`${name(req)} asked you to take over ${d.kind==='followup'?'follow-up':d.kind}: ${d.title}`,'#/collaboration',d.lead_id);await audit(req,'delegate',d.kind,d.record_id,d.title,{owner:d.from_id},{owner:d.to_id,mode:d.mode});res.json(d);}));
 r.post('/delegations/:id/respond',wrap(async(req,res)=>{
  const accept=req.body.accept===true,d=check(await from('sf_delegations').update({status:accept?'accepted':'rejected',responded_at:today()}).eq('id',uuid(req.params.id)).eq('to_id',req.uid).eq('status','pending').select())[0];if(!d)throw fail(409,'This request was already answered.');
  let warning=null;
  if(!accept){ // Hand the work back to the person who had it.
   if(d.kind==='task')check(await from('sf_tasks').update({assignee_id:d.from_id}).eq('id',d.record_id).eq('assignee_id',req.uid));
   else if(d.kind==='followup')check(await from('sf_followups').update({owner_id:d.from_id,reminded_at:null}).eq('id',d.record_id).eq('owner_id',req.uid));
   else if(d.kind==='meeting'){const m=check(await from('sf_meetings').update({attendee_id:d.from_id,reminded_at:null}).eq('id',d.record_id).eq('attendee_id',req.uid).select())[0];if(m?.google_event_id)try{await google.updateEvent(m,await people(m));}catch{warning='The calendar invitation could not be updated.';}}
   else if(d.mode==='temporary')check(await from('sf_collaborators').delete().eq('lead_id',d.record_id).eq('member_id',req.uid).eq('kind','delegate'));
   else await assign(req,[{lead:d.record_id,member:d.from_id,owner:req.uid}],'Transfer declined');
  }
  await notify(req,d.created_by,'delegation',`${name(req)} ${accept?'accepted':'declined'}: ${d.title}`,'#/collaboration');res.json({ok:true,warning});
 }));
 r.get('/handover',wrap(async(req,res)=>{const [meetings,tasks,followups]=await Promise.all([from('sf_meetings').select('id,title,starts_at').eq('attendee_id',req.uid).eq('status','scheduled').gte('ends_at',today()).order('starts_at').then(check),from('sf_tasks').select('id,title,due_at').eq('assignee_id',req.uid).in('status',['open','in_progress']).order('due_at').then(check),from('sf_followups').select('id,title,due_at').eq('owner_id',req.uid).eq('status','pending').order('due_at').limit(500).then(check)]);res.json({meetings,tasks,followups});}));
 r.post('/handover',wrap(async(req,res)=>{
  const b=req.body,until=when(b.until,'Return date',true),start=when(b.from,'Leave start')||today(),to=(await activeMember(b.to)).id;if(to===req.uid)throw fail(400,'Choose another teammate');if(until<=start)throw fail(400,'Return must be after leave starts');
  const items=[['meeting',b.meetings],['task',b.tasks],['followup',b.followups]].flatMap(([kind,l])=>(l||[]).map(id=>({kind,id})));if(items.length>200)throw fail(400,'Hand over at most 200 items at once');
  const handover_id=randomUUID(),note=str(b.note,2000,'Note');let done=0;const failed=[];
  for(const i of items)try{const d=await delegate(req,{...i,to,mode:'temporary',ends_at:until,note,handover_id});done++;if(d.calendar==='failed')failed.push(d.title+': calendar invitation not updated');}catch(e){failed.push(e.message);}
  if(b.set_leave!==false)check(await from('sf_members').update({availability:'on_leave',away_from:start,away_until:until,availability_note:note.slice(0,120)}).eq('id',req.uid));
  if(done)await notify(req,to,'delegation',`${name(req)} handed over ${done} item${done>1?'s':''} until ${new Date(until).toLocaleDateString('en-IN')}`,'#/collaboration');
  await audit(req,'handover','member',req.uid,done+' items handed over',null,{to,until});res.json({done,failed});
 }));
 r.post('/leads/:id/collaborators',wrap(async(req,res)=>{const id=await seesLead(req,req.params.id),m=await activeMember(req.body.member_id),l=check(await from('sf_leads').select('name,owner_id').eq('id',id).single());if(m.id===l.owner_id)throw fail(400,'This person already owns the lead');check(await from('sf_collaborators').upsert({lead_id:id,member_id:m.id,kind:'collaborator',note:str(req.body.note,500,'Note'),added_by:req.uid}));await act(req,id,'collaborator','added',m.name||m.email);await notify(req,m.id,'collaboration',`${name(req)} ${req.body.help?'asked for your help on':'added you to'} ${l.name||'a lead'}${req.body.note?': '+String(req.body.note).slice(0,200):''}`,'#/leads?lead='+id,id);res.json({ok:true});}));
 r.delete('/leads/:id/collaborators/:member',wrap(async(req,res)=>{const id=await seesLead(req,req.params.id),l=check(await from('sf_leads').select('owner_id').eq('id',id).single());if(!(await scope(req)).includes(l.owner_id)&&req.params.member!==req.uid)throw fail(403,'Only the lead owner can remove collaborators');check(await from('sf_collaborators').delete().eq('lead_id',id).eq('member_id',uuid(req.params.member)));await act(req,id,'collaborator','removed');res.json({ok:true});}));

 // ── Contacts and companies ──
 const page=req=>({p_uid:req.uid,p_q:str(req.query.q,80,'Search'),p_limit:50,p_offset:Math.max(0,Number(req.query.offset)||0)});
 r.get('/contacts',wrap(async(req,res)=>res.json(await rpc('sf_contacts',page(req)))));
 r.get('/companies',wrap(async(req,res)=>res.json(await rpc('sf_company_list',page(req)))));
 r.patch('/companies/:id',wrap(async(req,res)=>{const id=uuid(req.params.id);if(!(await query(req,'leads',{filters:{rules:[{field:'company_id',op:'is',value:id}]},limit:1})).total)throw fail(404,'Company not found');const b=req.body,p={updated_at:today()};if('website' in b){p.website=str(b.website,300,'Website');if(p.website&&!/^https?:\/\/[^\s]+$/i.test(p.website))throw fail(400,'Website must start with https://');}if('industry' in b)p.industry=str(b.industry,100,'Industry');if('notes' in b)p.notes=str(b.notes,5000,'Notes');res.json(check(await from('sf_companies').update(p).eq('id',id).select().single()));}));

 // ── Resources ──
 const hub=hubCheck(check,fail),uploads=makeUploads({service,bucket:BUCKET,check,fail}),manages=req=>req.perms.includes('manage_resources');
 // The database decides who sees what. Before the chat and resources migration is run, the earlier rule applies.
 const visible=async req=>{const x=await service.rpc('sf_visible_resources',{p_uid:req.uid});if(x.error?.code==='PGRST202')return null;const s=new Set(check(x));return s;};
 const seesResource=(req,x,vis)=>vis?vis.has(x.id):isAdmin(req)||x.owner_id===req.uid||x.access==='team'||(x.access==='selected'&&x.shared_with.includes(req.uid));
 // People without the permission can change only their own private files, such as a quote attached to a lead.
 const editsResource=(req,x,vis)=>seesResource(req,x,vis)&&(manages(req)||(x.owner_id===req.uid&&x.access==='private'));
 const seesEntity=async(req,entity,id)=>{if(entity==='lead')await seesLead(req,id);else if(entity==='meeting')await getMeeting(req,id);else if(entity==='task')await getTask(req,id);else if(entity==='deal'){const d=check(await from('sf_deals').select('lead_id').eq('id',uuid(id)).maybeSingle());if(!d)throw fail(404,'Deal not found');await seesLead(req,d.lead_id);}else if(!(await query(req,'leads',{filters:{rules:[{field:'company_id',op:'is',value:uuid(id)}]},limit:1})).total)throw fail(404,'Company not found');};
 const getResource=async(req,id)=>{const [y,vis]=await Promise.all([from('sf_resources').select('*').eq('id',uuid(id,'Resource')).maybeSingle(),visible(req)]),x=check(y);if(!x)throw fail(404,'Resource not found');req.vis=vis;if(!seesResource(req,x,vis)){
  // A private file attached to a record is open to everyone who can see that record. Restricted resources never open this way.
  const links=vis&&(x.access!=='private'||x.archived_at)?[]:check(await from('sf_resource_links').select('entity,entity_id').eq('resource_id',x.id));let ok=false;for(const l of links)if(await seesEntity(req,l.entity,l.entity_id).then(()=>true,e=>{if(e.status!==404)throw e;return false;})){ok=true;break;}if(!ok)throw fail(404,'Resource not found');}return x;};
 const safeUrl=v=>{const s=str(v,2000,'Link',true);let u;try{u=new URL(s);}catch{throw fail(400,'Link is not valid');}if(!['https:','http:'].includes(u.protocol)||u.username)throw fail(400,'Link must start with https://');return u.href;};
 const fileVersion=async(req,f)=>{const path=String(f?.path||'');if(!path.startsWith(req.uid+'/'))throw fail(400,'File is not valid');return uploads.verify(path,f.filename);};
 const logUse=async(req,id,action)=>{if(req.vis){const {error}=await service.rpc('sf_resource_log',{p_uid:req.uid,p_id:id,p_action:action});if(error)console.error('Resource log:',error.code);}};
 const announce=async(req,id,event)=>{hub(await service.rpc('sf_resource_announce',{p_uid:req.uid,p_id:id,p_event:event}));push.soon();};
 r.post('/resources/upload',wrap(async(req,res)=>{const ext=uploads.type(str(req.body.filename,200,'File name',true),req.body.size);res.json(await uploads.link(`${req.uid}/${randomUUID()}.${ext}`,ext));}));
 r.get('/resources',wrap(async(req,res)=>{
  const vis=await visible(req),old=req.query.state==='archived'&&manages(req);let q=from('sf_resources').select('*');q=old?q.not('archived_at','is',null):q.is('archived_at',null);
  const [list,folders,fav,versions,links,categories,rules]=await Promise.all([q.order('updated_at',{ascending:false}).limit(1000).then(check),from('sf_folders').select('*').order('name').then(check),from('sf_resource_favorites').select('resource_id').eq('member_id',req.uid).then(check),from('sf_resource_versions').select('resource_id,version,filename,mime,size,created_at,created_by').order('version',{ascending:false}).limit(1000).then(check),from('sf_resource_links').select('*').limit(1000).then(check),vis?from('sf_resource_categories').select('key,name,position,archived_at').order('position').order('name').then(check):null,vis&&manages(req)?from('sf_resource_access').select('*').limit(5000).then(check):[]]);
  res.json({folders,categories,can_manage:vis?manages(req):true,resources:list.filter(x=>seesResource(req,x,vis)).map(x=>{const edit=editsResource(req,x,vis);return {...x,shared_with:edit?x.shared_with:[],rules:edit?rules.filter(a=>a.resource_id===x.id).map(({kind,value})=>({kind,value})):[],favorite:fav.some(f=>f.resource_id===x.id),can_edit:edit,versions:versions.filter(v=>v.resource_id===x.id),links:links.filter(l=>l.resource_id===x.id).length};})});
 }));
 r.get('/resources/report',can('manage_resources'),wrap(async(req,res)=>res.json(hub(await service.rpc('sf_resource_report',{p_days:Math.min(365,Math.max(1,Math.trunc(Number(req.query.days))||30))})))));
 r.get('/resources/:id',wrap(async(req,res)=>{const x=await getResource(req,req.params.id),versions=check(await from('sf_resource_versions').select('*').eq('resource_id',x.id).order('version',{ascending:false}));await logUse(req,x.id,'view');res.json({...x,shared_with:[],can_edit:editsResource(req,x,req.vis),versions:versions.map(({path,body,...v})=>v)});}));
 const resource=(req,b)=>{const p={};if('title' in b)p.title=str(b.title,200,'Title',true);if('description' in b)p.description=str(b.description,2000,'Description');if('category' in b)p.category=str(b.category,60,'Category')||'document';if('tags' in b)p.tags=tags(b.tags);if('folder_id' in b)p.folder_id=opt(b.folder_id);
  if(!manages(req)){if('access' in b&&b.access!=='private')throw fail(403,'Only administrators can publish resources.');return p;}
  if('access' in b)p.access=pick(b.access,['team','private','selected'],'Access');if('shared_with' in b)p.shared_with=(b.shared_with||[]).map(x=>uuid(x));
  if('status' in b)p.status=pick(b.status,['draft','published'],'Status');for(const k of ['featured','allow_download'])if(k in b)p[k]=b[k]===true;if('keywords' in b)p.keywords=str(b.keywords,500,'Keywords');return p;};
 const saveRules=async(id,rules)=>{if(!Array.isArray(rules)||rules.length>200)throw fail(400,'Access rules are not valid');const list=rules.map(x=>({resource_id:id,kind:pick(x?.kind,['role','team','group'],'Access rule'),value:x.kind==='role'?pick(x.value,['manager','sales','member'],'Role'):uuid(x.value,'Access rule')}));hub(await from('sf_resource_access').delete().eq('resource_id',id));if(list.length)hub(await from('sf_resource_access').insert(list));};
 const linkTo=async(req,id,b)=>{if(!b)return;const entity=pick(b.entity,['lead','deal','company','meeting','task'],'Record type');await seesEntity(req,entity,b.id);check(await from('sf_resource_links').upsert({resource_id:id,entity,entity_id:b.id}));if(entity==='lead')await act(req,b.id,'resource','attached');};
 r.post('/resources',wrap(async(req,res)=>{
  const b=req.body,kind=pick(b.kind,['file','link','article'],'Type'),vis=await visible(req);if(vis&&!b.link&&!manages(req))throw fail(403,'Only administrators can add resources.');
  // Attachments to a record stay private to the people who can see that record.
  const p={...resource(req,manages(req)?{title:'',...b}:{title:'',...b,access:'private'}),kind,owner_id:req.uid};if(!manages(req))p.access='private';
  if(b.link)await seesEntity(req,pick(b.link.entity,['lead','deal','company','meeting','task'],'Record type'),b.link.id);
  if(kind==='link')p.url=safeUrl(b.url);if(kind==='article')p.body=str(b.body,100000,'Article',true);const f=kind==='file'?await fileVersion(req,b.file):null;if(vis&&(p.status||'published')==='published')p.published_at=today();
  // Saved as a draft first, so nobody can open it in the moment before its access rules are stored.
  const live=p.status||'published';if(vis&&b.rules?.length)p.status='draft';let row=check(await from('sf_resources').insert(p).select().single());check(await from('sf_resource_versions').insert({resource_id:row.id,version:1,body:p.body||'',created_by:req.uid,...(f||{}),...(vis&&p.url?{url:p.url}:{})}));
  if(vis&&b.rules?.length){await saveRules(row.id,b.rules);if(live!=='draft')row=check(await from('sf_resources').update({status:live}).eq('id',row.id).select().single());}
  await linkTo(req,row.id,b.link);await audit(req,'create','resource',row.id,row.title);if(vis)await announce(req,row.id,b.notify===false?null:'new');res.json(row);
 }));
 r.patch('/resources/:id',wrap(async(req,res)=>{
  const x=await getResource(req,req.params.id),b=req.body,vis=req.vis;if(!editsResource(req,x,vis))throw fail(403,'You cannot change this resource.');const p={...resource(req,b),updated_at:today()};if(b.url&&x.kind==='link')p.url=safeUrl(b.url);if('archived' in b)p.archived_at=b.archived?today():null;
  const relinked=vis&&p.url&&p.url!==x.url;
  if((b.body!==undefined&&x.kind==='article')||(b.file&&x.kind==='file')||relinked){p.version=x.version+1;const f=b.file&&x.kind==='file'?await fileVersion(req,b.file):{};if(x.kind==='article')p.body=str(b.body,100000,'Article',true);const y=await from('sf_resource_versions').insert({resource_id:x.id,version:p.version,body:p.body||'',created_by:req.uid,...f,...(relinked?{url:p.url}:{}),...(vis&&b.version_note?{note:str(b.version_note,200,'What changed')}:{})});if(y.error?.code==='23505')throw fail(409,'Someone else just saved a new version. Reload and try again.');check(y);}
  const first=vis&&p.status==='published'&&!x.published_at;if(first)p.published_at=today();
  if(vis&&b.rules&&manages(req))await saveRules(x.id,b.rules);
  const row=check(await from('sf_resources').update(p).eq('id',x.id).select().single());await audit(req,b.archived?'archive':b.archived===false?'restore':first?'publish':'update','resource',x.id,row.title);if(vis)await announce(req,x.id,b.notify===false?null:first?'new':p.version?'updated':null);res.json(row);
 }));
 r.get('/attachments/:entity/:id',wrap(async(req,res)=>{const entity=pick(req.params.entity,['lead','deal','company','meeting','task'],'Record type');await seesEntity(req,entity,req.params.id);const l=check(await from('sf_resource_links').select('resource_id').eq('entity',entity).eq('entity_id',req.params.id));res.json(await linked(req,l));}));
 r.post('/resources/:id/link',wrap(async(req,res)=>{const x=await getResource(req,req.params.id);await linkTo(req,x.id,req.body);res.json({ok:true});}));
 r.put('/resources/:id/favorite',wrap(async(req,res)=>{const x=await getResource(req,req.params.id);if(req.body.on)check(await from('sf_resource_favorites').upsert({resource_id:x.id,member_id:req.uid}));else check(await from('sf_resource_favorites').delete().eq('resource_id',x.id).eq('member_id',req.uid));res.json({ok:true});}));
 r.get('/resources/:id/file',wrap(async(req,res)=>{
  const x=await getResource(req,req.params.id);let q=from('sf_resource_versions').select('*').eq('resource_id',x.id).order('version',{ascending:false}).limit(1);if(req.query.version)q=q.eq('version',Number(req.query.version)||0);const v=check(await q)[0];if(!v)throw fail(404,'Version not found');if(!v.path)return res.json({body:v.body,url:v.url||undefined});
  const locked=x.allow_download===false&&!editsResource(req,x,req.vis),shown=/^(image|video)\/|^application\/pdf$/.test(v.mime);if(locked&&(req.query.download||!shown))throw fail(403,'Downloads are turned off for this resource.');
  await logUse(req,x.id,req.query.download||!shown?'download':'view');res.json({url:await uploads.url(v.path,req.query.download?v.filename:undefined),mime:v.mime,filename:v.filename});
 }));
 r.post('/folders',can('manage_resources'),wrap(async(req,res)=>res.json(check(await from('sf_folders').insert({name:str(req.body.name,80,'Folder name',true),parent_id:opt(req.body.parent_id),created_by:req.uid}).select().single()))));
 r.patch('/folders/:id',can('manage_resources'),wrap(async(req,res)=>res.json(check(await from('sf_folders').update({name:str(req.body.name,80,'Folder name',true)}).eq('id',uuid(req.params.id)).select().single()))));
 r.delete('/folders/:id',can('manage_resources'),wrap(async(req,res)=>{const id=uuid(req.params.id),n=await from('sf_resources').select('id',{count:'exact',head:true}).eq('folder_id',id).is('archived_at',null),c=await from('sf_folders').select('id',{count:'exact',head:true}).eq('parent_id',id);if(n.count||c.count)throw fail(409,'Empty the folder before removing it.');check(await from('sf_folders').delete().eq('id',id));res.json({ok:true});}));
 r.post('/resource-categories',can('manage_resources'),wrap(async(req,res)=>{const n=str(req.body.name,60,'Category name',true),key=slugify(n)||'c-'+randomBytes(4).toString('hex'),x=await from('sf_resource_categories').insert({key,name:n}).select().single();if(x.error?.code==='23505')throw fail(409,'This category already exists.');const row=hub(x);await audit(req,'create','resource',key,'Category '+n);res.json(row);}));
 r.patch('/resource-categories/:key',can('manage_resources'),wrap(async(req,res)=>{const p={};if('name' in req.body)p.name=str(req.body.name,60,'Category name',true);if('archived' in req.body)p.archived_at=req.body.archived?today():null;const row=hub(await from('sf_resource_categories').update(p).eq('key',String(req.params.key).slice(0,60)).select().maybeSingle());if(!row)throw fail(404,'Category not found');await audit(req,'update','resource',row.key,'Category '+row.name);res.json(row);}));

 // ── Reports ──
 // The Overview page shows a person their own numbers even when Reports is off.
 r.get('/report',wrap(async(req,res)=>{if(!req.perms.includes('use_reports')&&req.query.owner!==req.uid)throw fail(403,OFF);const to=when(req.query.to,'To')||today(),start=when(req.query.from,'From')||new Date(Date.now()-30*864e5).toISOString();res.json(await rpc('sf_report',{p_uid:req.uid,p_from:start,p_to:to,p_f:{pipeline:opt(req.query.pipeline)||'',owner:opt(req.query.owner)||''}}));}));
 r.use((req,res)=>res.status(404).json({error:'Unknown API route'}));
 return r;
}

// Public branded link: /meet/company-client → the real Google Meet URL. Shows nothing else about the meeting.
export function meetRoute({service,wrap}){
 const page=(res,code,title,text)=>res.status(code).set({'Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'",'X-Robots-Tag':'noindex'}).type('html').send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><style>body{font:16px/1.5 system-ui,sans-serif;color:#1f2a24;background:#f7f8f6;display:grid;place-content:center;min-height:100vh;margin:0;padding:24px;text-align:center}h1{font-size:22px;margin:0 0 6px}p{margin:0;color:#5c6a61}</style><h1>${title}</h1><p>${text}</p></html>`);
 return wrap(async(req,res)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer'});const slug=String(req.params.slug||'').toLowerCase();
  const m=service&&/^[a-z0-9-]{1,120}$/.test(slug)?(await service.from('sf_meetings').select('status,meet_url,ends_at').eq('slug',slug).maybeSingle()).data:null;
  if(!m)return page(res,404,'Meeting not found','Check the link, or ask your contact to send it again.');
  if(m.status==='cancelled')return page(res,410,'This meeting was cancelled','Ask your contact for a new time.');
  if(m.status!=='scheduled'||Date.now()-new Date(m.ends_at)>864e5)return page(res,410,'This meeting has ended','Ask your contact if you need another meeting.');
  if(!isMeetUrl(m.meet_url))return page(res,409,'The meeting link is not ready yet','Try again in a few minutes, or ask your contact.');
  res.redirect(302,m.meet_url);
 });
}
export const googleCallback=({google,wrap,env})=>wrap(async(req,res)=>{
 const cookie=/(?:^|;\s*)sf_google=([\w-]+)/.exec(req.headers.cookie||'')?.[1],home=(env.APP_URL||'').replace(/\/$/,'')+'/#/settings?tab=integrations&google=';res.clearCookie('sf_google',{path:'/api/google'});
 if(req.query.error)return res.redirect(home+'cancelled');
 try{await google.finish({state:req.query.state,code:req.query.code,cookie});res.redirect(home+'connected');}catch(e){console.error('Google callback:',e.status||'error');res.redirect(home+'failed');}
});
export {hash};
