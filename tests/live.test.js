// The browser-side chat store, driven by the real Supabase client and the real API against the local mock.
import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createClient} from '@supabase/supabase-js';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';
const bag=()=>{const m=new Map();return {getItem:k=>m.get(k)??null,setItem:(k,v)=>m.set(k,String(v)),removeItem:k=>m.delete(k)};};
globalThis.localStorage=bag();globalThis.document=Object.assign(new EventTarget(),{visibilityState:'visible'});const events=new EventTarget();globalThis.addEventListener=(...a)=>events.addEventListener(...a);globalThis.removeEventListener=(...a)=>events.removeEventListener(...a);let onLine=true;Object.defineProperty(globalThis,'navigator',{value:{get onLine(){return onLine;}},configurable:true});
const {createLive,mergeMessages,trim,isDnd}=await import('../src/v3/live.js');
const db=await createDatabase(),supa=await startSupabase(db);await supa.realtime.ready;
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_PRIVATE_KEY:'',GOOGLE_CLIENT_ID:'',RESEND_API_KEY:'',SMTP_USER:'',CRON_SECRET:'c'});
const {default:app}=await import('../server/index.js');const web=app.listen(0,'127.0.0.1');await once(web,'listening');const base=`http://127.0.0.1:${web.address().port}/api/`;const stores=[];
after(async()=>{for(const [s,c] of stores){s.stop();c.realtime.disconnect();}web.closeAllConnections();web.close();await supa.close();});
const U={};for(const [k,role] of [['admin','admin'],['ana','sales'],['ben','sales']]){const id=await addUser(db,{email:k+'@example.test',name:k,role});U[k]={id,t:supa.token({id,email:k+'@example.test'})};}
const until=async(f,ms=6000)=>{const end=Date.now()+ms;for(;;){const v=await f();if(v)return v;if(Date.now()>end)throw Error('Timed out waiting for '+f);await new Promise(r=>setTimeout(r,20));}};
const net={down:false,loseReply:false};
const join=async who=>{const supabase=createClient(supa.url,'local-anon',{accessToken:async()=>U[who].t,realtime:{reconnectAfterMs:()=>120}}),notes=[],store=createLive(),calls=[];
 const api=async(path,o={})=>{calls.push((o.method||'GET')+' '+path);if(net.down)throw TypeError('fetch failed');const r=await fetch(base+path,{...o,headers:{'Content-Type':'application/json',Authorization:'Bearer '+U[who].t}}),d=await r.json();if(net.loseReply&&o.method==='POST'&&path.endsWith('/messages')){net.loseReply=false;throw TypeError('reply lost');}if(!r.ok)throw Object.assign(Error(d.error),{status:r.status});return d;};
 stores.push([store,supabase]);await store.start({supabase,api,uid:U[who].id,onNotification:n=>notes.push(n)});await until(()=>store.get().status==='live');return {store,notes,calls,get:()=>store.get(),g:()=>store.get().groups[0]};};
let ana,ben,id;const bodies=x=>x.get().windows[id]?.messages.map(m=>m.body);

