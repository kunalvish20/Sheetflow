// Runs the real API, the real migrations and the real Supabase client against the local mock. No outside service is contacted.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {randomUUID,createECDH,randomBytes} from 'node:crypto';
import {createClient} from '@supabase/supabase-js';
import {generateVAPIDKeys} from 'web-push';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';
import {isPushEndpoint,pushText} from '../server/push.js';

const db=await createDatabase(),supa=await startSupabase(db),vapid=generateVAPIDKeys();await supa.realtime.ready;
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_SERVICE_ACCOUNT_EMAIL:'',GOOGLE_PRIVATE_KEY:'',GOOGLE_CLIENT_ID:'',RESEND_API_KEY:'',SMTP_HOST:'',SMTP_USER:'',CRON_SECRET:'c',VAPID_PUBLIC_KEY:vapid.publicKey,VAPID_PRIVATE_KEY:vapid.privateKey,VAPID_SUBJECT:'mailto:admin@example.test'});
const pushed=[],mock={status:201},realFetch=globalThis.fetch;
globalThis.fetch=async(url,o={})=>{const u=new URL(String(url.url||url));if(u.hostname==='127.0.0.1')return realFetch(url,o);if(u.hostname==='fcm.googleapis.com'){pushed.push({path:u.pathname,headers:o.headers,size:o.body.length});return new Response(null,{status:mock.status});}throw Error('Unexpected outside request: '+u.hostname);};
const {default:app}=await import('../server/index.js');const web=app.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}/api/v3/`;
const clients=[];after(async()=>{for(const c of clients)c.realtime.disconnect();web.closeAllConnections();web.close();await supa.close();});
await db.query('update public.sf_workspace set seat_limit=50');
const U={};for(const [k,role] of [['admin','admin'],['boss2','admin'],['mia','manager'],['ana','sales'],['ben','sales'],['cyn','member']]){const id=await addUser(db,{email:k+'@example.test',name:k[0].toUpperCase()+k.slice(1),role});U[k]={id,t:supa.token({id,email:k+'@example.test'})};}
const send=async(who,method,path,body)=>{const r=await realFetch(base+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+U[who].t},body:body?JSON.stringify(body):undefined});return {status:r.status,body:await r.json()};};
const want=async(status,...a)=>{const r=await send(...a);assert.equal(r.status,status,a.slice(0,3).join(' ')+' → '+r.status+' '+JSON.stringify(r.body));return r.body;},ok=(...a)=>want(200,...a);
const say=(who,group,body,more={})=>ok(who,'POST',`chat/groups/${group}/messages`,{key:randomUUID(),body,...more}),notes=async who=>(await db.query('select kind,detail,count,read_at,link,message_id,group_id,resource_id from public.sf_notifications where recipient_id=$1 order by created_at',[U[who].id])).rows;
const until=async(f,ms=4000)=>{const end=Date.now()+ms;for(;;){const v=await f();if(v)return v;if(Date.now()>end)throw Error('Timed out waiting for '+f);await new Promise(r=>setTimeout(r,25));}};
const calm=()=>db.query("update public.sf_chat_messages set created_at=created_at-interval '5 minutes'");
const listen=async(who,topic='user:'+U[who].id,extra={})=>{const c=createClient(supa.url,'local-anon',{accessToken:async()=>U[who].t,realtime:{reconnectAfterMs:()=>100}}),got=[],states=[];clients.push(c);await c.realtime.setAuth();const ch=c.channel(topic,{config:{private:true,...extra}});for(const e of ['message','message_update','read','groups','notification','typing'])ch.on('broadcast',{event:e},x=>got.push({event:e,...x.payload}));ch.subscribe(s=>states.push(s));await until(()=>states.length);return {c,ch,got,states};};
let general,sales,file;
const PNG=Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),Buffer.alloc(200,1)]);
const upload=async(who,group,name='plan.png',data=PNG)=>{const x=await ok(who,'POST',`chat/groups/${group}/upload`,{filename:name,size:data.length});supa.files.set(x.bucket+'/'+x.path,{data,type:x.mime});return {path:x.path,filename:name};};

test('General holds everyone active, and new or approved people join it by themselves',async()=>{
 const home=await ok('ana','GET','chat');assert.equal(home.groups.length,1);general=home.groups[0].id;assert.equal(home.groups[0].name,'General');assert.equal(home.groups[0].members,6);
 const id=await addUser(db,{email:'new@example.test',name:'New',status:'pending'});assert.equal((await ok('ana','GET','chat')).groups[0].members,6);
 await db.query("update public.sf_members set status='active' where id=$1",[id]);assert.equal((await ok('ana','GET','chat')).groups[0].members,7);
 await db.query("update public.sf_members set status='disabled' where id=$1",[id]);assert.equal((await ok('ana','GET','chat')).groups[0].members,6);
 await want(409,'admin','PATCH','chat/groups/'+general,{archived:true});await want(409,'admin','PUT',`chat/groups/${general}/members`,{remove:[U.ana.id]});
});
test('messages reach other people live, once, and only through their own private channel',async()=>{
 const ana=await listen('ana'),ben=await listen('ben');assert.deepEqual([ana.states[0],ben.states[0]],['SUBSCRIBED','SUBSCRIBED']);
 const spy=await listen('ben','user:'+U.ana.id);assert.notEqual(spy.states[0],'SUBSCRIBED');
 const key=randomUUID(),a=await ok('ana','POST',`chat/groups/${general}/messages`,{key,body:'Hello <img src=x onerror=alert(1)>'}),again=await ok('ana','POST',`chat/groups/${general}/messages`,{key,body:'Hello again'});assert.equal(a.id,again.id);
 const m=(await until(()=>ben.got.find(x=>x.event==='message'))).m;assert.equal(m.body,'Hello <img src=x onerror=alert(1)>');assert.equal(ben.got.filter(x=>x.event==='message').length,1);assert.ok(ana.got.some(x=>x.event==='message'));
 // The browser cannot write into someone's private feed.
 const fake=await listen('ana');await fake.ch.send({type:'broadcast',event:'message',payload:{m:{body:'forged'}}});await new Promise(r=>setTimeout(r,150));assert.ok(!ana.got.some(x=>x.m?.body==='forged'));
});
test('a dropped connection reconnects, and nothing sent meanwhile is lost',async()=>{
 const ben=await listen('ben'),before=(await ok('ben','GET',`chat/groups/${general}/messages`)).messages.at(-1).seq;supa.realtime.offline(true);await until(()=>ben.states.some(s=>s!=='SUBSCRIBED'));
 await say('ana',general,'Sent while Ben was offline');supa.realtime.offline(false);await until(()=>ben.states.at(-1)==='SUBSCRIBED',8000);
 const missed=await ok('ben','GET',`chat/groups/${general}/messages?after=${before}`);assert.deepEqual(missed.messages.map(m=>m.body),['Sent while Ben was offline']);
 await say('ana',general,'Back online');await until(()=>ben.got.some(x=>x.m?.body==='Back online'));
});
test('typing and online status are private to the people allowed to see them',async()=>{
 const g=(await ok('admin','POST','chat/groups',{name:'Typing test',members:[U.ana.id]})).id,a=await listen('ana','typing:'+g),b=await listen('admin','typing:'+g),out=await listen('ben','typing:'+g);assert.notEqual(out.states[0],'SUBSCRIBED');
 await a.ch.send({type:'broadcast',event:'typing',payload:{id:U.ana.id}});await until(()=>b.got.some(x=>x.event==='typing'&&x.id===U.ana.id));
 const room=async who=>{const c=createClient(supa.url,'local-anon',{accessToken:async()=>U[who].t});clients.push(c);await c.realtime.setAuth();const ch=c.channel('team',{config:{private:true,presence:{key:U[who].id}}});ch.on('presence',{event:'sync'},()=>{});let s;ch.subscribe(x=>s=x);await until(()=>s);await ch.track({on:1});return {c,ch};};
 const x=await room('ana'),y=await room('ben');await until(()=>Object.keys(x.ch.presenceState()).includes(U.ben.id));await y.c.removeChannel(y.ch);await until(()=>!Object.keys(x.ch.presenceState()).includes(U.ben.id));
});
test('people outside a group cannot read, search, send, open files or see that it exists',async()=>{
 sales=(await ok('admin','POST','chat/groups',{name:'Sales',description:'Deals',members:[U.ana.id]})).id;const m=await say('ana',sales,'Secret price is 500');
 assert.ok(!(await ok('ben','GET','chat')).groups.some(g=>g.id===sales));
 for(const a of [['GET',`chat/groups/${sales}`],['GET',`chat/groups/${sales}/messages`],['POST',`chat/groups/${sales}/messages`,{key:randomUUID(),body:'x'}],['POST',`chat/groups/${sales}/read`,{read:1}],['PUT',`chat/groups/${sales}/notify`,{mode:'all'}],['PATCH',`chat/messages/${m.id}`,{body:'x'}],['DELETE',`chat/messages/${m.id}`],['POST',`chat/messages/${m.id}/react`,{emoji:'👍'}],['GET',`chat/messages/${m.id}`]])await want(404,'ben',...a);
 assert.equal((await ok('ben','GET','chat/search?q=Secret')).length,0);assert.equal((await ok('ben','GET',`chat/search?q=Secret&group=${sales}`)).length,0);assert.equal((await ok('ana','GET','chat/search?q=secret')).length,1);
 await want(400,'ben','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'reply',reply_to:m.id});assert.ok(!(await notes('ben')).some(n=>n.detail.includes('Secret')));
 await want(409,'admin','POST','chat/groups',{name:' sales '});for(const a of [['POST','chat/groups',{name:'Mine'}],['PATCH','chat/groups/'+sales,{name:'x'}],['PUT',`chat/groups/${sales}/members`,{add:[U.ben.id]}]])await want(403,'mia',...a);
});
test('removing someone stops live messages at once and withdraws their notifications',async()=>{
 await ok('admin','PUT',`chat/groups/${sales}/members`,{add:[U.ben.id]});const ben=await listen('ben');await say('ana',sales,'Ben can read this');await until(()=>ben.got.some(x=>x.m?.body==='Ben can read this'));assert.ok((await notes('ben')).some(n=>n.group_id===sales));
 await ok('admin','PUT',`chat/groups/${sales}/members`,{remove:[U.ben.id]});await until(()=>ben.got.some(x=>x.event==='groups'&&x.removed===sales));await say('ana',sales,'Ben must not read this');await say('ana',general,'marker');await until(()=>ben.got.some(x=>x.m?.body==='marker'));
 assert.ok(!ben.got.some(x=>x.m?.body==='Ben must not read this'));assert.ok(!(await notes('ben')).some(n=>n.group_id===sales));await want(409,'admin','PUT',`chat/groups/${sales}/members`,{remove:[U.boss2.id]});
});
test('only administrators can send media, whichever way someone tries',async()=>{
 for(const who of ['mia','ana','cyn']){await want(403,who,'POST',`chat/groups/${general}/upload`,{filename:'a.png',size:10});await want(403,who,'POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'x',files:[{path:`${general}/${randomUUID()}.png`,filename:'a.png'}]});await want(403,who,'POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'x',kind:'announcement'});}
 for(const extra of [{image:'data:image/png;base64,AAAA'},{html:'<img>'},{attachments:[]},{mime:'image/png'}])await want(400,'ana','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'x',...extra});await want(400,'ana','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:{image:1}});
 // The database refuses too, even for the server's own key.
 await calm();const m=await say('ana',general,'plain'),row=[m.id,general,U.ana.id];await assert.rejects(db.query("insert into public.sf_chat_files(message_id,group_id,uploader_id,path,filename,mime,size) values($1,$2,$3,'x','x.png','image/png',5)",row),/Only administrators/);
 await assert.rejects(db.query("insert into public.sf_chat_messages(group_id,seq,sender_id,kind,body,client_key) values($1,9999,$2,'announcement','x',gen_random_uuid())",[general,U.ana.id]),/Only administrators/);
 await assert.rejects(db.query("select public.sf_chat_send($1,$2,gen_random_uuid(),'x',null,null,'text','[{\"path\":\"p\",\"filename\":\"a.png\",\"mime\":\"image/png\",\"size\":5}]')",[U.ana.id,general]),/Only administrators/);
 // Direct database and storage access from a browser session.
 const browser=createClient(supa.url,'local-anon',{accessToken:async()=>U.ana.t});clients.push(browser);for(const t of ['sf_chat_messages','sf_chat_files','sf_chat_members','sf_chat_groups','sf_resource_access','sf_push_subscriptions'])assert.ok((await browser.from(t).select('*')).error,t);
 assert.ok((await browser.from('sf_chat_messages').insert({group_id:general,seq:1e6,sender_id:U.ana.id,client_key:randomUUID(),body:'x'})).error);assert.ok((await browser.rpc('sf_chat_send',{p_uid:U.admin.id,p_group:general,p_key:randomUUID(),p_body:'x'})).error);
});
test('administrators can share real files, and links to them are checked and private',async()=>{
 const f=await upload('admin',general),m=await say('admin',general,'',{files:[f]});file=m.files[0];assert.equal(file.mime,'image/png');assert.equal((await ok('ana','GET','chat/files/'+file.id)).filename,'plan.png');
 await want(400,'admin','POST',`chat/groups/${general}/upload`,{filename:'x.exe',size:5});await want(400,'admin','POST',`chat/groups/${general}/upload`,{filename:'x.svg',size:5});await want(400,'admin','POST',`chat/groups/${general}/upload`,{filename:'big.png',size:26*1048576});
 const fake=await upload('admin',general,'fake.pdf',Buffer.from('<script>alert(1)</script>'));await want(400,'admin','POST',`chat/groups/${general}/messages`,{key:randomUUID(),files:[fake]});assert.ok(!supa.files.has('sheetflow-chat/'+fake.path));
 await want(400,'admin','POST',`chat/groups/${general}/messages`,{key:randomUUID(),files:[{path:`${sales}/${randomUUID()}.png`,filename:'a.png'}]});
 const p=await upload('admin',sales),s=await say('admin',sales,'Price sheet',{files:[p]});await want(404,'ben','GET','chat/files/'+s.files[0].id);
 await want(403,'ana','GET','chat/admin/files');assert.equal((await ok('admin','GET','chat/admin/files')).total,2);await want(403,'ana','DELETE','chat/files/'+file.id);await ok('admin','DELETE','chat/files/'+file.id);await want(404,'ana','GET','chat/files/'+file.id);assert.ok(!supa.files.has('sheetflow-chat/'+f.path));
 assert.equal((await ok('ana','GET',`chat/groups/${general}/messages`)).messages.find(x=>x.id===m.id).deleted,true);
});
test('mentions, replies and @everyone notify the right people, once each',async()=>{
 await calm();await db.query('delete from public.sf_notifications');const first=await say('ben',general,'Who has the deck?');
 await say('ana',general,'@ben. here you go, not mail@cyn',{reply_to:first.id});let n=await notes('ben');assert.deepEqual(n.map(x=>x.kind),['mention']);assert.match(n[0].detail,/Ana mentioned you in General: @ben\. here/);assert.deepEqual((await notes('cyn')).map(x=>[x.kind,x.count]),[['chat_message',2]]);
 await say('ana',general,'Also this',{reply_to:first.id});assert.deepEqual((await notes('ben')).map(x=>x.kind),['mention','chat_reply']);
 await want(403,'ana','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'@everyone lunch'});await say('mia',general,'@everyone standup now');assert.equal((await notes('cyn')).filter(x=>x.kind==='everyone').length,1);
 await want(403,'mia','PATCH','chat/settings',{everyone_roles:['sales']});await ok('admin','PATCH','chat/settings',{everyone_roles:['admin','sales']});await want(403,'mia','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'hey @EVERYONE'});await say('ana',general,'@everyone ok');await ok('admin','PATCH','chat/settings',{everyone_roles:['admin','manager']});
});
test('notification choices are respected and stored for people who are away',async()=>{
 await calm();await db.query('delete from public.sf_notifications');await ok('ben','PUT',`chat/groups/${general}/notify`,{mode:'mentions'});await ok('cyn','PUT',`chat/groups/${general}/notify`,{mode:'none'});
 await say('ana',general,'normal');await say('ana',general,'@ben @cyn hello');assert.deepEqual((await notes('ben')).map(x=>x.kind),['mention']);assert.equal((await notes('cyn')).length,0);assert.ok((await ok('cyn','GET','chat')).groups[0].unread>=2);
 await ok('ben','PUT',`chat/groups/${general}/notify`,{mode:'all'});await ok('cyn','PUT',`chat/groups/${general}/notify`,{mode:'all'});await db.query('insert into public.sf_preferences(owner_id,mentions_only) values($1,true)',[U.ben.id]);await say('ana',general,'normal again');assert.equal((await notes('ben')).length,1);await db.query('update public.sf_preferences set mentions_only=false');
 await say('admin',general,'Office closed Friday',{kind:'announcement'});assert.equal((await notes('ben')).at(-1).kind,'announcement');
});
test('unread counters, read receipts and delivery ticks',async()=>{
 await calm();const ana=await listen('ana'),top=(await say('ana',general,'Seen?')).seq,g=async who=>(await ok(who,'GET','chat')).groups.find(x=>x.id===general);assert.ok((await g('ben')).unread>0);assert.equal((await g('ana')).unread,0);
 await ok('ben','POST',`chat/groups/${general}/read`,{read:0,delivered:top});assert.ok((await g('ben')).unread>0);await until(()=>ana.got.some(x=>x.event==='read'&&x.member_id===U.ben.id&&x.delivered===top));
 await ok('ben','POST',`chat/groups/${general}/read`,{read:top+500,delivered:0});assert.equal((await g('ben')).unread,0);await until(()=>ana.got.some(x=>x.event==='read'&&x.read===top));assert.ok((await notes('ben')).filter(n=>n.group_id===general).every(n=>n.read_at));
 await ok('ben','POST',`chat/groups/${general}/read`,{read:1});assert.equal((await ok('ana','GET','chat/groups/'+general)).members.find(m=>m.id===U.ben.id).read,top);
});
test('edit, delete, react and pin follow the rules',async()=>{
 await calm();const m=await say('ana',general,'Frist draft');await want(403,'ben','PATCH','chat/messages/'+m.id,{body:'hacked'});await want(403,'admin','PATCH','chat/messages/'+m.id,{body:'hacked'});await want(403,'ben','DELETE','chat/messages/'+m.id);await want(403,'mia','DELETE','chat/messages/'+m.id);
 const e=await ok('ana','PATCH','chat/messages/'+m.id,{body:'First draft @ben'});assert.ok(e.edited_at);assert.equal((await notes('ben')).at(-1).kind,'mention');await want(400,'ana','PATCH','chat/messages/'+m.id,{body:'x',resource_id:randomUUID()});
 await ok('ben','POST',`chat/messages/${m.id}/react`,{emoji:'👍🏽'});await ok('ben','POST',`chat/messages/${m.id}/react`,{emoji:'👍🏽'});let x=await ok('ana','POST',`chat/messages/${m.id}/react`,{emoji:'👍🏽'});assert.equal(x.reactions[0].by.length,2);x=await ok('ana','POST',`chat/messages/${m.id}/react`,{emoji:'👍🏽',on:false});assert.equal(x.reactions[0].by.length,1);await want(400,'ana','POST',`chat/messages/${m.id}/react`,{emoji:'<b>'});
 await want(403,'ana','POST',`chat/messages/${m.id}/pin`,{});await ok('admin','POST',`chat/messages/${m.id}/pin`,{});assert.equal((await ok('ben','GET','chat/groups/'+general)).pins[0].id,m.id);assert.ok((await notes('ana')).some(n=>n.kind==='pin'));
 const d=await ok('boss2','DELETE','chat/messages/'+m.id);assert.deepEqual([d.deleted,d.body,d.pinned_at],[true,'',null]);assert.ok(!(await notes('ben')).some(n=>n.message_id===m.id));await want(409,'ana','PATCH','chat/messages/'+m.id,{body:'back'});
 assert.ok((await ok('admin','GET','audit?entity=chat')).rows.some(r=>/Deleted a message by Ana in General/.test(r.summary)));
});
test('older messages load page by page without gaps or repeats, and jump to one in the middle',async()=>{
 const g=(await ok('admin','POST','chat/groups',{name:'History',members:[U.ana.id]})).id;await db.query("insert into public.sf_chat_messages(group_id,seq,sender_id,body,client_key,created_at) select $1,n,$2,'m'||n,gen_random_uuid(),now()-interval '1 day'+n*interval '1 second' from generate_series(1,250) n",[g,U.admin.id]);await db.query('update public.sf_chat_groups set last_seq=250 where id=$1',[g]);
 const seen=[];let before='';for(let i=0;i<10;i++){const p=await ok('ana','GET',`chat/groups/${g}/messages?limit=60&before=${before}`);seen.unshift(...p.messages.map(m=>m.seq));before=p.messages[0].seq;if(!p.older)break;}assert.deepEqual(seen,Array.from({length:250},(_,i)=>i+1));
 const mid=await ok('ana','GET',`chat/groups/${g}/messages?around=100&limit=20`);assert.ok(mid.messages.some(m=>m.seq===100)&&mid.older&&mid.newer);assert.equal((await ok('ana','GET','chat')).groups.find(x=>x.id===g).unread,100);
 const some=await ok('ana','GET',`chat/search?q=m2&group=${g}&member=${U.admin.id}`);assert.equal(some.length,30);const next=await ok('ana','GET',`chat/search?q=m2&group=${g}&before=${encodeURIComponent(some.at(-1).created_at)}`);assert.ok(next.length&&!next.some(m=>some.some(s=>s.id===m.id)));assert.equal((await ok('ana','GET',`chat/search?q=%25&group=${g}`)).length,0);
 await ok('admin','PATCH','chat/groups/'+g,{archived:true});await want(409,'ana','POST',`chat/groups/${g}/messages`,{key:randomUUID(),body:'x'});assert.equal((await ok('ana','GET',`chat/groups/${g}/messages`)).messages.length,40);
});
test('sending too fast is stopped; parallel sends keep their order numbers',async()=>{
 await calm();const all=await Promise.all(Array.from({length:14},(_,i)=>send('cyn','POST',`chat/groups/${general}/messages`,{key:randomUUID(),body:'spam '+i})));assert.equal(all.filter(x=>x.status===200).length,12);assert.equal(all.filter(x=>x.status===429).length,2);assert.equal(new Set(all.filter(x=>x.status===200).map(x=>x.body.seq)).size,12);
});
test('push notifications go only to real push services, respect Do Not Disturb and drop dead devices',async()=>{
 assert.ok(isPushEndpoint('https://fcm.googleapis.com/fcm/send/x'));for(const bad of ['http://fcm.googleapis.com/x','https://evil.test/x','https://fcm.googleapis.com.evil.test/x','https://169.254.169.254/x'])assert.ok(!isPushEndpoint(bad));
 const e=createECDH('prime256v1');e.generateKeys();const sub={endpoint:'https://fcm.googleapis.com/fcm/send/ben-1',keys:{p256dh:e.getPublicKey('base64url'),auth:randomBytes(16).toString('base64url')},device:'Chrome'};
 await want(400,'ben','PUT','chat/push',{...sub,endpoint:'https://evil.test/x'});await ok('ben','PUT','chat/push',sub);await calm();await say('ana',general,'@ben push me');await until(()=>pushed.length===1);assert.match(pushed[0].headers.Authorization,/^vapid t=/);assert.equal(pushed[0].headers['Content-Encoding'],'aes128gcm');await until(async()=>!(await db.query('select 1 from public.sf_push_queue')).rows.length);
 await db.query("update public.sf_preferences set dnd_until=now()+interval '1 hour' where owner_id=$1",[U.ben.id]);await say('ana',general,'@ben quiet');await new Promise(r=>setTimeout(r,200));assert.equal(pushed.length,1);assert.match((await notes('ben')).at(-1).detail,/quiet/);
 await db.query("update public.sf_preferences set dnd_until=null,quiet_from=((now() at time zone 'Asia/Kolkata')::time-interval '1 hour')::time,quiet_to=((now() at time zone 'Asia/Kolkata')::time+interval '1 hour')::time where owner_id=$1",[U.ben.id]);assert.equal((await ok('ben','GET','chat')).dnd,true);await db.query('update public.sf_preferences set quiet_from=null,quiet_to=null');
 mock.status=410;await say('ana',general,'@ben gone');await until(async()=>!(await db.query('select 1 from public.sf_push_subscriptions')).rows.length);
 assert.deepEqual(pushText({id:'1',kind:'chat_message',group_id:'g',detail:'Ana in General: hi: there',count:3,link:'#/chat'}),{title:'Ana in General',body:'(3 new) hi: there',tag:'chat-g',url:'/#/chat',silent:true});
});
