// Employees and access: adding people, sign-in links, and every switch enforced by the server and the database.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';
import {PAGES,ACTIONS,OPEN,ROLES,permsFor} from '../server/access.js';
const db=await createDatabase({access:false}),supa=await startSupabase(db);
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_SERVICE_ACCOUNT_EMAIL:'',GOOGLE_PRIVATE_KEY:'',GOOGLE_CLIENT_ID:'',RESEND_API_KEY:'',SMTP_HOST:'',SMTP_USER:'',CRON_SECRET:'c',APP_URL:'https://crm.example.test'});
const {default:app}=await import('../server/index.js');const web=app.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}/api/`;after(async()=>{web.closeAllConnections();web.close();await supa.close();});
const U={};for(const [k,role] of [['admin','admin'],['mia','manager'],['ana','sales'],['ben','sales']]){const id=await addUser(db,{email:k+'@example.test',name:k,role});U[k]={id,t:supa.token({id,email:k+'@example.test'})};}
const send=async(t,method,path,body)=>{const r=await fetch(base+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+(U[t]?.t||t)},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
const want=async(status,...a)=>{const r=await send(...a);assert.equal(r.status,status,a.slice(1,3).join(' ')+' → '+r.status+' '+JSON.stringify(r.body));return r.body;},ok=(...a)=>want(200,...a);
const rest=(t,method,path,body)=>fetch(supa.url+'/'+path,{method,headers:{'Content-Type':'application/json',Prefer:'return=representation',Authorization:'Bearer '+(U[t]?.t||t)},body:body?JSON.stringify(body):undefined}),one=async(q,a)=>(await db.query(q,a)).rows[0];
const access=(who,perms={},scope)=>ok('admin','PATCH','v3/employees/'+U[who].id,{access:{perms,...(scope?{scope}:{})}}),row=async who=>(await ok('admin','GET','v3/employees')).members.find(m=>m.id===U[who].id);
const codeOf=link=>Object.fromEntries(new URLSearchParams(link.split('?')[1])),verify=async link=>{const c=codeOf(link),r=await rest('anon','POST','auth/v1/verify',{token_hash:c.code,type:c.type});return {status:r.status,body:await r.json()};};

test('before the SQL is run, roles still work and adding people explains the step',async()=>{
 const d=await ok('admin','GET','v3/employees');assert.equal(d.ready,false);assert.equal(d.members.length,4);await ok('admin','PATCH','v3/employees/'+U.ben.id,{role:'member'});assert.equal((await row('ben')).role,'member');await ok('admin','PATCH','v3/employees/'+U.ben.id,{role:'sales'});
 for(const x of [['POST','v3/employees',{name:'New One',email:'n@example.test',role:'sales'}],['PATCH','v3/employees/'+U.ben.id,{access:{perms:{use_chat:false}}}]])assert.equal((await want(503,'admin',...x)).code,'ACCESS_MIGRATION');
 assert.deepEqual((await ok('ana','GET','v3/boot')).perms,permsFor('sales'));
});
test('the migration can run twice and the database follows the same rule as the server',async()=>{
 const sql=readFileSync(new URL('../supabase/migrations/20261231_employee_access.sql',import.meta.url),'utf8');await db.exec(sql);assert.deepEqual((await db.exec(sql)).at(-1).rows,[{access_ready:true}]);await ok('admin','PATCH','v3/employees/'+U.ben.id,{name:'ben'});
 assert.deepEqual((await ok('ana','GET','v3/boot')).perms,permsFor('sales'),'nothing changes until an admin changes it');
 for(const role of ROLES)for(const p of OPEN)for(const saved of [undefined,false,true])for(const mine of [undefined,false,true]){
  const roles=saved===undefined?{}:{[role]:{[p]:saved}},a=mine===undefined?{}:{perms:{[p]:mine}};await db.query('update public.sf_workspace set role_perms=$1',[JSON.stringify(roles)]);await db.query('update public.sf_members set role=$2,access=$3 where id=$1',[U.ben.id,role,JSON.stringify(a)]);
  assert.equal((await one('select public.sf_may($1,$2) v',[U.ben.id,p])).v,permsFor(role,roles,a).includes(p),[role,p,saved,mine].join());
 }
 await db.query("update public.sf_workspace set role_perms='{}'");await db.query("update public.sf_members set role='sales',access='{}' where id=$1",[U.ben.id]);await access('ben');
});
test('only the administrator can manage employees, and nobody can raise their own access',async()=>{
 for(const who of ['mia','ana'])for(const x of [['GET','v3/employees'],['POST','v3/employees',{name:'Xx',email:'x@example.test',role:'sales'}],['PATCH','v3/employees/'+U.ana.id,{role:'manager'}],['POST',`v3/employees/${U.ben.id}/link`,{}]])await want(403,who,...x);
 for(const p of [{access:{scope:'all'}},{role:'admin'},{approved_at:new Date().toISOString()}])assert.ok((await rest('ana','PATCH','rest/v1/sf_members?id=eq.'+U.ana.id,p)).status>=400);assert.deepEqual((await row('ana')).access,{});
 await want(403,'admin','PATCH','v3/employees/'+U.admin.id,{status:'disabled'});await want(403,'admin','POST',`v3/employees/${U.admin.id}/link`,{});await want(400,'admin','PATCH','v3/employees/'+U.ana.id,{role:'admin'});
});
test('an added employee gets a one-time link, chooses a password and is in without another approval',async()=>{
 await ok('admin','PATCH','v3/workspace',{seat_limit:5});const team=(await ok('admin','POST','v3/teams',{name:'Mumbai'})).id;
 await want(400,'admin','POST','v3/employees',{name:'Cyn Rao',email:'not an email',role:'sales'});await want(400,'admin','POST','v3/employees',{name:'Cyn Rao',email:'cyn@example.test',role:'admin'});await want(409,'admin','POST','v3/employees',{name:'Ana',email:'ANA@example.test',role:'sales'});
 const x=await ok('admin','POST','v3/employees',{name:'Cyn Rao',email:'Cyn@Example.test',role:'sales',team_id:team,access:{perms:{use_reports:false,made_up:true},scope:'nonsense'}});assert.match(x.link,/^https:\/\/crm\.example\.test\/#\/join\?code=\w+&type=invite$/);assert.equal(x.emailed,false);U.cyn={id:x.id};
 const m=await row('cyn');assert.deepEqual([m.name,m.email,m.role,m.status,m.invited,m.team_id,m.access],['Cyn Rao','cyn@example.test','sales','pending',true,team,{perms:{use_reports:false}}]);
 await want(409,'admin','POST','v3/employees',{name:'One More',email:'more@example.test',role:'sales'});
 assert.ok(!JSON.stringify((await db.query('select * from public.sf_audit')).rows).includes(codeOf(x.link).code),'the code is never logged');
 const v=await verify(x.link);assert.equal(v.status,200);U.cyn.t=v.body.access_token;assert.equal((await verify(x.link)).status,403,'works once');
 await want(403,'cyn','GET','v3/boot');assert.equal((await ok('cyn','POST','join')).status,'active');const b=await ok('cyn','GET','v3/boot');assert.ok(!b.perms.includes('use_reports'));assert.equal((await row('cyn')).invited,false);
 const again=await ok('admin','POST',`v3/employees/${U.cyn.id}/link`,{});assert.equal(codeOf(again.link).type,'recovery');assert.equal((await verify(again.link)).status,200);
});
test('people who sign up by themselves, or were set back to waiting, cannot open their own account',async()=>{
 const id=await addUser(db,{email:'self@example.test',name:'Self',status:'pending'}),t=supa.token({id,email:'self@example.test'});assert.equal((await ok(t,'POST','join')).status,'pending');await want(403,t,'GET','v3/boot');
 await ok('admin','PATCH','v3/employees/'+U.cyn.id,{status:'disabled'});await want(403,'cyn','GET','v3/boot');assert.equal((await ok('cyn','POST','join')).status,'disabled');await want(409,'admin','POST',`v3/employees/${U.cyn.id}/link`,{});
 await ok('admin','PATCH','v3/employees/'+U.cyn.id,{status:'pending'});assert.equal((await ok('cyn','POST','join')).status,'pending');await ok('admin','PATCH','v3/employees/'+U.cyn.id,{status:'active'});await ok('cyn','GET','v3/boot');
});
test('every page switch closes its own API and nothing else',async()=>{
 const pipe=(await ok('ana','GET','v3/boot')).pipelines[0].id,q=e=>({entity:e,q:{limit:1}}),R={use_leads:[['GET','v3/lists']],use_campaigns:[['GET','v3/campaigns']],use_pipelines:[['POST','v3/query',q('deals')],['POST','v3/export',q('deals')],['DELETE','v3/layout/'+pipe]],use_contacts:[['GET','v3/contacts'],['GET','v3/companies']],use_chat:[['GET','v3/chat'],['GET','v3/chat/search?q=hi']],use_calls:[['GET','v3/calls/setup'],['GET','v3/calls']],use_meetings:[['GET','v3/meetings']],use_tasks:[['GET','v3/tasks']],use_collaboration:[['GET','v3/delegations'],['GET','v3/handover']],use_resources:[['GET','v3/resources']],use_reports:[['GET','v3/report']]};
 assert.deepEqual(Object.keys(R),PAGES);
 for(const p of PAGES){await access('ana',{[p]:false});for(const [k,list] of Object.entries(R))for(const x of list)await want(k===p?403:200,'ana',...x);assert.ok(!(await ok('ana','GET','v3/boot')).perms.includes(p));}
 await access('ana',Object.fromEntries(PAGES.map(p=>[p,false])));await want(403,'ana','POST','v3/query',q('leads'));await ok('ana','GET','v3/report?owner='+U.ana.id);await ok('ana','GET','v3/chat/push').catch(()=>{});
 await access('ana',{use_leads:false,manage_lists:true});await want(403,'ana','POST','v3/lists',{name:'x'});await access('ana');
});
test('action switches: add leads, email, import, export',async()=>{
 const lead=(await ok('ana','POST','v3/leads',{name:'First',phone:'9811111111',email:'f@example.test'})).id;await access('ana',{add_leads:false,send_email:false,import:false,export:false});
 await want(403,'ana','POST','v3/leads',{name:'Second',phone:'9811111112'});assert.ok((await rest('ana','POST','rest/v1/sf_leads',{name:'Direct',owner_id:U.ana.id})).status>=400,'the database refuses it too');
 await want(403,'ana','POST','email',{leadId:lead,subject:'Hi',body:'Hi'});await want(403,'ana','POST','sources',{});await want(403,'ana','POST','v3/import/preview',{rows:[{row_no:1}]});await want(403,'ana','POST','v3/export',{entity:'leads',q:{}});
 await ok('ana','GET','v3/leads/'+lead);await access('ana');assert.equal((await rest('ana','POST','rest/v1/sf_leads',{name:'Direct',owner_id:U.ana.id})).status,201);
 // A role setting applies to everyone in the role except where the person has their own.
 await ok('admin','PATCH','v3/workspace',{role_perms:{sales:{export:false,use_calls:false}}});await want(403,'ben','GET','v3/calls');await access('ben',{use_calls:true});await ok('ben','GET','v3/calls');await want(403,'ben','POST','v3/export',{entity:'leads',q:{}});await ok('admin','PATCH','v3/workspace',{role_perms:{}});await access('ben');
});
test('whose work a person sees: own, team, everyone',async()=>{
 const team=(await ok('admin','POST','v3/teams',{name:'Delhi',manager_id:U.mia.id})).id;for(const k of ['ana','ben'])await ok('admin','PATCH','v3/employees/'+U[k].id,{team_id:team});
 const mk=async w=>(await ok(w,'POST','v3/leads',{name:'Lead of '+w,phone:'98222222'+(10+Object.keys(U).indexOf(w))})).id,L={ana:await mk('ana'),ben:await mk('ben'),cyn:await mk('cyn'),admin:await mk('admin')};
 const seen=async w=>(await Promise.all(Object.entries(L).map(async([k,id])=>(await send(w,'GET','v3/leads/'+id)).status===200&&k))).filter(Boolean).join();
 assert.equal(await seen('ana'),'ana');assert.equal(await seen('mia'),'ana,ben');await access('ana',{},'team');assert.equal(await seen('ana'),'ana,ben');await access('ana',{},'all');assert.equal(await seen('ana'),'ana,ben,cyn,admin');assert.equal((await (await rest('ana','GET','rest/v1/sf_leads?select=id&id=eq.'+L.cyn)).json()).length,1);
 await access('mia',{},'own');assert.equal(await seen('mia'),'');await access('mia');await access('ana');assert.equal(await seen('ana'),'ana');assert.deepEqual((await ok('mia','GET','v3/boot')).scope.sort(),[U.mia.id,U.ana.id,U.ben.id].sort());
});
test('with chat or resources off, no live message, notification or search result arrives',async()=>{
 const g=(await ok('ana','GET','v3/chat')).groups[0].id,say=body=>ok('admin','POST',`v3/chat/groups/${g}/messages`,{key:randomUUID(),body}),live=async(w,t)=>Number((await one("select count(*) n from realtime.messages where topic=$1 and payload::text like $2",['user:'+U[w].id,'%'+t+'%'])).n);
 await say('@ana before');assert.ok(await live('ana','before')>=1);await access('ana',{use_chat:false,use_resources:false});await say('@ana after');assert.equal(await live('ana','after'),0);assert.ok(await live('ben','after')>=1);assert.equal(Number((await one("select count(*) n from public.sf_notifications where recipient_id=$1 and detail like '%after%'",[U.ana.id])).n),0);await want(403,'ana','POST',`v3/chat/groups/${g}/messages`,{key:randomUUID(),body:'hi'});
 const r=await ok('admin','POST','v3/resources',{kind:'article',title:'Quokka guide',body:'x'});await want(404,'ana','GET','v3/resources/'+r.id);assert.equal((await ok('ana','GET','v3/search?q=quokka')).length,0);assert.equal((await ok('ben','GET','v3/search?q=quokka')).length,1);assert.equal(Number((await one('select count(*) n from public.sf_notifications where recipient_id=$1 and resource_id=$2',[U.ana.id,r.id])).n),0);
 // Their own lead files are not part of the Resources page and stay available.
 const lead=(await ok('ana','POST','v3/leads',{name:'Files',phone:'9833333333'})).id,f=await ok('ana','POST','v3/resources',{kind:'article',title:'Quote',body:'10%',link:{entity:'lead',id:lead}});await ok('ana','GET',`v3/resources/${f.id}/file`);assert.equal((await ok('ana','GET','v3/leads/'+lead)).resources.length,1);
 // A task given by a teammate still notifies.
 await ok('admin','POST','v3/tasks',{title:'Call Quokka Ltd',assignee_id:U.ana.id});assert.ok(await live('ana','Call Quokka')>=1);await access('ana');
});
test('restricted pipelines, lead lists and chat groups are chosen on the same page',async()=>{
 const p=(await ok('admin','POST','v3/pipelines',{name:'Enterprise',restricted:true,members:[U.ben.id]})).id,l=(await ok('admin','POST','v3/lists',{name:'Expo'})).id,g=(await ok('admin','POST','v3/chat/groups',{name:'Closers',members:[U.ben.id]})).id,has=async w=>{const b=await ok(w,'GET','v3/boot');return [b.pipelines.some(x=>x.id===p),(await ok(w,'GET','v3/lists')).some(x=>x.id===l),(await ok(w,'GET','v3/chat')).groups.some(x=>x.id===g)];};
 assert.deepEqual(await has('ana'),[false,false,false]);await ok('admin','PATCH','v3/employees/'+U.ana.id,{pipelines:[p],lists:[l],groups:[g]});assert.deepEqual(await has('ana'),[true,true,true]);assert.deepEqual(await has('ben'),[true,false,true],'others keep theirs');
 await ok('admin','PATCH','v3/employees/'+U.ana.id,{pipelines:[],lists:[],groups:[]});assert.deepEqual(await has('ana'),[false,false,false]);assert.equal((await ok('ana','GET','v3/chat')).groups.length,1,'General stays');await want(400,'admin','PATCH','v3/employees/'+U.ana.id,{pipelines:['x']});
 assert.ok((await ok('admin','GET','v3/audit?entity=member')).rows.some(r=>/role or access changed/.test(r.summary)));assert.ok(ACTIONS.length);
});
