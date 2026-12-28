import test,{after} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createDatabase,addUser,startSupabase} from '../scripts/local-supabase.mjs';
const db=await createDatabase({v3:false}),supa=await startSupabase(db);
Object.assign(process.env,{VITE_SUPABASE_URL:supa.url,VITE_SUPABASE_ANON_KEY:'local-anon',SUPABASE_SERVICE_ROLE_KEY:supa.serviceKey,GOOGLE_PRIVATE_KEY:'',SMTP_USER:'',RESEND_API_KEY:'',CRON_SECRET:'c'});
const {default:app}=await import('../server/index.js'),web=app.listen(0,'127.0.0.1');await once(web,'listening');after(async()=>{web.closeAllConnections();web.close();await supa.close();});
test('without the v3 migration the app explains the missing step and old routes keep working',async()=>{
 const id=await addUser(db,{email:'a@example.test',name:'A',role:'admin'}),h={Authorization:'Bearer '+supa.token({id,email:'a@example.test'})},base=`http://127.0.0.1:${web.address().port}/api/`;
 const r=await fetch(base+'v3/boot',{headers:h});assert.equal(r.status,503);assert.equal((await r.json()).code,'MIGRATION');
 for(const p of ['config','roster','team'])assert.equal((await fetch(base+p,{headers:h})).status,200,p);
 assert.equal((await fetch(base+'cron',{headers:{Authorization:'Bearer c'}})).status,200);
});
