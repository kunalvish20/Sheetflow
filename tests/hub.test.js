// Resource hub: who may see, change, download and share. Runs the real API and migrations against the local mock.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';
const db=await createDatabase({hub:false}),supa=await startSupabase(db);
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_SERVICE_ACCOUNT_EMAIL:'',GOOGLE_PRIVATE_KEY:'',GOOGLE_CLIENT_ID:'',RESEND_API_KEY:'',SMTP_HOST:'',SMTP_USER:'',CRON_SECRET:'c'});
const {default:app}=await import('../server/index.js');const web=app.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}/api/v3/`;after(async()=>{web.closeAllConnections();web.close();await supa.close();});
const U={};for(const [k,role] of [['admin','admin'],['mia','manager'],['ana','sales'],['ben','sales'],['cyn','member']]){const id=await addUser(db,{email:k+'@example.test',name:k,role});U[k]={id,t:supa.token({id,email:k+'@example.test'})};}
const send=async(who,method,path,body)=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+U[who].t},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
const want=async(status,...a)=>{const r=await send(...a);assert.equal(r.status,status,a.slice(0,3).join(' ')+' → '+r.status+' '+JSON.stringify(r.body));return r.body;},ok=(...a)=>want(200,...a);
const upload=async(who,name,data)=>{const x=await ok(who,'POST','resources/upload',{filename:name,size:data.length});supa.files.set(x.bucket+'/'+x.path,{data:Buffer.from(data),type:x.mime});return {path:x.path,filename:name};},sees=async(who,id)=>(await ok(who,'GET','resources')).resources.some(r=>r.id===id),notes=async who=>(await db.query('select kind,detail,count from public.sf_notifications where recipient_id=$1',[U[who].id])).rows;
let old,general;

test('before the new migration, the current resources page keeps working and chat explains the step',async()=>{
 old=(await ok('admin','POST','resources',{kind:'article',title:'Old script',category:'script',body:'Hi'})).id;assert.ok(await sees('ana',old));await ok('ana','PUT',`resources/${old}/favorite`,{on:true});await ok('ana','GET',`resources/${old}/file`);
 assert.equal((await want(503,'ana','GET','chat')).code,'HUB_MIGRATION');assert.equal((await ok('ana','GET','boot')).hub,false);
});
test('the migration keeps existing resources and can be run twice',async()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261230_chat_resources_notifications.sql',import.meta.url),'utf8');await db.exec(sql);await db.exec(sql);
 const list=await ok('ana','GET','resources'),r=list.resources.find(x=>x.id===old);assert.deepEqual([r.status,r.favorite,r.can_edit,list.can_manage],['published',true,false,false]);assert.ok(list.categories.some(c=>c.key==='sop'));assert.equal((await ok('ana','GET','boot')).hub,true);general=(await ok('ana','GET','chat')).groups[0].id;
});
test('regular people can read but not create, change, publish or delete',async()=>{
 await want(403,'ana','POST','resources',{kind:'article',title:'Mine',body:'x'});await want(403,'ana','POST','resources',{kind:'article',title:'Mine',body:'x',access:'private'});await want(403,'ana','PATCH','resources/'+old,{title:'x'});await want(403,'ana','PATCH','resources/'+old,{archived:true});
 for(const a of [['POST','folders',{name:'x'}],['POST','resource-categories',{name:'x'}],['GET','resources/report']])await want(403,'ana',...a);await ok('mia','POST','resources',{kind:'article',title:'Manager note',body:'x'});
});
test('a lead attachment stays private and cannot be published or shared in chat',async()=>{
 const lead=(await ok('ana','POST','leads',{name:'Paytm',phone:'9811111111'})).id,x=await ok('ana','POST','resources',{kind:'file',title:'Photo',access:'team',featured:true,file:await upload('ana','p.pdf','%PDF-1.7'),link:{entity:'lead',id:lead}});
 assert.deepEqual([x.access,x.featured],['private',false]);await want(403,'ana','PATCH','resources/'+x.id,{access:'team'});assert.equal((await ok('ana','PATCH','resources/'+x.id,{title:'Photo 2'})).title,'Photo 2');
 await want(404,'ana','POST',`chat/groups/${general}/messages`,{key:randomUUID(),resource_id:x.id});await want(404,'ben','GET','resources/'+x.id);assert.equal((await ok('ana','GET','leads/'+lead)).resources.length,1);
});
test('visibility by role, team, group and person is enforced everywhere',async()=>{
 const team=(await ok('admin','POST','teams',{name:'Delhi'})).id;await ok('admin','PATCH','members/'+U.ben.id,{team_id:team});const grp=(await ok('admin','POST','chat/groups',{name:'Closers',members:[U.cyn.id]})).id;
 const x=await ok('admin','POST','resources',{kind:'article',title:'Zebra pricing',keywords:'discount',body:'secret',category:'pricing',access:'selected',rules:[{kind:'role',value:'manager'}]}),all=async()=>Object.fromEntries(await Promise.all(['admin','mia','ana','ben','cyn'].map(async w=>[w,await sees(w,x.id)])));
 assert.deepEqual(await all(),{admin:true,mia:true,ana:false,ben:false,cyn:false});assert.deepEqual([(await notes('mia')).filter(n=>/Zebra/.test(n.detail)).length,(await notes('ana')).filter(n=>/Zebra/.test(n.detail)).length],[1,0]);
 for(const p of ['resources/'+x.id,`resources/${x.id}/file`])await want(404,'ana','GET',p);assert.equal((await ok('ana','GET','search?q=zebra')).length,0);assert.equal((await ok('mia','GET','search?q=discount')).length,1);
 // Attaching it to a lead must not open it to people who can only see the lead.
 const lead=(await ok('ana','POST','leads',{name:'Zomato',phone:'9822222222'})).id;await ok('admin','POST',`resources/${x.id}/link`,{entity:'lead',id:lead});await want(404,'ana','GET','resources/'+x.id);assert.equal((await ok('ana','GET','leads/'+lead)).resources.length,0);assert.equal((await ok('ana','GET','attachments/lead/'+lead)).length,0);
 await ok('admin','PATCH','resources/'+x.id,{access:'selected',shared_with:[U.ana.id],rules:[{kind:'team',value:team},{kind:'group',value:grp}]});assert.deepEqual(await all(),{admin:true,mia:false,ana:true,ben:true,cyn:true});assert.equal((await notes('mia')).filter(n=>/Zebra/.test(n.detail)).length,0);
 assert.deepEqual((await ok('ana','GET','resources')).resources.find(r=>r.id===x.id).shared_with,[]);await ok('admin','PUT',`chat/groups/${grp}/members`,{remove:[U.cyn.id]});assert.equal(await sees('cyn',x.id),false);
 // A card in chat shows the name only to people who may open it.
 const m=await ok('ana','POST',`chat/groups/${general}/messages`,{key:randomUUID(),resource_id:x.id});assert.equal(m.resource.title,'Zebra pricing');assert.equal(m.resource.category,'Pricing');const other=(await ok('cyn','GET',`chat/groups/${general}/messages`)).messages.find(y=>y.id===m.id);assert.deepEqual(other.resource,{restricted:true});
 const live=(await db.query("select topic,payload from realtime.messages where event='message' and payload::text like '%'||$1||'%'",[m.id])).rows;assert.ok(live.length===5&&live.filter(r=>/Zebra/.test(JSON.stringify(r.payload))).every(r=>['admin','ana','ben'].some(w=>r.topic==='user:'+U[w].id)));assert.ok(!(await notes('cyn')).some(n=>/Zebra/.test(n.detail)));
 await want(404,'cyn','POST',`chat/groups/${general}/messages`,{key:randomUUID(),resource_id:x.id});
});
test('drafts, publishing, versions, archive and restore',async()=>{
 const x=await ok('admin','POST','resources',{kind:'link',title:'Tool',url:'https://example.test/a',category:'tool',status:'draft'});assert.equal(await sees('ana',x.id),false);assert.ok(!(await notes('ana')).some(n=>/Tool/.test(n.detail)));await want(404,'admin','POST',`chat/groups/${general}/messages`,{key:randomUUID(),resource_id:x.id});
 await ok('admin','PATCH','resources/'+x.id,{status:'published'});assert.ok(await sees('ana',x.id));assert.deepEqual((await notes('ana')).filter(n=>/Tool/.test(n.detail)),[{kind:'resource_new',detail:'New resource: Tool',count:1}]);
 await ok('admin','PATCH','resources/'+x.id,{url:'https://example.test/b',version_note:'New address'});await ok('admin','PATCH','resources/'+x.id,{description:'Small fix'});const v=(await ok('ana','GET','resources/'+x.id)).versions;assert.deepEqual(v.map(y=>[y.version,y.url,y.note]),[[2,'https://example.test/b','New address'],[1,'https://example.test/a','']]);assert.deepEqual((await notes('ana')).filter(n=>/Tool/.test(n.detail)).map(n=>[n.kind,n.count]),[['resource_updated',2]]);
 await ok('admin','PATCH','resources/'+x.id,{archived:true});assert.equal(await sees('ana',x.id),false);await want(404,'ana','GET','resources/'+x.id);assert.ok(!(await notes('ana')).some(n=>/Tool/.test(n.detail)));assert.ok((await ok('admin','GET','resources?state=archived')).resources.some(r=>r.id===x.id));assert.ok(!(await ok('ana','GET','resources?state=archived')).resources.some(r=>r.id===x.id));await ok('admin','PATCH','resources/'+x.id,{archived:false});assert.ok(await sees('ana',x.id));
 await ok('admin','POST','resources',{kind:'article',title:'Office closed',category:'announcement',body:'Friday'});assert.ok((await notes('ana')).some(n=>n.kind==='announcement'));
});
test('download permission and usage numbers',async()=>{
 const x=await ok('admin','POST','resources',{kind:'file',title:'Deck',allow_download:false,file:await upload('admin','deck.pdf','%PDF-1.7 x')}),y=await ok('admin','POST','resources',{kind:'file',title:'Sheet',allow_download:false,file:await upload('admin','s.csv','a,b')});
 assert.ok((await ok('ana','GET',`resources/${x.id}/file`)).url);await want(403,'ana','GET',`resources/${x.id}/file?download=1`);await want(403,'ana','GET',`resources/${y.id}/file`);await ok('admin','GET',`resources/${y.id}/file?download=1`);
 await ok('admin','PATCH','resources/'+x.id,{allow_download:true});await ok('ana','GET',`resources/${x.id}/file?download=1`);await ok('ana','GET',`resources/${x.id}`);await ok('ben','GET',`resources/${x.id}`);
 const row=(await ok('admin','GET','resources/report?days=30')).find(r=>r.id===x.id);assert.deepEqual([row.views,row.downloads,row.people],[2,1,2]);await want(400,'admin','POST','resources',{kind:'file',title:'v',file:await upload('admin','v.mp4','not a video')});await ok('admin','POST','resources',{kind:'file',title:'v',file:await upload('admin','v.mp4','\0\0\0\x18ftypmp42')});
});
test('custom categories and folders',async()=>{
 const c=await ok('admin','POST','resource-categories',{name:'Case studies'});assert.equal(c.key,'case-studies');await want(409,'admin','POST','resource-categories',{name:'Case studies'});await ok('admin','PATCH','resource-categories/'+c.key,{name:'Client stories'});await ok('admin','POST','resources',{kind:'article',title:'A story',body:'x',category:c.key});await want(400,'admin','POST','resources',{kind:'article',title:'B',body:'x',category:'nope'});
 const f=await ok('admin','POST','folders',{name:'HR'});assert.equal((await ok('admin','PATCH','folders/'+f.id,{name:'People'})).name,'People');await ok('admin','DELETE','folders/'+f.id);
});
