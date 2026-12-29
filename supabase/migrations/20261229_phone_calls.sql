-- SheetFlow phone calls. Run once in Supabase SQL Editor, after 20261228_v3_platform.sql.
-- Additive and safe to re-run: existing leads, calls, notes and settings are not changed.
begin;
alter table public.sf_workspace add column if not exists call_settings jsonb not null default '{}';
create table if not exists public.sf_phones(
 id uuid primary key default gen_random_uuid(), member_id uuid not null references public.sf_members(id) on delete cascade, token_hash text not null unique,
 name text not null default '', android text not null default '', app_version text not null default '', recording_ready boolean not null default false,
 last_seen timestamptz not null default now(), revoked_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists sf_phones_member on public.sf_phones(member_id) where revoked_at is null;
create table if not exists public.sf_phone_codes(code_hash text primary key, member_id uuid not null references public.sf_members(id) on delete cascade, expires_at timestamptz not null);
create table if not exists public.sf_phone_calls(
 id uuid primary key default gen_random_uuid(), member_id uuid not null references public.sf_members(id) on delete cascade, phone_id uuid references public.sf_phones(id) on delete set null,
 lead_id uuid not null references public.sf_leads(id) on delete cascade, phone text not null, phone_key text generated always as (public.sf_phone_key(phone)) stored,
 direction text not null check(direction in ('in','out')), result text not null check(result in ('answered','no_answer','missed','declined')),
 started_at timestamptz not null, duration int not null default 0 check(duration between 0 and 86400), note text not null default '',
 recording_status text not null default 'none' check(recording_status in ('none','waiting','uploaded','not_found','deleted')), path text, mime text not null default '', size bigint not null default 0,
 ai_status text not null default 'none' check(ai_status in ('none','queued','transcribing','transcribed','done','failed')), ai_job text, ai_error text not null default '', ai_attempts int not null default 0, ai_next timestamptz not null default now(), ai_at timestamptz,
 transcript jsonb, summary jsonb, alerted_at timestamptz, created_at timestamptz not null default now()
);
-- The same call sent twice, or again after the app is reinstalled, stays one record.
create unique index if not exists sf_phone_calls_once on public.sf_phone_calls(member_id,phone_key,started_at);
create index if not exists sf_phone_calls_lead on public.sf_phone_calls(lead_id,started_at desc);
create index if not exists sf_phone_calls_member on public.sf_phone_calls(member_id,started_at desc);
create index if not exists sf_phone_calls_number on public.sf_phone_calls(phone_key,started_at);
create index if not exists sf_phone_calls_jobs on public.sf_phone_calls(ai_next) where ai_status in ('queued','transcribing','transcribed');
do $$ declare t text; begin foreach t in array array['sf_phones','sf_phone_codes','sf_phone_calls'] loop
 execute format('alter table public.%I enable row level security',t); execute format('revoke all on public.%I from public,anon,authenticated',t); execute format('grant all on public.%I to service_role',t);
end loop; end $$;

-- The lead behind a number: the person's own lead first, then any active one.
create or replace function public.sf_lead_for_number(p_uid uuid,p_number text) returns uuid language sql stable security definer set search_path='' as $$
 select l.id from public.sf_leads l where l.phone_key=public.sf_phone_key(p_number) and l.archived_at is null order by (l.owner_id=p_uid) desc,(l.owner_id=any(public.sf_scope(p_uid))) desc,l.created_at limit 1 $$;

create or replace function public.sf_hidden_leads(p_uid uuid,p_leads uuid[]) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(x),'[]') from unnest(p_leads) x where not public.sf_sees_lead(p_uid,x) $$;

