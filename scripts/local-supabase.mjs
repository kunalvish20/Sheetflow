// TEST MOCK. An in-memory Postgres (PGlite) with the small part of the Supabase HTTP API that this app uses.
// It runs the real schema, migrations and row-level security, and never contacts a real Supabase project.
import {PGlite} from '@electric-sql/pglite';
import {createServer} from 'node:http';
import {readFileSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
import {startRealtime,REALTIME_SQL} from './local-realtime.mjs';

const root=new URL('../supabase/',import.meta.url);
const sql=name=>readFileSync(new URL(name,root),'utf8');
export const V3='migrations/20261228_v3_platform.sql',CALLS='migrations/20261229_phone_calls.sql',HUB='migrations/20261230_chat_resources_notifications.sql',ACCESS='migrations/20261231_employee_access.sql',FATHOM='migrations/20270101_fathom_meetings.sql';
export async function createDatabase({v3=true,calls=v3,hub=v3,access=hub,fathom=access}={}){
 const db=new PGlite();
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;create schema auth;
 create table auth.users(id uuid primary key default gen_random_uuid(),email text,password text,raw_user_meta_data jsonb default '{}');
 create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.uid',true),'')::uuid $$;
 grant usage on schema auth,public to anon,authenticated,service_role;grant execute on function auth.uid() to anon,authenticated,service_role;${REALTIME_SQL}`);
 await db.exec(sql('schema.sql'));
 await db.exec(sql('migrations/20261201_crm_upgrade.sql'));
 // pg_cron does not exist in PGlite: run only the transactional part of this migration.
 await db.exec(sql('migrations/20261226_bug_fixes.sql').split('-- 4. Check due')[0]);
 if(v3)await db.exec(sql(V3));
 if(calls)await db.exec(sql(CALLS));
 if(hub)await db.exec(sql(HUB));
 if(access)await db.exec(sql(ACCESS));
 if(fathom)await db.exec(sql(FATHOM));
 return db;
}
export async function addUser(db,{email,name,role='sales',status='active',password='local-test-password'}){
 const id=randomUUID();
 await db.query('insert into auth.users(id,email,password,raw_user_meta_data) values($1,$2,$3,$4)',[id,email,password,{name}]);
 await db.query('update public.sf_members set role=$2,status=$3 where id=$1',[id,role,status]);
 return id;
}
const ident=s=>{if(!/^[a-z_][a-z0-9_]*$/.test(s))throw Object.assign(Error('Bad identifier '+s),{code:'PGRST100'});return '"'+s+'"';};
const lit=v=>"'"+String(v).replaceAll("'","''")+"'";
function condition(col,raw){
 let not='';if(raw.startsWith('not.')){not='not ';raw=raw.slice(4);}
 const i=raw.indexOf('.'),op=raw.slice(0,i),v=raw.slice(i+1),c=ident(col);
 const map={eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<=',ilike:'ilike',like:'like'};
 if(op==='is')return `${not}(${c} is ${v==='null'?'null':v==='true'?'true':'false'})`;
 if(op==='in'){const items=[...v.slice(1,-1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(m=>lit(m[1]??m[2]));return `${not}(${items.length?`${c} in (${items})`:'false'})`;}
 if(op==='ov')return `${not}(${c} && ${lit(v)})`;
 if(op==='cs')return `${not}(${c} @> ${lit(v)})`;
 if(!map[op])throw Error('Unsupported operator '+op);
 return `${not}(${c} ${map[op]} ${lit(op.includes('like')?v.replaceAll('*','%'):v)})`;
}
const splitTop=s=>{const out=[];let depth=0,cur='';for(const c of s){if(c==='(')depth++;if(c===')')depth--;if(c===','&&!depth){out.push(cur);cur='';}else cur+=c;}return [...out,cur];};
export function startSupabase(db,port=0,{serviceKey='local-service-key'}={}){
 const files=new Map(),links=new Map(),b64=o=>Buffer.from(JSON.stringify(o)).toString('base64url');
 const token=u=>`${b64({alg:'none',typ:'JWT'})}.${b64({sub:u.id,email:u.email,role:'authenticated',exp:Math.floor(Date.now()/1000)+86400})}.local`;
 const uidOf=t=>{try{return JSON.parse(Buffer.from(t.split('.')[1],'base64url')).sub;}catch{return null;}};
 const session=u=>({access_token:token(u),refresh_token:'local-'+u.id,token_type:'bearer',expires_in:86400,expires_at:Math.floor(Date.now()/1000)+86400,user:{id:u.id,email:u.email,aud:'authenticated',app_metadata:{},user_metadata:{},created_at:new Date().toISOString()}});
 const server=createServer(async(req,res)=>{
  const send=(code,body,headers={})=>{res.writeHead(code,{'Content-Type':'application/json','Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'*','Access-Control-Expose-Headers':'*',...headers});res.end(req.method==='HEAD'||body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body));};
  if(req.method==='OPTIONS')return send(200,{});
  if(process.env.MOCK_DELAY)await new Promise(r=>setTimeout(r,Number(process.env.MOCK_DELAY)));
  try{
   const url=new URL(req.url,'http://x'),chunks=[];for await(const c of req)chunks.push(c);const buffer=Buffer.concat(chunks);
   const json=()=>buffer.length?JSON.parse(buffer):{};
   const bearer=(req.headers.authorization||'').replace(/^Bearer /,'');const isService=bearer===serviceKey,uid=isService?null:uidOf(bearer);
   const path=url.pathname;
   if(path==='/auth/v1/token'){const b=json();const u=(await db.query(b.refresh_token?'select * from auth.users where id::text=$1':'select * from auth.users where email=$1 and password=$2',b.refresh_token?[b.refresh_token.slice(6)]:[b.email,b.password])).rows[0];return u?send(200,session(u)):send(400,{error:'invalid_grant',error_description:'Invalid login credentials',msg:'Invalid login credentials'});}
   if(path==='/auth/v1/admin/generate_link'&&isService){
    const b=json(),old=(await db.query('select * from auth.users where email=$1',[b.email])).rows[0];if(b.type==='invite'&&old)return send(422,{code:422,error_code:'email_exists',msg:'A user with this email address has already been registered'});if(b.type!=='invite'&&!old)return send(404,{code:404,error_code:'user_not_found',msg:'User not found'});
    const u=old||(await db.query('insert into auth.users(email,raw_user_meta_data) values($1,$2) returning *',[b.email,b.data||{}])).rows[0],code=randomUUID().replaceAll('-','');links.set(code,{id:u.id,type:b.type});return send(200,{...session(u).user,action_link:'http://x/verify',email_otp:'000000',hashed_token:code,redirect_to:'',verification_type:b.type});
   }
   if(path==='/auth/v1/verify'){const b=json(),l=links.get(b.token_hash);links.delete(b.token_hash);if(!l||l.type!==b.type)return send(403,{code:403,error_code:'otp_expired',msg:'Email link is invalid or has expired'});return send(200,session((await db.query('select * from auth.users where id=$1',[l.id])).rows[0]));}
   if(path==='/auth/v1/user'&&req.method==='PUT'&&uid){const b=json();if(b.password)await db.query('update auth.users set password=$2 where id=$1',[uid,b.password]);return send(200,session((await db.query('select * from auth.users where id=$1',[uid])).rows[0]).user);}
   if(path==='/auth/v1/user'){const u=uid&&(await db.query('select * from auth.users where id=$1',[uid])).rows[0];return u?send(200,session(u).user):send(401,{msg:'invalid token'});}
   if(path==='/auth/v1/logout')return send(204);
   if(path.startsWith('/storage/v1/')){
    const p=decodeURIComponent(path.slice(12));
    if(p.startsWith('object/upload/sign/')){const key=p.slice(19);if(req.method==='POST')return send(200,{url:`/object/upload/sign/${key}?token=local`});// Browsers send a form with the file inside; the real service keeps only the file.
     let data=buffer,type=req.headers['content-type'];if(type?.startsWith('multipart/')){const part=[...(await new Response(buffer,{headers:{'Content-Type':type}}).formData()).values()].find(v=>typeof v!=='string');data=Buffer.from(await part.arrayBuffer());type=part.type;}files.set(key,{data,type});return send(200,{Key:key});}
    if(p.startsWith('object/sign/')){const key=p.slice(12);if(req.method==='POST')return files.has(key)?send(200,{signedURL:`/object/sign/${key}?token=local`}):send(400,{message:'Object not found',error:'not_found'});const f=files.get(key);return f?send(200,f.data,{'Content-Type':f.type?.startsWith('multipart')?'application/octet-stream':f.type||'application/octet-stream'}):send(404,{});}
    if(p.startsWith('object/')&&req.method==='DELETE'){for(const k of json().prefixes||[])files.delete(p.slice(7)+'/'+k);return send(200,[]);}
    if(p.startsWith('object/')&&req.method==='GET'){const f=files.get(p.replace(/^object\/(authenticated\/)?/,''));return f?send(200,f.data,{'Content-Type':f.type||'application/octet-stream'}):send(400,{message:'not found'});}
    return send(404,{message:'unsupported storage call'});
   }
   if(!path.startsWith('/rest/v1/'))return send(404,{message:'not found'});
   const role=isService?'service_role':uid?'authenticated':'anon',prefer=req.headers.prefer||'',single=(req.headers.accept||'').includes('vnd.pgrst.object');
   const result=await db.transaction(async tx=>{
    await tx.exec(`select set_config('request.uid',${lit(uid||'')},true);set local role ${role};`);
    if(path.startsWith('/rest/v1/rpc/')){
     const name=path.slice(13),args=json();
     const f=(await tx.query(`select proargnames n,array(select format_type(t,null) from unnest(proargtypes) with ordinality x(t,o) order by o) t,proretset,format_type(prorettype,null) ret from pg_proc where proname=$1 and pronamespace='public'::regnamespace`,[name])).rows[0];
     if(!f)throw Object.assign(Error('Could not find the function '+name),{code:'PGRST202'});
     const parts=Object.entries(args).map(([k,v])=>{const t=f.t[f.n.indexOf(k)];if(!t)throw Object.assign(Error('Unknown argument '+k),{code:'PGRST202'});return `${ident(k)}=>${v===null?'null':t==='jsonb'?lit(JSON.stringify(v)):Array.isArray(v)?`array[${v.map(lit)}]`:lit(v)}::${t}`;});
     const rows=(await tx.query(`select public.${ident(name)}(${parts}) v`)).rows;return {body:f.ret==='void'?null:rows[0]?.v??null};
    }
    const table='public.'+ident(path.slice(9)),where=[],q=url.searchParams;
    for(const [k,v] of q){if(['select','order','limit','offset','on_conflict','columns'].includes(k))continue;where.push(k==='or'?'('+splitTop(v.slice(1,-1)).map(x=>{const i=x.indexOf('.');return condition(x.slice(0,i),x.slice(i+1));}).join(' or ')+')':condition(k,v));}
    const w=where.length?' where '+where.join(' and '):'';
    const cols=(q.get('select')||'*').split(',').map(c=>c==='*'?'*':ident(c.trim())).join(',');
    if(req.method==='GET'||req.method==='HEAD'){
     const order=q.get('order')?' order by '+q.get('order').split(',').map(o=>{const [c,...m]=o.split('.');return ident(c)+(m.includes('desc')?' desc':' asc')+(m.includes('nullslast')?' nulls last':m.includes('nullsfirst')?' nulls first':'');}).join(','):'';
     const rows=req.method==='HEAD'?[]:(await tx.query(`select to_jsonb(z) r from (select ${cols} from ${table}${w}${order} limit ${Math.min(+(q.get('limit')||1000),1000)} offset ${+(q.get('offset')||0)}) z`)).rows.map(x=>x.r);
     const n=prefer.includes('count=')?+(await tx.query(`select count(*) n from ${table}${w}`)).rows[0].n:null;
     return {body:rows,headers:{'Content-Range':`0-${Math.max(rows.length-1,0)}/${n??'*'}`}};
    }
    const back=prefer.includes('return=representation'),ret=back?` returning ${cols}`:'';let text;
    if(req.method==='DELETE')text=`delete from ${table}${w}${ret}`;
    else{
     const body=json(),list=Array.isArray(body)?body:[body];if(!list.length)return {body:[]};const keys=[...new Set(list.flatMap(Object.keys))],names=keys.map(ident);
     if(req.method==='PATCH')text=`update ${table} set ${names.map(n=>`${n}=(select ${n} from jsonb_populate_record(null::${table},${lit(JSON.stringify(body))}::jsonb))`).join(',')}${w}${ret}`;
     else{const conflict=prefer.includes('merge-duplicates')?` on conflict(${(q.get('on_conflict')||(await tx.query(`select string_agg(a.attname,',') k from pg_index i join pg_attribute a on a.attrelid=i.indrelid and a.attnum=any(i.indkey) where i.indrelid=${lit(table)}::regclass and i.indisprimary`)).rows[0].k).split(',').map(ident)}) do update set ${names.map(n=>`${n}=excluded.${n}`)}`:prefer.includes('ignore-duplicates')?' on conflict do nothing':'';
      text=`insert into ${table}(${names}) select ${names} from jsonb_populate_recordset(null::${table},${lit(JSON.stringify(list))}::jsonb)${conflict}${ret}`;}
    }
    const rows=(await tx.query(back?`with z as (${text}) select to_jsonb(z) r from z`:text)).rows;return {body:back?rows.map(x=>x.r):undefined,status:req.method==='POST'?201:back?200:204};
   });
   if(single&&Array.isArray(result.body)){if(result.body.length!==1)return send(406,{code:'PGRST116',message:'JSON object requested, multiple (or no) rows returned',details:`The result contains ${result.body.length} rows`});result.body=result.body[0];}
   send(result.status||200,result.body,result.headers);
  }catch(e){send(e.code==='42501'?403:400,{code:e.code||'XX000',message:e.message,details:null,hint:null});}
 });
 const realtime=startRealtime(db,server,uidOf);
 return new Promise(resolve=>server.listen(port,'127.0.0.1',()=>resolve({server,files,realtime,url:`http://127.0.0.1:${server.address().port}`,serviceKey,token,close:()=>new Promise(r=>{realtime.close();server.closeAllConnections();server.close(r);})})));
}
