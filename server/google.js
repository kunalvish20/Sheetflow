import {createCipheriv,createDecipheriv,createHash,randomBytes} from 'node:crypto';

const CAL='https://www.googleapis.com/calendar/v3',TOKEN='https://oauth2.googleapis.com/token';
export const SCOPES={
 calendar:['https://www.googleapis.com/auth/calendar.events','https://www.googleapis.com/auth/calendar.calendarlist.readonly'],
 sheets:['https://www.googleapis.com/auth/spreadsheets.readonly']
};
const sha=v=>createHash('sha256').update(v).digest();
export const hash=v=>sha(v).toString('hex');
export const isMeetUrl=u=>/^https:\/\/meet\.google\.com\/[a-z0-9-]{3,60}(\?[\w=&%.-]*)?$/i.test(String(u||''));

export function makeGoogle({env,service,check,fail}){
 const configured=()=>!!(env.GOOGLE_CLIENT_ID&&env.GOOGLE_CLIENT_SECRET&&redirectUri()&&(env.TOKEN_ENCRYPTION_KEY||'').length>=32);
 const redirectUri=()=>env.GOOGLE_REDIRECT_URI||(env.APP_URL?env.APP_URL.replace(/\/$/,'')+'/api/google/callback':'');
 const missing=()=>['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET'].filter(k=>!env[k]).concat(redirectUri()?[]:['GOOGLE_REDIRECT_URI'],(env.TOKEN_ENCRYPTION_KEY||'').length>=32?[]:['TOKEN_ENCRYPTION_KEY']);
 const seal=o=>{const iv=randomBytes(12),c=createCipheriv('aes-256-gcm',sha(env.TOKEN_ENCRYPTION_KEY),iv),b=Buffer.concat([c.update(JSON.stringify(o),'utf8'),c.final()]);return [iv,c.getAuthTag(),b].map(x=>x.toString('base64url')).join('.');};
 const open=s=>{try{const [iv,tag,b]=s.split('.').map(x=>Buffer.from(x,'base64url'));const d=createDecipheriv('aes-256-gcm',sha(env.TOKEN_ENCRYPTION_KEY),iv);d.setAuthTag(tag);return JSON.parse(Buffer.concat([d.update(b),d.final()]).toString('utf8'));}catch{throw fail(409,'Reconnect your Google account in Settings → Integrations.');}};
 const need=()=>{if(!configured())throw fail(503,'Google sign-in is not set up on the server. Missing: '+missing().join(', '));};
 const post=async(url,params)=>{const r=await fetch(url,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams(params),signal:AbortSignal.timeout(15000)});return {ok:r.ok,status:r.status,data:await r.json().catch(()=>({}))};};
 const account=async uid=>check(await service.from('sf_google_accounts').select('*').eq('member_id',uid).maybeSingle());

 async function start(uid,feature){
  need();const state=randomBytes(32).toString('base64url'),verifier=randomBytes(48).toString('base64url'),cookie=randomBytes(24).toString('base64url');
  const wanted=feature==='sheets'?SCOPES.sheets:SCOPES.calendar;
  check(await service.from('sf_oauth_states').insert({state_hash:hash(state),member_id:uid,payload:seal({verifier,cookie:hash(cookie)}),expires_at:new Date(Date.now()+600000).toISOString()}));
  const q=new URLSearchParams({client_id:env.GOOGLE_CLIENT_ID,redirect_uri:redirectUri(),response_type:'code',scope:['openid','email',...wanted].join(' '),access_type:'offline',prompt:'consent',include_granted_scopes:'true',state,code_challenge:sha(verifier).toString('base64url'),code_challenge_method:'S256'});
  return {url:'https://accounts.google.com/o/oauth2/v2/auth?'+q,cookie};
 }
 async function finish({state,code,cookie}){
  need();const rows=check(await service.from('sf_oauth_states').delete().eq('state_hash',hash(String(state||''))).select('*')),row=rows?.[0];
  if(!row||new Date(row.expires_at)<new Date())throw fail(400,'This Google sign-in link expired. Start again from Settings.');
  const p=open(row.payload);if(!cookie||hash(cookie)!==p.cookie)throw fail(400,'Finish Google sign-in in the same browser where you started it.');
  const r=await post(TOKEN,{code:String(code||''),client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,redirect_uri:redirectUri(),grant_type:'authorization_code',code_verifier:p.verifier});
  if(!r.ok)throw fail(502,'Google did not complete the connection. Try again.');
  const before=await account(row.member_id),old=before?(()=>{try{return open(before.tokens);}catch{return {};}})():{};
  const refresh=r.data.refresh_token||old.refresh;if(!refresh)throw fail(502,'Google did not grant offline access. Remove SheetFlow at myaccount.google.com/permissions, then connect again.');
  let email='';try{email=JSON.parse(Buffer.from(r.data.id_token.split('.')[1],'base64url')).email||'';}catch{/* email is only a label */}
  check(await service.from('sf_google_accounts').upsert({member_id:row.member_id,email,scopes:String(r.data.scope||'').split(' ').filter(Boolean),tokens:seal({refresh,access:r.data.access_token,expires:Date.now()+(r.data.expires_in||3600)*1000}),status:'connected',last_error:'',updated_at:new Date().toISOString()}));
  return row.member_id;
 }
 async function access(uid,scope,force=false){
  need();const a=await account(uid);if(!a||a.status!=='connected')throw fail(409,a?'Your Google access expired. Reconnect it in Settings → Integrations.':'Connect your Google account in Settings → Integrations.');
  if(scope&&!a.scopes.includes(scope))throw fail(409,'Google permission is missing. Connect again in Settings → Integrations and allow the requested access.');
  const t=open(a.tokens);if(!force&&t.access&&t.expires>Date.now()+60000)return t.access;
  const r=await post(TOKEN,{refresh_token:t.refresh,client_id:env.GOOGLE_CLIENT_ID,client_secret:env.GOOGLE_CLIENT_SECRET,grant_type:'refresh_token'});
  if(!r.ok){if(r.data.error==='invalid_grant'){await service.from('sf_google_accounts').update({status:'reconnect',last_error:'Access was revoked or expired'}).eq('member_id',uid);throw fail(409,'Your Google access expired. Reconnect it in Settings → Integrations.');}throw fail(502,'Google sign-in service is unavailable. Try again shortly.');}
  check(await service.from('sf_google_accounts').update({tokens:seal({refresh:r.data.refresh_token||t.refresh,access:r.data.access_token,expires:Date.now()+(r.data.expires_in||3600)*1000}),updated_at:new Date().toISOString()}).eq('member_id',uid));
  return r.data.access_token;
 }
 async function call(uid,scope,url,{method='GET',body}={}){
  let token=await access(uid,scope);
  for(let attempt=0;;attempt++){
   const r=await fetch(url,{method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(20000)});
   if(r.ok)return r.status===204?null:r.json();
   const data=await r.json().catch(()=>({})),reason=data.error?.errors?.[0]?.reason||data.error?.status||'';
   if(r.status===401&&attempt===0){token=await access(uid,scope,true);continue;}
   if((r.status===429||r.status>=500||/rateLimit/i.test(reason))&&attempt<3){await new Promise(x=>setTimeout(x,400*2**attempt+Math.random()*200));continue;}
   throw Object.assign(fail(r.status===404?404:r.status===403?403:502,'Google: '+String(data.error?.message||'request failed').slice(0,200)),{google:r.status});
  }
 }
 const S=SCOPES.calendar[0],eventUrl=(cal,id='')=>`${CAL}/calendars/${encodeURIComponent(cal)}/events${id?'/'+encodeURIComponent(id):''}`;
 const conference=e=>{const link=e?.conferenceData?.entryPoints?.find(x=>x.entryPointType==='video')?.uri||e?.hangoutLink||null,status=e?.conferenceData?.createRequest?.status?.statusCode;return link&&isMeetUrl(link)?{conference_status:'ready',meet_url:link,conference_error:''}:status==='failure'?{conference_status:'failed',meet_url:null,conference_error:'Google could not create the Meet link'}:{conference_status:'pending',meet_url:null,conference_error:''};};
 const eventBody=(m,people)=>({summary:m.title,description:[m.description,m.agenda&&'Agenda:\n'+m.agenda].filter(Boolean).join('\n\n'),start:{dateTime:new Date(m.starts_at).toISOString(),timeZone:m.time_zone},end:{dateTime:new Date(m.ends_at).toISOString(),timeZone:m.time_zone},attendees:people.map(email=>({email})),reminders:{useDefault:false,overrides:[{method:'popup',minutes:m.reminder_minutes}]}});
 async function createEvent(m,people){
  const a=await account(m.organizer_id);const cal=a?.calendar_id||'primary',id=m.id.replaceAll('-','');let e;
  // The event id comes from the meeting id, so a retry can never create a second calendar event.
  try{e=await call(m.organizer_id,S,eventUrl(cal)+'?conferenceDataVersion=1&sendUpdates=all',{method:'POST',body:{id,...eventBody(m,people),conferenceData:{createRequest:{requestId:m.id,conferenceSolutionKey:{type:'hangoutsMeet'}}}}});}
  catch(x){if(x.google!==409)throw x;e=await call(m.organizer_id,S,eventUrl(cal,id));}
  let c=conference(e);for(let i=0;i<4&&c.conference_status==='pending';i++){await new Promise(r=>setTimeout(r,500*(i+1)));c=conference(await call(m.organizer_id,S,eventUrl(cal,id)));}
  return {google_event_id:id,google_calendar_id:cal,google_member_id:m.organizer_id,...c};
 }
 const refreshEvent=async m=>conference(await call(m.google_member_id,S,eventUrl(m.google_calendar_id,m.google_event_id)));
 const updateEvent=(m,people)=>call(m.google_member_id,S,eventUrl(m.google_calendar_id,m.google_event_id)+'?sendUpdates=all',{method:'PATCH',body:eventBody(m,people)});
 const cancelEvent=async m=>{try{await call(m.google_member_id,S,eventUrl(m.google_calendar_id,m.google_event_id)+'?sendUpdates=all',{method:'DELETE'});}catch(e){if(![404,410].includes(e.google))throw e;}};
 const calendars=async uid=>(await call(uid,SCOPES.calendar[1],CAL+'/users/me/calendarList?minAccessRole=writer')).items.map(c=>({id:c.primary?'primary':c.id,name:c.summary}));
 const SHEET=id=>'https://sheets.googleapis.com/v4/spreadsheets/'+encodeURIComponent(id);
 const sheetTabs=async(uid,id)=>{const d=await call(uid,SCOPES.sheets[0],SHEET(id)+'?fields=properties.title,sheets.properties(sheetId,title)');return {title:d.properties.title,tabs:d.sheets.map(s=>({id:s.properties.sheetId,title:s.properties.title}))};};
 const sheetValues=async(uid,id,tab)=>(await call(uid,SCOPES.sheets[0],SHEET(id)+'/values/'+encodeURIComponent("'"+tab.replaceAll("'","''")+"'!A:ZZ")+'?valueRenderOption=FORMATTED_VALUE')).values||[];
 async function disconnect(uid){const a=await account(uid);if(!a)return;try{const t=open(a.tokens);await post('https://oauth2.googleapis.com/revoke',{token:t.refresh});}catch{/* removed locally even if Google is unreachable */}check(await service.from('sf_google_accounts').delete().eq('member_id',uid));}
 return {configured,missing,start,finish,account,createEvent,refreshEvent,updateEvent,cancelEvent,calendars,sheetTabs,sheetValues,disconnect,redirectUri};
}
