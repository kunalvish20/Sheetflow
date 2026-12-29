// TEST MOCK of Supabase Realtime, for tests and `npm run demo` only. It speaks the real client's protocol over a
// WebSocket and decides who may join or send by running the project's own policies on realtime.messages.
import {WebSocketServer} from 'ws';

export const REALTIME_SQL=`create schema realtime;create table realtime.messages(id uuid primary key default gen_random_uuid(),topic text not null,extension text not null default 'broadcast',event text,payload jsonb,private boolean default true,inserted_at timestamptz not null default now());
alter table realtime.messages enable row level security;grant usage on schema realtime to authenticated,service_role;grant select,insert on realtime.messages to authenticated;
create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic',true),'') $$;grant execute on function realtime.topic() to authenticated;
create function realtime.send(payload jsonb,event text,topic text,private boolean default true) returns void language plpgsql as $$ declare v uuid; begin insert into realtime.messages(payload,event,topic,private) values($1,$2,$3,$4) returning id into v;perform pg_notify('realtime_mock',v::text); end; $$;`;

const quote=v=>"'"+String(v??'').replaceAll("'","''")+"'";
export function startRealtime(db,server,uidOf){
 const wss=new WebSocketServer({noServer:true}),joined=new Set();let offline=false;
 const frame=(ws,...m)=>ws.readyState===1&&ws.send(JSON.stringify(m));
 // Same method as the real service: try a row for this topic as this user, then roll everything back.
 async function allowed(uid,topic,extension,write){
  let ok=false;await db.transaction(async tx=>{
   const as=`select set_config('request.uid',${quote(uid)},true),set_config('realtime.topic',${quote(topic)},true);set local role authenticated;`;
   if(write){await tx.exec(as);try{await tx.exec(`insert into realtime.messages(topic,extension) values(${quote(topic)},${quote(extension)})`);ok=true;}catch{ok=false;}}
   else{const id=(await tx.query('insert into realtime.messages(topic,extension) values($1,$2) returning id',[topic,extension])).rows[0].id;await tx.exec(as);ok=(await tx.query('select 1 from realtime.messages where id=$1',[id])).rows.length===1;}
   await tx.rollback();
  }).catch(e=>{if(!/rolled ?back/i.test(e.message))ok=false;});return ok;
 }
 const peers=topic=>[...joined].filter(c=>c.topic===topic),state=topic=>{const out={};for(const c of peers(topic))if(c.meta)(out[c.key]??={metas:[]}).metas.push(c.meta);return out;};
 const leave=c=>{if(!joined.delete(c)||!c.meta)return;for(const p of peers(c.topic))frame(p.ws,null,null,p.name,'presence_diff',{joins:{},leaves:{[c.key]:{metas:[c.meta]}}});};
 const unpack=b=>{let o=7;const n=[...b.subarray(1,7)],take=k=>b.subarray(o,o+=k).toString();const [join,ref,name,event]=[take(n[0]),take(n[1]),take(n[2]),take(n[3])];take(n[4]);return [join,ref,name,'broadcast',{type:'broadcast',event,payload:JSON.parse(b.subarray(o).toString()||'{}')}];};
 server.on('upgrade',(req,socket,head)=>{if(offline||!req.url.startsWith('/realtime/v1/websocket'))return socket.destroy();wss.handleUpgrade(req,socket,head,ws=>{
  const mine=new Map();ws.on('error',()=>{});ws.on('close',()=>{for(const c of mine.values())leave(c);});
  let chain=Promise.resolve();ws.on('message',(data,binary)=>{chain=chain.then(()=>handle(data,binary)).catch(e=>console.error('Realtime mock:',e.message));});
  async function handle(data,binary){
   const [join,ref,name,event,p]=binary?unpack(data):JSON.parse(data),reply=(status,response={})=>frame(ws,join,ref,name,'phx_reply',{status,response});
   if(event==='heartbeat')return reply('ok');const topic=name.replace(/^realtime:/,'');
   if(event==='phx_join'){
    const c=p.config||{},uid=uidOf(p.access_token||'');let read=true;
    if(c.private){read=!!uid&&await allowed(uid,topic,'broadcast',false);if(!read)return reply('error',{reason:'Unauthorized: You do not have permissions to read from this Channel topic: '+topic});}
    const ch={ws,uid,topic,name,private:!!c.private,key:c.presence?.key||ref,write:!c.private||await allowed(uid,topic,'broadcast',true),track:!c.private||await allowed(uid,topic,'presence',true)};mine.set(name,ch);joined.add(ch);
    reply('ok',{postgres_changes:(c.postgres_changes||[]).map((x,i)=>({id:i+1,...x}))});if(c.presence?.enabled)frame(ws,join,null,name,'presence_state',state(topic));return;
   }
   const c=mine.get(name);if(!c)return;
   if(event==='phx_leave'){leave(c);mine.delete(name);return reply('ok');}
   if(event==='broadcast'){if(c.write)for(const x of peers(topic))if(x!==c)frame(x.ws,null,null,name,'broadcast',p);return;}
   if(event==='presence'&&c.track){if(p.event==='track'){const old=c.meta;c.meta={phx_ref:String(Math.random()),...p.payload};for(const x of peers(topic))frame(x.ws,null,null,name,'presence_diff',{joins:{[c.key]:{metas:[c.meta]}},leaves:old?{[c.key]:{metas:[old]}}:{}});}else if(c.meta){const old=c.meta;c.meta=null;for(const x of peers(topic))frame(x.ws,null,null,name,'presence_diff',{joins:{},leaves:{[c.key]:{metas:[old]}}});}return reply('ok');}
  }
 });});
 const listening=db.listen('realtime_mock',async id=>{const m=(await db.query('select * from realtime.messages where id=$1',[id])).rows[0];if(m)for(const c of peers(m.topic))if(c.private===m.private)frame(c.ws,null,null,c.name,'broadcast',{type:'broadcast',event:m.event,payload:m.payload,meta:{id}});});
 return {ready:listening,offline(on){offline=on;if(on)for(const ws of wss.clients)ws.terminate();},close(){for(const ws of wss.clients)ws.terminate();wss.close();}};
}
