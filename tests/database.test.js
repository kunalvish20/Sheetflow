import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createDatabase,addUser,V3} from '../scripts/local-supabase.mjs';

const as=(db,uid,fn)=>db.transaction(async tx=>{await tx.exec(`select set_config('request.uid','${uid}',true);set local role authenticated;`);return fn(tx);});
const one=async(q,text,args)=>(await q.query(text,args)).rows[0];
const db=await createDatabase({v3:false});
const admin=await addUser(db,{email:'admin@example.test',name:'Asha Admin',role:'admin'}),a=await addUser(db,{email:'a@example.test',name:'Sales A'}),b=await addUser(db,{email:'b@example.test',name:'Sales B'}),c=await addUser(db,{email:'c@example.test',name:'Sales C'});
// Data that exists before the upgrade.
const old=await as(db,a,tx=>one(tx,"insert into public.sf_leads(name,phone,company,owner_id,deal_value) values('Old lead','98765 43210','Paytm',$1,5000) returning id",[a]));
await as(db,a,tx=>tx.query("update public.sf_leads set stage='proposal' where id=$1",[old.id]));
await as(db,a,tx=>tx.query("insert into public.sf_followups(lead_id,owner_id,created_by,title,due_at) values($1,$2,$2,'Call Paytm',now()-interval '1 minute')",[old.id,a]));
const migration=readFileSync(new URL('../supabase/'+V3,import.meta.url),'utf8');
await db.exec(migration);

