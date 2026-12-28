// Google and email are labelled mocks here. No request leaves this machine.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import nodemailer from 'nodemailer';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';

const db=await createDatabase(),supa=await startSupabase(db);
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_SERVICE_ACCOUNT_EMAIL:'',GOOGLE_PRIVATE_KEY:'',EMAIL_PROVIDER:'smtp',SMTP_HOST:'smtp.example.test',SMTP_PORT:'587',SMTP_SECURE:'false',SMTP_USER:'u',SMTP_PASS:'p p',EMAIL_FROM:'crm@example.test',RESEND_API_KEY:'',CRON_SECRET:'cron-test',APP_URL:'http://crm.example.test',GOOGLE_REDIRECT_URI:'',GOOGLE_CLIENT_ID:'client',GOOGLE_CLIENT_SECRET:'secret',TOKEN_ENCRYPTION_KEY:'x'.repeat(40)});
const mails=[];let smtp;nodemailer.createTransport=o=>{smtp=o;return {sendMail:async m=>{mails.push(m);return {accepted:[m.to],messageId:'mock-'+mails.length};}};};
// MOCK Google: calendar events live in a Map; the Meet link is created "later", as Google really does.
const events=new Map(),mock={pendingReads:1,refuse:false,revoked:false,sheet:[['Name','Phone','City'],['Riya','9811122233','Delhi'],['Bad','12','Pune']]},realFetch=globalThis.fetch;
globalThis.fetch=async(url,o={})=>{
 const u=new URL(String(url.url||url)),J=(b,s=200)=>new Response(s===204?null:JSON.stringify(b),{status:s});
 if(u.hostname==='127.0.0.1')return realFetch(url,o);
 if(u.href==='https://oauth2.googleapis.com/token'){const p=new URLSearchParams(String(o.body));if(p.get('grant_type')==='refresh_token')return mock.revoked?J({error:'invalid_grant'},400):J({access_token:'fresh',expires_in:3600});return p.get('code_verifier')?J({access_token:'at',refresh_token:'SECRET-REFRESH',expires_in:3600,id_token:'x.'+Buffer.from(JSON.stringify({email:'a.google@example.test'})).toString('base64url')+'.y',scope:'openid email https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly https://www.googleapis.com/auth/spreadsheets.readonly'}):J({},400);}
 if(u.hostname==='oauth2.googleapis.com')return J({});
 if(u.hostname==='sheets.googleapis.com')return u.pathname.includes('/values/')?J({values:mock.sheet}):J({properties:{title:'Leads'},sheets:[{properties:{sheetId:0,title:'Sheet1'}}]});
 if(u.hostname==='www.googleapis.com'){
  if(mock.unauthorized)return J({error:{message:'Invalid Credentials'}},401);
  if(mock.refuse)return J({error:{message:'Forbidden by mock'}},403);
  const id=decodeURIComponent(u.pathname.split('/events/')[1]||'');
  if(o.method==='POST'){const b=JSON.parse(o.body);if(events.has(b.id))return J({error:{message:'exists'}},409);events.set(b.id,{...b,reads:0,conferenceData:{createRequest:{status:{statusCode:'pending'}}}});return J(events.get(b.id));}
  if(o.method==='DELETE'){events.delete(id);return J(null,204);}
  const e=events.get(id);if(!e)return J({error:{message:'gone'}},404);if(o.method==='PATCH'){Object.assign(e,JSON.parse(o.body));return J(e);}
  if(++e.reads>=mock.pendingReads)e.conferenceData={createRequest:{status:{statusCode:'success'}},entryPoints:[{entryPointType:'video',uri:'https://meet.google.com/abc-defg-hij'}]};return J(e);
 }
 throw Error('Unexpected outside request: '+u.hostname);
};
const {default:app}=await import('../server/index.js');
const web=app.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}`;
after(async()=>{web.closeAllConnections();web.close();await supa.close();});
const U={};for(const [k,role] of [['admin','admin'],['a','sales'],['b','sales'],['m','member']]){const id=await addUser(db,{email:k+'@example.test',name:'User '+k,role});U[k]={id,t:supa.token({id,email:k+'@example.test'})};}
const call=async(who,method,path,body)=>{const r=await realFetch(base+'/api/'+path,{method,headers:{'Content-Type':'application/json',...(who?{Authorization:'Bearer '+U[who].t}:{})},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json(),headers:r.headers};};
const ok=async(...a)=>{const r=await call(...a);assert.equal(r.status,200,a.slice(0,3).join(' ')+' → '+JSON.stringify(r.body));return r.body;};
const code=async(want,...a)=>{const r=await call(...a);assert.equal(r.status,want,a.slice(0,3).join(' ')+' → '+r.status+' '+JSON.stringify(r.body));return r.body;};
const lead=async(who,name,phone,extra={})=>(await ok(who,'POST','v3/leads',{name,phone,company:name+' Ltd',...extra})).id;
const soon=(h=24)=>new Date(Date.now()+h*36e5).toISOString();
const connect=async who=>{const r=await call(who,'POST','v3/google/connect',{feature:'calendar'});const u=new URL(r.body.url);assert.equal(u.searchParams.get('code_challenge_method'),'S256');return {state:u.searchParams.get('state'),cookie:r.headers.get('set-cookie').split(';')[0]};};
const callback=(state,cookie)=>realFetch(`${base}/api/google/callback?code=c&state=${state}`,{redirect:'manual',headers:cookie?{Cookie:cookie}:{}});

test('access: signed out, wrong role, unknown fields',async()=>{
 await code(401,null,'GET','v3/boot');await code(403,'a','POST','v3/pipelines',{name:'X'});await code(403,'m','POST','v3/lists',{name:'X'});await code(403,'a','PATCH','v3/workspace',{seat_limit:50});await code(403,'a','GET','v3/audit');
 const b=await ok('a','GET','v3/boot');assert.equal(b.pipelines.length,3);assert.equal(b.google.connected,false);assert.ok(!JSON.stringify(b).includes('secret'));
 await code(400,'admin','POST','v3/query',{entity:'leads',q:{filters:{rules:[{field:'evil',op:'is',value:'1'}]}}});
});
test('leads: phone clean-up, duplicate warning, private to owner, stage and deal rules',async()=>{
 const id=await lead('a','Paytm','98765 43210');const w=await ok('a','GET','v3/leads/'+id);assert.equal(w.lead.phone,'+919876543210');assert.equal(w.deals.length,1);
 assert.equal((await code(409,'a','POST','v3/leads',{name:'Again',phone:'09876543210'})).duplicate,id);assert.equal((await code(409,'b','POST','v3/leads',{name:'Again',phone:'9876543210'})).duplicate,null);
 await code(404,'b','GET','v3/leads/'+id);await code(404,'b','PATCH','v3/leads/'+id,{name:'x'});await code(404,'b','PATCH','v3/deals/'+w.deals[0].id,{value:1});
 const d=w.deals[0],boot=await ok('admin','GET','v3/boot'),ai=boot.pipelines.find(p=>p.name==='AI Sales');
 const stages=ai.stages.map(s=>s.name==='Won'?{...s,required_fields:['value']}:s);await ok('admin','PATCH','v3/pipelines/'+ai.id,{stages,fields:[{label:'Use case',type:'select',options:['Chatbot','Voice']}]});
 assert.deepEqual((await code(422,'a','PATCH','v3/deals/'+d.id,{stage_id:ai.stages.find(s=>s.name==='Won').id})).missing,['value']);
 await ok('a','PATCH','v3/deals/'+d.id,{stage_id:ai.stages[0].id,version:d.version});await code(409,'a','PATCH','v3/deals/'+d.id,{value:10,version:d.version});
 await code(400,'a','PATCH','v3/deals/'+d.id,{custom:{f_use_case:'Other'}});await ok('a','PATCH','v3/deals/'+d.id,{custom:{f_use_case:'Voice'},value:90000,stage_id:ai.stages.find(s=>s.name==='Won').id});
 const after=await ok('a','GET','v3/leads/'+id);assert.equal(after.deals.length,1);assert.equal(after.lead.stage,'won');assert.equal(after.deals[0].custom.f_use_case,'Voice');assert.equal((await ok('a','GET',`v3/deals/${d.id}/history`)).length,3);
 await code(409,'admin','PATCH','v3/pipelines/'+ai.id,{stages:stages.filter(s=>s.name!=='Won')});
});
test('import: preview, named list, safe retry, error rows, review',async()=>{
 const list=await ok('a','POST','v3/lists',{name:'December Cold Leads'});await code(409,'a','POST','v3/lists',{name:'december cold leads'});
 const rows=[{row_no:2,name:'Riya',phone:'9811111111'},{row_no:3,name:'Bad',phone:'12'},{row_no:4,name:'Paytm again',phone:'+91 9876543210'}];
 const p=await ok('a','POST','v3/import/preview',{rows});assert.equal(p[0].phone,'+919811111111');assert.ok(p[1].error);assert.equal(p[2].duplicate.name,'Paytm');
 assert.equal((await ok('b','POST','v3/import/preview',{rows}))[2].duplicate.name,'Owned by another teammate');
 const make=()=>ok('a','POST','v3/imports',{key:'imp-1',source:'CSV',filename:'x.csv',list_id:list.id,duplicate_mode:'review',total:3}),im=await make();assert.equal((await make()).id,im.id);
 for(let i=0;i<2;i++)await ok('a','POST',`v3/imports/${im.id}/rows`,{rows});await code(404,'b','POST',`v3/imports/${im.id}/rows`,{rows});
 assert.deepEqual(await ok('a','POST',`v3/imports/${im.id}/finish`,{}),{imported:1,invalid:1,review:1});
 assert.equal((await ok('a','GET',`v3/imports/${im.id}/rows`)).length,2);assert.equal((await ok('a','POST',`v3/imports/${im.id}/resolve`,{row_no:4,action:'merge'})).status,'merged');await code(409,'a','POST',`v3/imports/${im.id}/resolve`,{row_no:4,action:'merge'});
 assert.equal((await ok('a','GET','v3/lists'))[0].stats.leads,2);await code(403,'b','PATCH','v3/lists/'+list.id,{name:'Mine'});
 assert.equal((await ok('b','POST','v3/query',{entity:'leads',q:{filters:{rules:[{field:'list_id',op:'is',value:list.id}]}}})).total,0);await ok('a','PATCH','v3/lists/'+list.id,{members:[U.b.id]});
 assert.equal((await ok('b','POST','v3/query',{entity:'leads',q:{filters:{rules:[{field:'list_id',op:'is',value:list.id}]}}})).total,2);await ok('a','PATCH','v3/lists/'+list.id,{members:[]});
});
test('bulk assignment of every matching lead, by preview, with leave respected',async()=>{
 for(let i=0;i<6;i++)await lead('a','Bulk '+i,'90000000'+(10+i));const all={filters:{rules:[{field:'name',op:'contains',value:'Bulk'}]}};
 await ok('b','PUT','v3/availability',{availability:'on_leave',away_until:soon()});
 let p=await ok('a','POST','v3/assign/preview',{all,mode:'round_robin',members:[U.b.id,U.admin.id]});assert.deepEqual(p.skipped,[U.b.id]);assert.equal(p.items.length,6);
 await ok('b','PUT','v3/availability',{availability:'available'});p=await ok('a','POST','v3/assign/preview',{all,mode:'round_robin',members:[U.b.id,U.admin.id]});assert.deepEqual(p.summary.map(s=>s.new),[3,3]);
 const [x,y]=await Promise.all([ok('a','POST','v3/assign',{items:p.items,key:'k'}),ok('a','POST','v3/assign',{items:p.items,key:'k'})]);assert.equal(x.assigned,6);assert.equal(y.assigned,6);assert.ok(x.replayed||y.replayed);
 assert.equal((await ok('a','POST','v3/query',{entity:'leads',q:all})).total,0);await code(403,'a','POST','v3/assign/preview',{ids:p.items.map(i=>i.lead),mode:'single',members:[U.a.id]});
 assert.equal((await ok('admin','POST','v3/bulk',{entity:'leads',all,action:'add_tags',args:{value:['festive']},key:'t'})).changed,6);await code(403,'m','POST','v3/export',{entity:'leads',q:{}});assert.equal((await ok('admin','POST','v3/export',{entity:'leads',q:all})).rows.length,6);
});
test('meetings work without Google, then create a real-flow Meet link through the mock',async()=>{
 const l=await lead('a','Amazon','9822222222');const no=await ok('a','POST','v3/meetings',{lead_id:l,starts_at:soon(),ends_at:soon(25)});assert.equal(no.conference_status,'none');assert.equal(no.slug,'sheetflow-amazon-ltd');
 assert.equal((await realFetch(base+'/meet/'+no.slug,{redirect:'manual'})).status,409);
 const c=await connect('a');assert.match((await callback(c.state,null)).headers.get('location'),/failed/,'another browser cannot finish the sign-in');
 const c2=await connect('a');assert.match((await callback(c2.state,c2.cookie)).headers.get('location'),/connected/);assert.match((await callback(c2.state,c2.cookie)).headers.get('location'),/failed/,'state works once');
 const row=(await db.query('select tokens from public.sf_google_accounts')).rows[0];assert.ok(!row.tokens.includes('SECRET'));
 await ok('admin','PATCH','v3/workspace',{brand:'Creator Navigator'});mock.pendingReads=2;
 const m=await ok('a','POST','v3/meetings',{lead_id:l,company:'Paytm',starts_at:soon(30),ends_at:soon(31),guests:[{email:'client@example.test'}]});assert.equal(m.slug,'creator-navigator-paytm');assert.equal(m.conference_status,'ready');
 const again=await ok('a','POST','v3/meetings',{company:'Paytm',starts_at:soon(40),ends_at:soon(41)});assert.match(again.slug,/^creator-navigator-paytm-[0-9a-f]{4,12}$/);
 const go=await realFetch(base+'/meet/'+m.slug,{redirect:'manual'});assert.equal(go.status,302);assert.equal(go.headers.get('location'),'https://meet.google.com/abc-defg-hij');
 assert.equal((await ok('a','POST',`v3/meetings/${m.id}/invite`,{})).sent,1);assert.match(mails.at(-1).text,/crm\.example\.test\/meet\/creator-navigator-paytm/);
 await code(404,'b','PATCH','v3/meetings/'+m.id,{title:'x'});
 const g=events.get(m.id.replaceAll('-',''));const d=await ok('a','POST','v3/delegations',{kind:'meeting',id:m.id,to:U.b.id,note:'On leave'});assert.equal(d.calendar,'updated');assert.ok(g.attendees.some(x=>x.email==='b@example.test'));
 assert.equal((await db.query('select owner_id from public.sf_leads where id=$1',[l])).rows[0].owner_id,U.a.id,'lead owner is unchanged');await ok('b','GET','v3/leads/'+l);
 await ok('b','POST',`v3/delegations/${d.id}/respond`,{accept:false});await code(404,'b','GET','v3/leads/'+l);assert.ok(!g.attendees.some(x=>x.email==='b@example.test'));
 mock.refuse=true;const before=(await ok('a','GET','v3/meetings')).find(x=>x.id===m.id).starts_at;await code(403,'a','PATCH','v3/meetings/'+m.id,{starts_at:soon(50),ends_at:soon(51)});assert.equal((await ok('a','GET','v3/meetings')).find(x=>x.id===m.id).starts_at,before);
 const bad=await ok('a','POST','v3/meetings',{company:'Fail',starts_at:soon(60),ends_at:soon(61)});assert.equal(bad.conference_status,'failed');assert.equal(bad.meet_url,null);mock.refuse=false;assert.equal((await ok('a','POST',`v3/meetings/${bad.id}/conference`,{})).conference_status,'ready');
 await ok('a','PATCH','v3/meetings/'+m.id,{starts_at:soon(50),ends_at:soon(51)});await ok('a','PATCH','v3/meetings/'+m.id,{status:'cancelled'});assert.ok(!events.has(m.id.replaceAll('-','')));assert.equal((await realFetch(base+'/meet/'+m.slug,{redirect:'manual'})).status,410);
 await code(400,'a','POST','v3/meetings',{company:'X',starts_at:soon(),ends_at:soon(25),manual_url:'https://evil.test/x'});
 mock.unauthorized=mock.revoked=true;await code(409,'a','GET','v3/google/calendars');assert.equal((await ok('a','GET','v3/boot')).google.status,'reconnect');mock.unauthorized=mock.revoked=false;
 const c3=await connect('a');await callback(c3.state,c3.cookie);assert.equal((await ok('a','GET','v3/boot')).google.connected,true);
});
test('Google Sheets through a personal account, then disconnect',async()=>{
 const url='https://docs.google.com/spreadsheets/d/abcdefghijklmnopqrstuvwxyz/edit';assert.deepEqual((await ok('a','POST','v3/google/sheet',{sheet:url})).tabs,[{id:0,title:'Sheet1'}]);assert.equal((await ok('a','POST','v3/google/sheet',{sheet:url,tab:'Sheet1'})).values.length,3);
 const s=await ok('a','POST','sources',{label:'Mine',sheetId:url,tab:'Sheet1',personal:true,dedupe:true});await code(409,'a','POST','sources/'+s.id+'/sync');await ok('admin','PATCH','sources/'+s.id,{enabled:true});const r=await ok('a','POST','sources/'+s.id+'/sync');assert.equal(r.inserted,2);assert.equal((await ok('a','GET','v3/sync-runs/'+s.id)).length,1);
 assert.equal((await db.query("select phone from public.sf_leads where name='Riya' and source='Google Sheets'")).rows[0].phone,'+919811122233');
 await ok('a','DELETE','v3/google');assert.equal((await ok('a','GET','v3/boot')).google.connected,false);
});
test('tasks: repeat once, private, handover for leave',async()=>{
 const t=await ok('a','POST','v3/tasks',{title:'Weekly call',due_at:soon(-1),recurrence:'weekly'});await Promise.all([ok('a','PATCH','v3/tasks/'+t.id,{status:'done'}),ok('a','PATCH','v3/tasks/'+t.id,{status:'done'})]);
 assert.equal((await ok('a','GET','v3/tasks')).filter(x=>x.title==='Weekly call'&&x.status==='open').length,1);await code(404,'b','PATCH','v3/tasks/'+t.id,{title:'x'});
 const h=await ok('a','GET','v3/handover');const r=await ok('a','POST','v3/handover',{to:U.b.id,until:soon(72),tasks:h.tasks.map(x=>x.id),meetings:h.meetings.map(x=>x.id),note:'Family function'});assert.equal(r.done,h.tasks.length+h.meetings.length);
 assert.equal((await ok('a','GET','v3/boot')).members.find(m=>m.id===U.a.id).away,true);assert.ok((await ok('b','GET','v3/delegations')).filter(d=>d.mode==='temporary').length>=1);await ok('a','PUT','v3/availability',{availability:'available'});
});
test('resources: content check, privacy, versions',async()=>{
 const up=async(name,data)=>{const x=await ok('admin','POST','v3/resources/upload',{filename:name,size:data.length});supa.files.set(x.bucket+'/'+x.path,{data:Buffer.from(data),type:x.mime});return {path:x.path,filename:name,size:data.length};};
 await code(400,'admin','POST','v3/resources/upload',{filename:'x.exe',size:5});await code(400,'admin','POST','v3/resources',{kind:'file',title:'Fake',file:await up('fake.pdf','<script>')});
 const x=await ok('admin','POST','v3/resources',{kind:'file',title:'Price list',file:await up('price.pdf','%PDF-1.7 test'),access:'selected',shared_with:[U.b.id]});
 await code(404,'a','GET',`v3/resources/${x.id}/file`);assert.ok((await ok('b','GET',`v3/resources/${x.id}/file`)).url);await code(403,'b','PATCH','v3/resources/'+x.id,{title:'x'});await code(400,'admin','POST','v3/resources',{kind:'link',title:'Bad',url:'javascript:alert(1)'});
 const art=await ok('admin','POST','v3/resources',{kind:'article',title:'SOP',body:'One'});await ok('admin','PATCH','v3/resources/'+art.id,{body:'Two'});assert.equal((await ok('b','GET',`v3/resources/${art.id}/file?version=1`)).body,'One');
});
test('existing SMTP email, notifications by email, cron and old routes still work',async()=>{
 const id=await lead('a','Mail','9833333333',{email:'c@example.test'}),n=mails.length;await ok('a','POST','email',{leadId:id,subject:'Hi',body:'Hello'});assert.deepEqual(mails[n],{from:'crm@example.test',to:'c@example.test',subject:'Hi',text:'Hello'});assert.equal(smtp.requireTLS,true);assert.equal(smtp.auth.pass,'pp');
 await code(500,'b','POST','email',{leadId:id,subject:'Hi',body:'Hello'});
 await db.query('insert into public.sf_preferences(owner_id,email_notifications) values($1,true) on conflict(owner_id) do update set email_notifications=true',[U.b.id]);await ok('a','POST','v3/tasks',{title:'Send quote',assignee_id:U.b.id});
 const cron=await realFetch(base+'/api/cron',{headers:{Authorization:'Bearer cron-test'}});assert.equal((await cron.json()).emails,1);assert.equal(mails.at(-1).to,'b@example.test');await realFetch(base+'/api/cron',{headers:{Authorization:'Bearer cron-test'}});assert.equal(mails.filter(m=>m.to==='b@example.test').length,1,'sent once');
 await ok('admin','POST','assign',{leadId:id,memberId:U.b.id});const note=await ok('b','POST','notes',{leadId:id,body:'Hi @admin'});assert.ok(note.id);
 const r=await ok('admin','GET','v3/report');assert.equal(r.totals.leads,(await ok('admin','POST','v3/query',{entity:'leads',q:{}})).total);await code(400,'a','GET','v3/report?owner='+U.b.id);
 for(const p of ['search?q=paytm','contacts','companies','campaigns','resources','imports','audit'])await ok('admin','GET','v3/'+p);assert.ok(!JSON.stringify(await ok('admin','GET','v3/audit')).includes('SECRET'));
 const x=await ok('admin','POST','v3/campaigns',{name:'Diwali',channel:'meta_ads',cost:'5000'});await ok('admin','PATCH','v3/campaigns/'+x.id,{status:'active'});
});
test('pipeline layouts: private to each person, team default from the admin, replace for everyone',async()=>{
 const boot=async w=>ok(w,'GET','v3/boot'),p=(await boot('admin')).pipelines[0].id,of=async w=>(await boot(w)).layouts[p];
 assert.deepEqual(await of('a'),{team:null,mine:null});
 await Promise.all([1,2,3].map(()=>ok('a','PUT','v3/layout/'+p,{scope:'mine',config:{list:['title','value'],density:'compact'}})));
 assert.equal((await of('a')).mine.density,'compact');assert.equal((await of('b')).mine,null);assert.equal(Number((await db.query("select count(*) n from public.sf_views where name='__mine__'")).rows[0].n),1);
 await code(403,'a','PUT','v3/layout/'+p,{scope:'team',config:{}});await ok('admin','PUT','v3/layout/'+p,{scope:'team',config:{view:'list',labels:{stage:'Status'}}});
 assert.equal((await of('b')).team.labels.stage,'Status');assert.equal((await of('a')).mine.density,'compact','own layout stays');assert.ok(!(await boot('a')).views.some(v=>v.name.startsWith('__')));
 const fake=await ok('a','POST','v3/views',{entity:'deals',pipeline_id:p,name:'__team__',shared:true,config:{view:'chart'}});assert.equal(fake.name,'team__');assert.equal((await of('b')).team.view,'list');
 await ok('admin','PUT','v3/layout/'+p,{scope:'team',replace:true,config:{view:'table'}});assert.deepEqual(await of('a'),{team:{view:'table'},mine:null});
 await ok('b','PUT','v3/layout/'+p,{scope:'mine',config:{view:'board'}});await ok('b','DELETE','v3/layout/'+p);assert.equal((await of('b')).mine,null);
});
test('files on deals follow the deal, disabled people lose access at once, worksheet names can be corrected',async()=>{
 const id=await lead('a','Files','9844444444'),deal=(await ok('a','GET','v3/leads/'+id)).deals[0].id,x=await ok('a','POST','v3/resources/upload',{filename:'q.pdf',size:9});supa.files.set(x.bucket+'/'+x.path,{data:Buffer.from('%PDF-1.7'),type:x.mime});
 const r=await ok('a','POST','v3/resources',{kind:'file',title:'Quote',access:'private',file:{path:x.path,filename:'q.pdf',size:9},link:{entity:'deal',id:deal}});assert.equal((await ok('a','GET','v3/attachments/deal/'+deal))[0].id,r.id);
 await code(404,'b','GET','v3/attachments/deal/'+deal);await code(404,'b','GET',`v3/resources/${r.id}/file`);await ok('a','POST',`v3/leads/${id}/collaborators`,{member_id:U.b.id});assert.ok((await ok('b','GET',`v3/resources/${r.id}/file`)).url);
 await code(404,'a','GET','v3/leads/00000000-0000-4000-8000-000000000000');
 const s=await ok('admin','POST','sources',{label:'Tab',sheetId:'abcdefghijklmnopqrstuv',tab:'Testing'});assert.equal((await ok('admin','PATCH','sources/'+s.id,{tab:'Leads'})).tab,'Leads');await code(400,'admin','PATCH','sources/'+s.id,{tab:''});
 await ok('m','GET','v3/boot');await ok('admin','PATCH','team/'+U.m.id,{role:'member',status:'disabled'});await code(403,'m','GET','v3/boot');
});
