import express from 'express';
import {randomUUID} from 'node:crypto';
import {makeUploads} from './files.js';
import {isPushEndpoint} from './push.js';
import {OFF} from './access.js';

export const CHAT_BUCKET='sheetflow-chat';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,EMOJI=/^\p{RGI_Emoji}$/v;
export const HUB_STEP='Chat and the resource hub need one database step: run supabase/migrations/20261230_chat_resources_notifications.sql in the Supabase SQL Editor.';
// Control and text-direction characters are removed; emoji joiners stay. The text is always shown as text, never as HTML.
export const plain=v=>String(v??'').replace(/\r\n?/g,'\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'').trim();
export const hubCheck=(check,fail)=>r=>{
 const code=r.error?.code;if(/^SF\d{3}$/.test(code||''))throw fail(Number(code.slice(2)),r.error.message);
 try{return check(r);}catch(e){if(e.code==='MIGRATION')throw Object.assign(Error(HUB_STEP),{status:503,code:'HUB_MIGRATION'});throw e;}
};

export function createChat({service,auth,wrap,fail,check:base,push}){
 const r=express.Router(),check=hubCheck(base,fail),from=t=>service.from(t),rpc=async(n,a)=>check(await service.rpc(n,a));
 const uuid=(v,l='Record')=>{if(!UUID.test(String(v||'')))throw fail(400,l+' is not valid');return v;},opt=(v,l)=>v?uuid(v,l):null,ids=(v,l)=>{if(v===undefined)return [];if(!Array.isArray(v)||v.length>500)throw fail(400,l+' are not valid');return [...new Set(v.map(x=>uuid(x,l)))];};
 const seq=v=>{if(v===undefined||v==='')return null;const n=Number(v);if(!Number.isSafeInteger(n)||n<0)throw fail(400,'Position is not valid');return n;},when=v=>{if(!v)return null;const d=new Date(v);if(isNaN(d))throw fail(400,'Date is not valid');return d.toISOString();};
 const isAdmin=req=>req.member.role==='admin',admin=(req,res,next)=>isAdmin(req)?next():next(fail(403,'Admin access required.')),inGroup=async(req,id)=>{if(!await rpc('sf_in_group',{p_uid:req.uid,p_group:uuid(id,'Group')}))throw fail(404,'Group not found');return id;};
 const uploads=makeUploads({service,bucket:CHAT_BUCKET,check:base,fail});
 const body=v=>{if(v!==undefined&&typeof v!=='string')throw fail(400,'Messages must be text');const s=plain(v);if([...s].length>4000)throw fail(400,'Messages can have up to 4,000 characters');return s;};
 const only=(b,keys)=>{const extra=Object.keys(b||{}).filter(k=>!keys.includes(k));if(extra.length)throw fail(400,'Not allowed in a message: '+extra.slice(0,5).join(', ').slice(0,100));};
 // Without chat, only this browser's address for other notifications stays open.
 r.use(auth,(req,res,next)=>req.perms.includes('use_chat')||req.path==='/push'?next():next(fail(403,OFF)));

 // ── Reading ──
 r.get('/',wrap(async(req,res)=>res.json(await rpc('sf_chat_home',{p_uid:req.uid}))));
 r.get('/groups/:id',wrap(async(req,res)=>res.json(await rpc('sf_chat_group',{p_uid:req.uid,p_group:uuid(req.params.id,'Group')}))));
 r.get('/groups/:id/messages',wrap(async(req,res)=>res.json(await rpc('sf_chat_page',{p_uid:req.uid,p_group:uuid(req.params.id,'Group'),p_before:seq(req.query.before),p_after:seq(req.query.after),p_around:seq(req.query.around),p_limit:seq(req.query.limit)||40}))));
 r.get('/messages/:id',wrap(async(req,res)=>{const m=check(await from('sf_chat_messages').select('id,group_id,seq').eq('id',uuid(req.params.id,'Message')).maybeSingle());if(!m)throw fail(404,'Message not found');await inGroup(req,m.group_id);res.json(m);}));
 r.get('/search',wrap(async(req,res)=>{const q=plain(req.query.q).slice(0,100),b=req.query;if(!q&&!b.member&&!b.from&&!b.to&&!b.group)return res.json([]);res.json(await rpc('sf_chat_search',{p_uid:req.uid,p_q:q,p_group:opt(b.group,'Group'),p_member:opt(b.member,'Member'),p_from:when(b.from),p_to:when(b.to),p_before:when(b.before)}));}));
 r.post('/groups/:id/read',wrap(async(req,res)=>res.json(await rpc('sf_chat_read',{p_uid:req.uid,p_group:uuid(req.params.id,'Group'),p_read:seq(req.body.read)||0,p_delivered:seq(req.body.delivered)||0}))));
 r.put('/groups/:id/notify',wrap(async(req,res)=>{if(!['all','mentions','none'].includes(req.body.mode))throw fail(400,'Choose a notification setting');await inGroup(req,req.params.id);check(await from('sf_chat_members').update({notify:req.body.mode}).eq('group_id',req.params.id).eq('member_id',req.uid));res.json({ok:true});}));

 // ── Writing ── The database repeats every permission check made here.
 r.post('/groups/:id/messages',wrap(async(req,res)=>{
  const b=req.body,group=uuid(req.params.id,'Group');only(b,['key','body','reply_to','resource_id','files','kind']);const files=b.files===undefined?[]:b.files,kind=b.kind||'text';
  if(!Array.isArray(files)||files.length>5)throw fail(400,'Attach up to 5 files');if(files.length&&!isAdmin(req))throw fail(403,'Only administrators can share files in chat');
  if(!['text','announcement'].includes(kind))throw fail(400,'Message type is not valid');if(kind==='announcement'&&!isAdmin(req))throw fail(403,'Only administrators can post announcements');
  const args={p_uid:req.uid,p_group:group,p_key:uuid(b.key,'Message key'),p_body:body(b.body),p_reply:opt(b.reply_to,'Reply'),p_resource:opt(b.resource_id,'Resource'),p_kind:kind};
  if(files.length)await inGroup(req,group);
  const checked=[];for(const f of files){const path=String(f?.path||'');if(!new RegExp(`^${group}/[0-9a-f-]{36}\\.[a-z0-9]{2,5}$`,'i').test(path))throw fail(400,'File is not valid');checked.push(await uploads.verify(path,f.filename));}
  const m=await rpc('sf_chat_send',{...args,p_files:checked});push.soon();res.json(m);
 }));
 r.post('/groups/:id/upload',admin,wrap(async(req,res)=>{const group=await inGroup(req,req.params.id),ext=uploads.type(req.body.filename,req.body.size);res.json(await uploads.link(`${group}/${randomUUID()}.${ext}`,ext));}));
 r.patch('/messages/:id',wrap(async(req,res)=>{only(req.body,['body']);const m=await rpc('sf_chat_edit',{p_uid:req.uid,p_id:uuid(req.params.id,'Message'),p_body:body(req.body.body)});push.soon();res.json(m);}));
 r.delete('/messages/:id',wrap(async(req,res)=>{const x=await rpc('sf_chat_delete',{p_uid:req.uid,p_id:uuid(req.params.id,'Message')});await uploads.remove(x.paths);res.json(x.message);}));
 r.post('/messages/:id/react',wrap(async(req,res)=>{const emoji=String(req.body.emoji||'');if(!EMOJI.test(emoji))throw fail(400,'Choose an emoji');res.json(await rpc('sf_chat_react',{p_uid:req.uid,p_id:uuid(req.params.id,'Message'),p_emoji:emoji,p_on:req.body.on!==false}));}));
 r.post('/messages/:id/pin',admin,wrap(async(req,res)=>{const m=await rpc('sf_chat_pin',{p_uid:req.uid,p_id:uuid(req.params.id,'Message'),p_on:req.body.on!==false});push.soon();res.json(m);}));
 // Links to private files last five minutes and are made only for people in the group.
 r.get('/files/:id',wrap(async(req,res)=>{const f=check(await from('sf_chat_files').select('*').eq('id',uuid(req.params.id,'File')).maybeSingle());if(!f)throw fail(404,'File not found');await inGroup(req,f.group_id);res.json({url:await uploads.url(f.path,req.query.download?f.filename:undefined),mime:f.mime,filename:f.filename});}));

 // ── Administration ──
 r.post('/groups',admin,wrap(async(req,res)=>{const members=ids(req.body.members,'Members'),id=await rpc('sf_chat_save_group',{p_uid:req.uid,p_id:null,p_name:groupName(req.body.name),p_description:about(req.body.description)});if(members.length)await rpc('sf_chat_set_members',{p_uid:req.uid,p_group:id,p_add:members,p_remove:[]});push.soon();res.json({id});}));
 const groupName=v=>{const s=plain(v).replace(/\s+/g,' ');if(!s||s.length>60)throw fail(400,'Group name must be 1 to 60 characters');return s;},about=v=>{const s=plain(v);if(s.length>300)throw fail(400,'Description can have up to 300 characters');return s;};
 r.patch('/groups/:id',admin,wrap(async(req,res)=>{const b=req.body;await rpc('sf_chat_save_group',{p_uid:req.uid,p_id:uuid(req.params.id,'Group'),p_name:'name' in b?groupName(b.name):null,p_description:'description' in b?about(b.description):null,p_archived:typeof b.archived==='boolean'?b.archived:null});res.json({ok:true});}));
 r.put('/groups/:id/members',admin,wrap(async(req,res)=>{await rpc('sf_chat_set_members',{p_uid:req.uid,p_group:uuid(req.params.id,'Group'),p_add:ids(req.body.add,'Members'),p_remove:ids(req.body.remove,'Members')});push.soon();res.json({ok:true});}));
 r.patch('/settings',admin,wrap(async(req,res)=>{
  const now=await rpc('sf_chat_settings',{}),b=req.body,next={...now};if('everyone_roles' in b){if(!Array.isArray(b.everyone_roles)||b.everyone_roles.some(x=>!['admin','manager','sales','member'].includes(x)))throw fail(400,'Roles are not valid');next.everyone_roles=[...new Set(['admin',...b.everyone_roles])];}
  if('default_notify' in b){if(!['all','mentions','none'].includes(b.default_notify))throw fail(400,'Choose a notification setting');next.default_notify=b.default_notify;}for(const k of ['notify_resource_new','notify_resource_updated','notify_pins'])if(typeof b[k]==='boolean')next[k]=b[k];
  check(await from('sf_workspace').update({chat_settings:next}).eq('id',1));check(await from('sf_audit').insert({actor_id:req.uid,action:'update',entity:'chat',summary:'Chat and notification policy changed',before:now,after:next}));res.json(next);
 }));
 r.get('/admin/files',admin,wrap(async(req,res)=>{const o=Math.max(0,Number(req.query.offset)||0),x=await from('sf_chat_files').select('id,group_id,message_id,uploader_id,filename,mime,size,created_at',{count:'exact'}).order('created_at',{ascending:false}).range(o,o+49);if(x.error)check(x);res.json({rows:x.data,total:x.count});}));
 r.delete('/files/:id',admin,wrap(async(req,res)=>{const path=await rpc('sf_chat_remove_file',{p_uid:req.uid,p_id:uuid(req.params.id,'File')});await uploads.remove([path]);res.json({ok:true});}));

 // ── This browser's push address ──
 r.put('/push',wrap(async(req,res)=>{
  const s=req.body||{},k=s.keys||{};if(!push.ready())throw fail(503,'Push notifications are not set up on the server.');if(!isPushEndpoint(s.endpoint)||!/^[\w-]{80,100}=*$/.test(k.p256dh||'')||!/^[\w-]{16,40}=*$/.test(k.auth||''))throw fail(400,'This browser gave an address that is not supported');
  check(await from('sf_push_subscriptions').upsert({member_id:req.uid,endpoint:s.endpoint,p256dh:k.p256dh,auth:k.auth,device:plain(s.device).slice(0,80)},{onConflict:'endpoint'}));
  const mine=check(await from('sf_push_subscriptions').select('id').eq('member_id',req.uid).order('created_at',{ascending:false}));if(mine.length>10)check(await from('sf_push_subscriptions').delete().in('id',mine.slice(10).map(x=>x.id)));res.json({ok:true});
 }));
 r.delete('/push',wrap(async(req,res)=>{check(await from('sf_push_subscriptions').delete().eq('endpoint',String(req.body?.endpoint||'')).eq('member_id',req.uid));res.json({ok:true});}));
 r.use((req,res)=>res.status(404).json({error:'Unknown API route'}));
 return r;
}