test('migration keeps existing data, backfills one deal per lead and can be run again',async()=>{
 await db.exec(migration);
 const lead=await one(db,'select * from public.sf_leads where id=$1',[old.id]);
 assert.equal(lead.name,'Old lead');assert.equal(lead.phone_key,'919876543210');assert.ok(lead.company_id);
 const deals=(await db.query('select d.*,s.category from public.sf_deals d join public.sf_stages s on s.id=d.stage_id where lead_id=$1',[old.id])).rows;
 assert.equal(deals.length,1);assert.equal(deals[0].category,'proposal');assert.equal(Number(deals[0].value),5000);
});
test('lead status and its primary deal stay in step in both directions',async()=>{
 await as(db,a,tx=>tx.query("update public.sf_leads set stage='negotiation' where id=$1",[old.id]));
 let d=await one(db,'select d.id,d.pipeline_id,s.category from public.sf_deals d join public.sf_stages s on s.id=d.stage_id where lead_id=$1',[old.id]);assert.equal(d.category,'negotiation');
 await db.query("update public.sf_deals set updated_by=$2,stage_id=(select id from public.sf_stages where pipeline_id=$3 and category='won') where id=$1",[d.id,b,d.pipeline_id]);
 assert.equal((await one(db,'select stage from public.sf_leads where id=$1',[old.id])).stage,'won');
 assert.equal((await one(db,"select owner_id from public.sf_activities where lead_id=$1 and kind='stage' order by created_at desc limit 1",[old.id])).owner_id,b);
 assert.ok((await one(db,'select closed_at from public.sf_deals where id=$1',[d.id])).closed_at);
 assert.equal(Number((await one(db,'select count(*) n from public.sf_deal_history where deal_id=$1',[d.id])).n),3);
});
test('row-level security: teammates see a lead only while they share work on it',async()=>{
 const sees=async u=>(await as(db,u,tx=>tx.query('select id from public.sf_leads where id=$1',[old.id]))).rows.length;
 assert.equal(await sees(a),1);assert.equal(await sees(admin),1);assert.equal(await sees(b),0);
 const t=await one(db,"insert into public.sf_tasks(title,assignee_id,created_by,lead_id) values('Cover',$1,$2,$3) returning id",[b,a,old.id]);
 assert.equal(await sees(b),1);
 await db.query("update public.sf_tasks set status='done' where id=$1",[t.id]);assert.equal(await sees(b),0);
 await assert.rejects(as(db,a,tx=>tx.query('select * from public.sf_deals')),/permission denied/);
 await assert.rejects(as(db,a,tx=>tx.query('select * from public.sf_google_accounts')),/permission denied/);
 await assert.rejects(as(db,a,tx=>tx.query("select public.sf_query($1,'leads','{}')",[admin])),/permission denied/);
});
test('a manager sees only the team they manage',async()=>{
 const m=await addUser(db,{email:'m@example.test',name:'Manager',role:'manager'});
 const sees=async()=>(await as(db,m,tx=>tx.query('select id from public.sf_leads where id=$1',[old.id]))).rows.length;
 assert.equal(await sees(),0);
 const t=await one(db,"insert into public.sf_teams(name,manager_id) values('North',$1) returning id",[m]);await db.query('update public.sf_members set team_id=$1 where id=$2',[t.id,a]);
 assert.equal(await sees(),1);await db.query('update public.sf_members set team_id=null where id=$1',[a]);await db.query("update public.sf_members set status='disabled' where id=$1",[m]);
});
test('assignment: permission, stale owner protection and safe retries',async()=>{
 const ids=(await db.query("insert into public.sf_leads(name,phone,owner_id) select 'Bulk '||g,'90000000'||lpad(g::text,2,'0'),$1 from generate_series(1,10) g returning id",[a])).rows.map(r=>r.id);
 const call=(actor,items,key=null)=>one(db,'select public.sf_apply_assignments($1,$2,$3) r',[actor,JSON.stringify(items),key]).then(x=>x.r);
 assert.equal((await call(b,[{lead:ids[0],member:b,owner:a}])).denied,1);
 const items=ids.map((lead,i)=>({lead,member:i%2?b:c,owner:a}));
 assert.equal((await call(a,items,'k1')).assigned,10);
 const again=await call(a,items,'k1');assert.equal(again.assigned,10);assert.equal(again.replayed,true);
 assert.equal((await call(admin,[{lead:ids[0],member:a,owner:a}])).conflicts,1);
 const notes=(await db.query("select recipient_id,detail from public.sf_notifications where kind='bulk_assignment'")).rows;assert.equal(notes.length,2);assert.match(notes[0].detail,/5 leads/);
 assert.equal(Number((await one(db,'select count(*) n from public.sf_deals d join public.sf_leads l on l.id=d.lead_id where d.owner_id<>l.owner_id and d.closed_at is null')).n),0);
 await assert.rejects(call(admin,[{lead:ids[0],member:'00000000-0000-0000-0000-000000000001'}]),/active team/);
});
test('import: duplicates by normalised phone, retry safety, private owners, lists and campaigns',async()=>{
 const list=await one(db,"insert into public.sf_lists(name,owner_id) values('December Cold Leads',$1) returning id",[a]),camp=await one(db,"insert into public.sf_campaigns(name,owner_id) values('Diwali',$1) returning id",[a]);
 const im=(mode,who=a)=>one(db,"insert into public.sf_imports(idempotency_key,created_by,source,list_id,campaign_id,duplicate_mode) values(gen_random_uuid()::text,$1,'CSV',$2,$3,$4) returning id",[who,list.id,camp.id,mode]).then(r=>r.id);
 const rows=[{row_no:1,name:'New one',phone:'+919811111111'},{row_no:2,name:'Same person',phone:'09811111111'},{row_no:3,error:'Invalid phone'},{row_no:4,name:'Old lead',phone:'9876543210',email:'p@example.test'}];
 const id=await im('merge');for(let i=0;i<2;i++)await db.query('select public.sf_import_batch($1,$2)',[id,JSON.stringify(rows)]);
 const got=(await db.query('select row_no,status from public.sf_import_rows where import_id=$1 order by row_no',[id])).rows.map(r=>r.status);
 assert.deepEqual(got,['imported','merged','invalid','merged']);
 assert.equal((await one(db,'select email from public.sf_leads where id=$1',[old.id])).email,'p@example.test');
 assert.equal(Number((await one(db,"select count(*) n from public.sf_leads where phone_key='919811111111'")).n),1);
 assert.equal(Number((await one(db,'select count(*) n from public.sf_list_leads where list_id=$1',[list.id])).n),2);
 assert.equal(Number((await one(db,"select count(*) n from public.sf_deals d join public.sf_leads l on l.id=d.lead_id where l.phone_key='919811111111'")).n),0,'raw imports stay out of the pipeline');
 const other=await im('update',b);await db.query('select public.sf_import_batch($1,$2)',[other,JSON.stringify([{row_no:1,name:'Hijack',phone:'9876543210'}])]);
 assert.equal((await one(db,'select name from public.sf_leads where id=$1',[old.id])).name,'Old lead');
 assert.match((await one(db,'select reason from public.sf_import_rows where import_id=$1',[other])).reason,/another owner/);
});
test('queries: filters, sorting, injection safety and paging totals',async()=>{
 const q=(u,entity,body)=>one(db,'select public.sf_query($1,$2,$3) r',[u,entity,JSON.stringify(body)]).then(x=>x.r);
 const r=await q(admin,'leads',{filters:{match:'or',rules:[{field:'name',op:'contains',value:'Bulk'},{rules:[{field:'phone',op:'contains',value:'98765'}]}]},sort:[{field:'name',dir:'asc'}],limit:3});
 assert.equal(r.total,11);assert.equal(r.rows.length,3);assert.equal(r.rows[0].name,'Bulk 1');
 assert.equal((await q(admin,'leads',{filters:{rules:[{field:'name',op:'is',value:"x' or 1=1 --"}]}})).total,0);
 await assert.rejects(q(admin,'leads',{filters:{rules:[{field:'1=1;drop',op:'is',value:'x'}]}}),/Unknown filter field/);
 assert.equal((await q(admin,'leads',{search:"'%_"})).total,0);
 assert.equal((await q(admin,'leads',{search:'98765 43210'})).total,1);
 const d=await q(admin,'deals',{filters:{rules:[{field:'value',op:'gte',value:'5000'}]}});assert.equal(d.total,1);assert.equal(Object.values(d.stages)[0].value,5000);
 assert.equal((await q(b,'deals',{search:'Old lead'})).total,0);
 for(const f of ['list_id','campaign_id','pipeline_id','stage_id','owner_id'])for(const e of ['leads','deals'])await q(admin,e,{filters:{rules:[{field:f,op:'is',value:[admin]},{field:f,op:'not_empty'}]}});
});
test('restricted pipelines are hidden and transfers keep one deal with history',async()=>{
 const p=await one(db,"select id from public.sf_pipelines where name='AI Sales'"),d=await one(db,'select id from public.sf_deals where lead_id=$1',[old.id]),s=await one(db,'select id from public.sf_stages where pipeline_id=$1 and position=3',[p.id]);
 const bulk=(u,action,args,ids=[d.id])=>one(db,"select public.sf_bulk($1,'deals',$2::uuid[],$3,$4) r",[u,ids,action,JSON.stringify(args)]).then(x=>x.r);
 await db.query("update public.sf_stages set required_fields='{expected_close}' where id=$1",[s.id]);
 assert.equal((await bulk(a,'stage',{value:s.id})).skipped,1);
 await db.query("update public.sf_deals set expected_close='2027-01-31' where id=$1",[d.id]);assert.equal((await bulk(a,'stage',{value:s.id})).changed,1);
 assert.equal(Number((await one(db,'select count(*) n from public.sf_deals where lead_id=$1',[old.id])).n),1);
 await db.query('update public.sf_pipelines set restricted=true where id=$1',[p.id]);
 assert.equal((await one(db,"select public.sf_query($1,'deals',$2) r",[a,JSON.stringify({filters:{rules:[{field:'pipeline_id',op:'is',value:p.id}]}})])).r.total,0);
 await db.query('update public.sf_pipelines set restricted=false where id=$1',[p.id]);
});
test('all bulk lead actions run',async()=>{
 const ids=(await db.query("select id from public.sf_leads where name like 'Bulk%'")).rows.map(r=>r.id),list=await one(db,'select id from public.sf_lists limit 1'),camp=await one(db,'select id from public.sf_campaigns limit 1'),pl=await one(db,"select id from public.sf_pipelines where name='B2B Sales'");
 const run=async(action,args)=>(await one(db,"select public.sf_bulk($1,'leads',$2::uuid[],$3,$4) r",[admin,ids,action,JSON.stringify(args)])).r.changed;
 for(const [x,v] of [['priority',{value:'hot'}],['add_tags',{value:['vip','delhi']}],['remove_tags',{value:['delhi']}],['add_list',{value:list.id}],['remove_list',{value:list.id}],['campaign',{value:camp.id}],['pipeline',{value:pl.id}],['stage',{value:'contacted'}],['follow_up',{value:new Date(Date.now()+864e5).toISOString()}],['archive',{}],['restore',{}]])assert.equal(await run(x,v),10,x);
 assert.equal(await run('pipeline',{value:pl.id}),0,'no second open deal in the same pipeline');
 assert.deepEqual((await one(db,'select tags from public.sf_leads where id=$1',[ids[0]])).tags,['vip']);
});
test('reminders are sent once, temporary cover ends, and reports match records',async()=>{
 await db.query('select public.sf_emit_due_notifications()');await db.query('select public.sf_emit_due_notifications()');
 assert.equal(Number((await one(db,"select count(*) n from public.sf_notifications where kind='follow_up'")).n),1);
 const t=await one(db,"insert into public.sf_tasks(title,assignee_id,created_by) values('Cover',$1,$2) returning id",[b,a]);
 await db.query("insert into public.sf_delegations(kind,record_id,from_id,to_id,created_by,mode,ends_at) values('task',$1,$2,$3,$2,'temporary',now()-interval '1 second')",[t.id,a,b]);
 await db.query('select public.sf_emit_due_notifications()');assert.equal((await one(db,'select assignee_id from public.sf_tasks where id=$1',[t.id])).assignee_id,a);
 const r=(await one(db,"select public.sf_report($1,now()-interval '30 days',now()) r",[admin])).r,n=await one(db,"select count(*) leads from public.sf_leads where archived_at is null");
 assert.equal(r.totals.leads,Number(n.leads));assert.equal(r.people.reduce((x,p)=>x+p.leads,0),r.totals.leads);
 await assert.rejects(db.query("select public.sf_report($1,now(),now(),$2)",[a,JSON.stringify({owner:b})]),/Not allowed/);
 for(const f of ['sf_workload()',`sf_search('${admin}','old')`,`sf_contacts('${admin}','',50,0)`,`sf_company_list('${admin}','',50,0)`,'sf_claim_outbox()'])assert.ok((await one(db,`select public.${f} r`)).r!==null,f);
 assert.equal((await one(db,`select public.sf_search('${admin}','Old lead') r`)).r[0].type,'lead');
});
test('existing functions still work: sheet import round robin, legacy assign, lead delete with notes',async()=>{
 const s=await one(db,"insert into public.sf_sources(owner_id,label,sheet_id,tab,enabled) values($1,'S','sheet','Leads',true) returning id",[admin]);
 const rows=[1,2,3].map(i=>({source_key:'k'+i,name:'Sheet '+i,phone:'880000000'+i}));
 assert.equal((await one(db,'select public.sf_import($1,$2) r',[s.id,JSON.stringify(rows)])).r.inserted,3);assert.equal((await one(db,'select public.sf_import($1,$2) r',[s.id,JSON.stringify(rows)])).r.unchanged,3);
 assert.equal((await db.query("select distinct owner_id from public.sf_leads where source_key like 'k%'")).rows.length,3);
 const l=await one(db,"select id from public.sf_leads where source_key='k1'");await db.query('select public.sf_assign($1,$2,$3)',[l.id,a,admin]);
 await db.query("insert into public.sf_notes(lead_id,author_id,body) values($1,$2,'n')",[l.id,a]);
 await as(db,admin,tx=>tx.query('delete from public.sf_leads where id=$1',[l.id]));assert.equal(await one(db,'select 1 from public.sf_leads where id=$1',[l.id]),undefined);
});