-- Saves only calls with people in the CRM. Unknown numbers are reported back and never stored.
create or replace function public.sf_record_calls(p_phone uuid,p_calls jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare ph public.sf_phones; c record; l public.sf_leads; v_id uuid; fresh boolean; out jsonb:='[]'; rec boolean;
begin
 select * into ph from public.sf_phones where id=p_phone and revoked_at is null; if ph.id is null then raise exception 'Phone is not connected'; end if;
 select coalesce((call_settings->>'recording')::boolean,false) into rec from public.sf_workspace where id=1;
 for c in select * from jsonb_to_recordset(p_calls) as x(key text,number text,direction text,result text,started_at timestamptz,duration int) loop
  select x.* into l from public.sf_leads x where x.id=public.sf_lead_for_number(ph.member_id,c.number);
  if l.id is null then out:=out||jsonb_build_object('key',c.key,'status','unknown'); continue; end if;
  insert into public.sf_phone_calls(member_id,phone_id,lead_id,phone,direction,result,started_at,duration,recording_status)
  values(ph.member_id,ph.id,l.id,c.number,c.direction,c.result,c.started_at,least(greatest(coalesce(c.duration,0),0),86400),case when rec and c.result='answered' and c.duration>0 then 'waiting' else 'none' end)
  on conflict(member_id,phone_key,started_at) do nothing returning id into v_id;
  fresh:=v_id is not null;
  if fresh then
   if c.result in ('answered','no_answer') then
    insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata,created_at) values(ph.member_id,l.id,'call',case when c.result='answered' then 'Answered' else 'No Answer' end,
     case when c.direction='in' then 'Incoming call' else 'Outgoing call' end||' from phone',jsonb_build_object('duration_seconds',c.duration,'phone_call',v_id),c.started_at);
    -- The call started from the CRM now has its result, so stop asking for one.
    update public.sf_call_requests set status='completed',outcome=case when c.result='answered' then 'Answered' else 'No Answer' end,duration_seconds=c.duration where owner_id=ph.member_id and lead_id=l.id and status in ('pending','opened') and created_at between c.started_at-interval '30 minutes' and c.started_at+interval '5 minutes';
   else insert into public.sf_activities(owner_id,lead_id,kind,status,detail,created_at) values(ph.member_id,l.id,'system','missed call',case when c.result='declined' then 'Incoming call declined' else 'Incoming call not answered' end,c.started_at); end if;
  else select id into v_id from public.sf_phone_calls where member_id=ph.member_id and phone_key=public.sf_phone_key(c.number) and started_at=c.started_at; end if;
  out:=out||jsonb_build_object('key',c.key,'status','saved','id',v_id,'recording',(select recording_status from public.sf_phone_calls where id=v_id));
 end loop;
 return out;
end; $$;

create or replace view public.sf_v_phone_calls as
select c.id,c.member_id,coalesce(nullif(m.name,''),m.email) member_name,c.lead_id,l.name lead_name,l.company,l.stage,l.owner_id lead_owner_id,c.phone,c.phone_key,c.direction,c.result,c.started_at,c.duration,c.note,c.recording_status,c.ai_status,c.ai_error,c.summary,
 case when c.result='answered' then (select count(*) from public.sf_phone_calls x where x.phone_key=c.phone_key and x.result='answered' and x.started_at<=c.started_at) end conversation_no,
 case when c.result in ('missed','declined') then (select min(x.started_at) from public.sf_phone_calls x where x.phone_key=c.phone_key and x.started_at>c.started_at and (x.direction='out' or x.result='answered')) end callback_at,
 (c.result in ('missed','declined') and not exists(select 1 from public.sf_phone_calls x where x.phone_key=c.phone_key and x.started_at>c.started_at)) needs_callback
from public.sf_phone_calls c join public.sf_members m on m.id=c.member_id join public.sf_leads l on l.id=c.lead_id;
revoke all on public.sf_v_phone_calls from public,anon,authenticated; grant select on public.sf_v_phone_calls to service_role;

