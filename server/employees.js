import express from 'express';
import {cleanAccess,ROLES} from './access.js';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,EMAIL=/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]{2,}$/;
export const ACCESS_STEP='Access for each employee needs one database step: run supabase/migrations/20261231_employee_access.sql in the Supabase SQL Editor.';

// Everything the admin does with people: add, change role and access, make a sign-in link. Administrators only.
export function createEmployees({env,service,auth,admin,wrap,fail,check,forgetMembers,sendMail,emailReady}){
 const r=express.Router(),from=t=>service.from(t);
 const uuid=(v,l='Record')=>{if(!UUID.test(String(v||'')))throw fail(400,l+' is not valid');return v;},ids=(v,l)=>{if(!Array.isArray(v)||v.length>500)throw fail(400,l+' are not valid');return [...new Set(v.map(x=>uuid(x,l)))];};
 const nameOf=v=>{const s=String(v||'').trim();if(s.length<2||s.length>100)throw fail(400,'Enter a name with 2 to 100 characters');return s;},roleOf=v=>{if(!ROLES.includes(v))throw fail(400,'Choose a role');return v;};
 const target=v=>{if(v===null||v===undefined||v==='')return null;const n=Number(v);if(!Number.isFinite(n)||n<0||n>=1e12)throw fail(400,'Target must be a positive number');return n;};
 const ready=req=>'access' in req.member,need=req=>{if(!ready(req))throw Object.assign(fail(503,ACCESS_STEP),{code:'ACCESS_MIGRATION'});};
 const audit=async(req,action,id,summary,before=null,after=null)=>{const {error}=await from('sf_audit').insert({actor_id:req.uid,action,entity:'member',entity_id:id,summary:summary.slice(0,300),before,after});if(error)console.error('Audit log:',error.code);};
 const person=async id=>{const m=check(await from('sf_members').select('*').eq('id',uuid(id,'Employee')).maybeSingle());if(!m)throw fail(404,'Employee not found');if(m.role==='admin')throw fail(403,'The administrator account cannot be changed here.');return m;};
 // The one-time code sits after #, so link previews in WhatsApp or email never send it to the server and cannot use it up.
 const signInLink=async(req,type,email,name)=>{
  const {data,error}=await service.auth.admin.generateLink({type,email,...(name?{options:{data:{name}}}:{})});if(error)throw fail(502,error.message);
  return {id:data.user.id,link:`${(env.APP_URL||`${req.protocol}://${req.get('host')}`).replace(/\/$/,'')}/#/join?${new URLSearchParams({code:data.properties.hashed_token,type})}`};
 };
 const mail=async(m,link)=>{if(!emailReady())return false;try{await sendMail({to:m.email,subject:'Your SheetFlow account',text:`Hello ${m.name},\n\nOpen this link to choose your password and sign in to SheetFlow:\n${link}\n\nThe link works once and expires soon. If it has expired, ask your admin for a new one.`,key:`join:${m.id}:${Date.now()}`});return true;}catch(e){console.error('Invitation email:',e.code||'error');return false;}};
 r.use(auth,admin);

 r.get('/',wrap(async(req,res)=>{
  const [members,seen,ws,groups,inGroups]=await Promise.all([from('sf_members').select('*').order('created_at').then(check),from('sf_devices').select('owner_id,last_seen').order('last_seen',{ascending:false}).limit(1000).then(check),from('sf_workspace').select('role_perms,seat_limit').eq('id',1).single().then(check),from('sf_chat_groups').select('id,name,is_default').is('archived_at',null).order('name'),from('sf_chat_members').select('group_id,member_id').limit(1000)]);
  res.json({ready:ready(req),role_perms:ws.role_perms,seat_limit:ws.seat_limit,groups:groups.error||inGroups.error?[]:groups.data.map(g=>({...g,members:inGroups.data.filter(x=>x.group_id===g.id).map(x=>x.member_id)})),
   members:members.map(m=>({id:m.id,name:m.name,email:m.email,role:m.role,status:m.status,invited:m.status==='pending'&&!!m.approved_at,team_id:m.team_id,monthly_target:m.monthly_target,access:m.access||{},created_at:m.created_at,last_seen:seen.find(d=>d.owner_id===m.id)?.last_seen||null}))});
 }));
 r.post('/',wrap(async(req,res)=>{
  need(req);const b=req.body,email=String(b.email||'').trim().toLowerCase(),name=nameOf(b.name),role=roleOf(b.role),team_id=b.team_id?uuid(b.team_id,'Team'):null,monthly_target=target(b.monthly_target);if(!EMAIL.test(email)||email.length>254)throw fail(400,'Enter a valid email address');
  const [all,ws]=await Promise.all([from('sf_members').select('email,status,approved_at').then(check),from('sf_workspace').select('seat_limit').eq('id',1).single().then(check)]);
  if(all.some(m=>m.email.toLowerCase()===email))throw fail(409,'This email already has an account. Find it in the list.');
  if(all.filter(m=>m.status==='active'||(m.status==='pending'&&m.approved_at)).length>=ws.seat_limit)throw fail(409,`All ${ws.seat_limit} seats are in use. Raise the number in Settings → Workspace, or disable someone first.`);
  const {id,link}=await signInLink(req,'invite',email,name);
  // Stays pending until the first sign-in, so no leads go to someone who has not joined yet. Approval is already given here.
  check(await service.rpc('sf_set_member',{p_id:id,p_role:role,p_status:'pending'}));check(await from('sf_members').update({name,team_id,monthly_target,access:cleanAccess(b.access),approved_at:new Date().toISOString()}).eq('id',id));
  await audit(req,'create',id,`${name} added as ${role}`,null,{role,team_id,access:cleanAccess(b.access)});res.json({id,link,emailed:b.send_email===true&&await mail({id,name,email},link)});
 }));
 r.post('/:id/link',wrap(async(req,res)=>{
  const m=await person(req.params.id);if(m.status==='disabled')throw fail(409,'Activate this employee first.');
  const {link}=await signInLink(req,'recovery',m.email);await audit(req,'sign-in link',m.id,`New sign-in link made for ${m.name||m.email}`);res.json({link,emailed:req.body?.send_email===true&&await mail({...m,name:m.name||m.email},link)});
 }));
 r.patch('/:id',wrap(async(req,res)=>{
  const b=req.body,m=await person(req.params.id),p={},role='role' in b?roleOf(b.role):m.role,status='status' in b?b.status:m.status;if(!['active','disabled','pending'].includes(status))throw fail(400,'Choose a status');
  if('name' in b)p.name=nameOf(b.name);if('team_id' in b)p.team_id=b.team_id?uuid(b.team_id,'Team'):null;if('monthly_target' in b)p.monthly_target=target(b.monthly_target);if('access' in b){need(req);p.access=cleanAccess(b.access);}
  if(ready(req)&&status!==m.status)p.approved_at=null;
  const want=Object.fromEntries(['pipelines','lists','groups'].filter(k=>k in b).map(k=>[k,ids(b[k],k)]));
  if(role!==m.role||status!==m.status)check(await service.rpc('sf_set_member',{p_id:m.id,p_role:role,p_status:status}));
  if(Object.keys(p).length)check(await from('sf_members').update(p).eq('id',m.id));
  for(const [k,table,col] of [['pipelines','sf_pipeline_members','pipeline_id'],['lists','sf_list_members','list_id']])if(want[k]){
   const now=check(await from(table).select(col).eq('member_id',m.id)).map(x=>x[col]),add=want[k].filter(x=>!now.includes(x)),drop=now.filter(x=>!want[k].includes(x));
   if(drop.length)check(await from(table).delete().eq('member_id',m.id).in(col,drop));if(add.length)check(await from(table).insert(add.map(x=>({[col]:x,member_id:m.id}))));
  }
  if(want.groups){
   const [groups,mine]=await Promise.all([from('sf_chat_groups').select('id,is_default').is('archived_at',null).then(check),from('sf_chat_members').select('group_id').eq('member_id',m.id).then(check)]);
   for(const g of groups.filter(g=>!g.is_default)){const now=mine.some(x=>x.group_id===g.id),on=want.groups.includes(g.id);if(now!==on)check(await service.rpc('sf_chat_set_members',{p_uid:req.uid,p_group:g.id,p_add:on?[m.id]:[],p_remove:on?[]:[m.id]}));}
  }
  forgetMembers();const pickOld=Object.fromEntries(['role','status',...Object.keys(p)].map(k=>[k,m[k]??null]));await audit(req,'update',m.id,`${p.name||m.name||m.email}: ${status!==m.status?({active:'activated',disabled:'disabled',pending:'set to waiting'}[status]):'role or access changed'}`,pickOld,{role,status,...p,...want});res.json({ok:true});
 }));
 return r;
}
