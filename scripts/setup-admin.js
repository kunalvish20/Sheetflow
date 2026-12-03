import '../server/load-env.js';
import {createClient} from '@supabase/supabase-js';
import {createInterface} from 'node:readline/promises';
import {Writable} from 'node:stream';
const env=process.env;
if(!env.VITE_SUPABASE_URL||!env.SUPABASE_SERVICE_ROLE_KEY)throw Error('Configure Supabase URL and server key in .env.local or .env first');
const db=createClient(env.VITE_SUPABASE_URL,env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false}});
const email=env.ADMIN_EMAIL?.trim().toLowerCase();if(!email)throw Error('Set ADMIN_EMAIL in .env.local or .env');
const check=({data,error})=>{if(error)throw Error(error.message);return data;};
const already=check(await db.from('sf_members').select('email').eq('role','admin').maybeSingle());if(already){console.log('Admin already exists: '+already.email+' (no changes).');process.exit(0);}
let member=check(await db.from('sf_members').select('id,email').ilike('email',email.replaceAll('%','\\%').replaceAll('_','\\_')).maybeSingle());
if(member){throw Error('This email already exists in Auth. For safety, verify ownership and promote manually in SQL Editor: select public.sf_set_member(\''+member.id+'\',\'admin\',\'active\');');}
if(!process.stdin.isTTY)throw Error('Run setup:admin in an interactive terminal.');
process.stdout.write('Enter admin password (hidden): ');const muted=new Writable({write(_chunk,_enc,cb){cb();}});const rl=createInterface({input:process.stdin,output:muted,terminal:true});let password;try{password=await rl.question('');}finally{rl.close();process.stdout.write('\n');}
if(password.length<12)throw Error('Use at least 12 characters.');
const {user}=check(await db.auth.admin.createUser({email,password,email_confirm:true,user_metadata:{name:'Workspace admin'}}));
check(await db.rpc('sf_set_member',{p_id:user.id,p_role:'admin',p_status:'active'}));console.log('Admin created and activated: '+email);