create or replace function public.sf_call_report(p_uid uuid,p_from timestamptz,p_to timestamptz) returns jsonb language sql stable security definer set search_path='' as $$
 with s as (select public.sf_scope(p_uid) ids),c as materialized (select v.* from public.sf_v_phone_calls v,s where v.member_id=any(s.ids) and v.started_at between p_from and p_to),
 won as (select d.owner_id,d.value,d.closed_at from public.sf_deals d join public.sf_stages st on st.id=d.stage_id where st.category='won' and d.archived_at is null),mon as (select date_trunc('month',now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata' a)
 select jsonb_build_object(
 'totals',jsonb_build_object('calls',(select count(*) from c),'answered',(select count(*) from c where result='answered'),'missed',(select count(*) from c where result in ('missed','declined')),'no_answer',(select count(*) from c where result='no_answer'),'talk',(select coalesce(sum(duration),0) from c),'waiting_callback',(select count(*) from c where needs_callback)),
 'people',(select coalesce(jsonb_agg(x order by x.month_revenue desc,x.talk desc),'[]') from (select m.id,coalesce(nullif(m.name,''),m.email) "name",m.role,m.monthly_target target,
   count(c.id) filter(where c.direction='out') outgoing,count(c.id) filter(where c.direction='in') incoming,count(c.id) filter(where c.result='answered') answered,count(c.id) filter(where c.result in ('missed','declined')) missed,count(c.id) filter(where c.needs_callback) waiting_callback,
   coalesce(sum(c.duration),0) talk,count(distinct c.phone_key) people,round(avg(extract(epoch from c.callback_at-c.started_at)/60)::numeric) callback_minutes,
   (select count(*) from won,mon where won.owner_id=m.id and closed_at>=mon.a) month_won,(select coalesce(sum(value),0) from won,mon where won.owner_id=m.id and closed_at>=mon.a) month_revenue,
   (select max(last_seen) from public.sf_phones p where p.member_id=m.id and p.revoked_at is null) phone_seen
   from public.sf_members m join s on m.id=any(s.ids) left join c on c.member_id=m.id where m.status='active' group by m.id) x),
 'days',(select coalesce(jsonb_agg(x order by x.day),'[]') from (select to_char(started_at at time zone 'Asia/Kolkata','YYYY-MM-DD') "day",count(*) calls,count(*) filter(where result='answered') answered from c group by 1) x)) $$;

create or replace function public.sf_claim_call_jobs(p_limit int) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb; begin
 with due as (select id from public.sf_phone_calls where ai_status in ('queued','transcribing','transcribed') and ai_next<=now() order by ai_next limit p_limit for update skip locked),
 up as (update public.sf_phone_calls c set ai_next=now()+interval '3 minutes' from due where c.id=due.id returning c.*) select coalesce(jsonb_agg(to_jsonb(up)),'[]') into r from up; return r; end; $$;

alter table public.sf_notifications add column if not exists link text not null default '';
create or replace function public.sf_phone_alerts() returns int language plpgsql security definer set search_path='' as $$
declare f record; n int:=0; begin
 for f in select v.id,v.member_id,v.lead_id,v.lead_name,v.phone from public.sf_v_phone_calls v join public.sf_phone_calls c on c.id=v.id where v.needs_callback and c.alerted_at is null and v.started_at between now()-interval '1 day' and now()-interval '30 minutes' loop
  perform public.sf_notify(f.member_id,null,'missed_call','Call back '||coalesce(nullif(f.lead_name,''),f.phone)||': their call was missed','#/calls?tab=missed',f.lead_id,'missed-call:'||f.id); update public.sf_phone_calls set alerted_at=now() where id=f.id; n:=n+1;
 end loop; delete from public.sf_phone_codes where expires_at<now(); return n; end; $$;

do $$ declare f record; begin for f in select p.oid::regprocedure sig from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('sf_lead_for_number','sf_hidden_leads','sf_record_calls','sf_call_report','sf_claim_call_jobs','sf_phone_alerts') loop
 execute format('revoke all on function %s from public,anon,authenticated',f.sig); execute format('grant execute on function %s to service_role',f.sig); end loop; end $$;
do $$ begin
 if exists(select 1 from pg_namespace where nspname='storage') then insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('sheetflow-calls','sheetflow-calls',false,52428800,array['audio/*']) on conflict(id) do nothing; end if;
 if exists(select 1 from pg_extension where extname='pg_cron') then execute $c$select cron.schedule('sheetflow-phone-alerts','*/5 * * * *','select public.sf_phone_alerts()')$c$; end if;
end $$;
commit;
notify pgrst,'reload schema';
-- Expected: one row, phone_calls_ready = true.
select to_regclass('public.sf_phone_calls') is not null as phone_calls_ready;