test('messages show at once for the sender and arrive live, with unread counts and notifications',async()=>{
 ana=await join('ana');ben=await join('ben');id=ana.g().id;ana.store.open(id);await until(()=>ana.get().windows[id]?.loaded);
 const p=ana.store.send(id,{body:'Hi @ben'});assert.equal(ana.get().pending[id][0].body,'Hi @ben');await p;assert.equal(ana.get().pending[id].length,0);assert.deepEqual(bodies(ana),['Hi @ben']);
 await until(()=>ben.g().unread===1);assert.equal(ben.g().mentions,1);assert.equal(ana.g().unread,0);await until(()=>ben.notes.some(n=>n.kind==='mention'));
 ben.store.open(id);await until(()=>ben.get().windows[id]?.loaded);ben.store.seen(id,1);assert.equal(ben.g().unread,0);await until(()=>ana.get().details[id]?.members.find(m=>m.id===U.ben.id).read===1);await until(()=>ana.get().online.has(U.ben.id));
 await until(()=>{ana.store.typing();return ben.get().typing[id]?.[U.ana.id];});
});
test('a message written offline waits and is sent once, in order, when the connection returns',async()=>{
 net.down=true;onLine=false;supa.realtime.offline(true);await until(()=>ben.get().status==='down');ana.store.send(id,{body:'one'});ana.store.send(id,{body:'two'});await until(()=>ana.get().pending[id].every(p=>p.state==='waiting'));assert.match(localStorage.getItem('sf-chat-queue-'+U.ana.id),/one.*two/);
 net.down=false;onLine=true;supa.realtime.offline(false);events.dispatchEvent(new Event('online'));await until(()=>ana.get().pending[id].length===0);await until(()=>bodies(ben).length===3&&ben.get().status==='live',9000);assert.deepEqual(bodies(ben),['Hi @ben','one','two']);assert.deepEqual(bodies(ana),['Hi @ben','one','two']);
});
test('when the reply is lost after saving, the retry does not post twice',async()=>{
 net.loseReply=true;await ana.store.send(id,{body:'only once'});await until(()=>ana.get().pending[id].length===0);await until(()=>bodies(ben).includes('only once'));assert.equal((await db.query("select count(*)::int n from public.sf_chat_messages where body='only once'")).rows[0].n,1);assert.equal(bodies(ana).filter(b=>b==='only once').length,1);
});
test('edits, reactions and deletions update live; a refused reaction goes back',async()=>{
 const m=ana.get().windows[id].messages.at(-1);await ana.store.edit(m,'changed');await until(()=>bodies(ben).includes('changed'));const b=()=>ben.get().windows[id].messages.at(-1);ben.store.react(b(),'👍',true);assert.equal(b().reactions[0].by[0],U.ben.id);await until(()=>ana.get().windows[id].messages.at(-1).reactions.length===1);
 await assert.rejects(ben.store.react(b(),'not emoji',true));assert.equal(b().reactions.length,1);await ana.store.remove(ana.get().windows[id].messages.at(-1));await until(()=>b().deleted);
});
test('a long history stays small on the page while scrolling both ways',async()=>{
 const {rows:[{n}]}=await db.query('select last_seq::int n from public.sf_chat_groups where id=$1',[id]);await db.query("insert into public.sf_chat_messages(group_id,seq,sender_id,body,client_key,created_at) select $1,s,$2,'h'||s,gen_random_uuid(),now()-interval '1 hour' from generate_series($3::int,$4::int) s",[id,U.admin.id,n+1,n+600]);await db.query('update public.sf_chat_groups set last_seq=$2 where id=$1',[id,n+600]);
 await ben.store.reload(id);const w=()=>ben.get().windows[id],top=n+600;while(w().older)await ben.store.older(id);assert.ok(w().messages.length<=240);assert.equal(w().messages[0].seq,1);assert.ok(w().newer);while(w().newer)await ben.store.newer(id);assert.ok(w().messages.length<=240);assert.equal(w().messages.at(-1).seq,top);
 const s=w().messages.map(m=>m.seq);assert.ok(s.every((x,i)=>!i||x===s[i-1]+1));await ben.store.jump(id,50);assert.ok(w().messages.some(m=>m.seq===50));
});
test('removal from a group clears it from the screen at once',async()=>{
 const g=(await db.query("select public.sf_chat_save_group($1,null,'Side','') id",[U.admin.id])).rows[0].id;await db.query('select public.sf_chat_set_members($1,$2,$3,$4)',[U.admin.id,g,[U.ben.id],[]]);await until(()=>ben.get().groups.some(x=>x.id===g));ben.store.open(g);await until(()=>ben.get().windows[g]?.loaded);
 await db.query('select public.sf_chat_set_members($1,$2,$3,$4)',[U.admin.id,g,[],[U.ben.id]]);await until(()=>!ben.get().groups.some(x=>x.id===g)&&!ben.get().windows[g]);
});
test('an idle chat makes no requests',async()=>{ben.store.open(null);await new Promise(r=>setTimeout(r,1800));ben.calls.length=0;await new Promise(r=>setTimeout(r,2500));assert.deepEqual(ben.calls,[]);});
test('helpers',()=>{
 assert.deepEqual(mergeMessages([{id:1,seq:1},{id:2,seq:2}],[{id:2,seq:2,x:1},{id:3,seq:3}]).map(m=>[m.id,m.x]),[[1,undefined],[2,1],[3,undefined]]);assert.equal(trim({messages:Array.from({length:300},(_,i)=>({seq:i}))},'old').messages[0].seq,60);
 const at=h=>new Date(`2026-01-01T${h}:00+05:30`),q={quiet_from:'22:00:00',quiet_to:'08:00:00',time_zone:'Asia/Kolkata'};assert.deepEqual(['21:59','22:00','07:59','08:00'].map(h=>isDnd(q,at(h))),[false,true,true,false]);assert.equal(isDnd({dnd_until:at('10:00').toISOString()},at('09:00')),true);
});
