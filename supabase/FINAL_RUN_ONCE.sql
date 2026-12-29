-- SheetFlow: everything new in one file. Supabase → SQL Editor → paste all of it → Run. Once is enough; running it again is safe.
-- It joins these files from supabase/migrations, in this order: 20261229_phone_calls.sql, 20261230_chat_resources_notifications.sql, 20261231_employee_access.sql.
-- Expected at the end: one row, all four values true. No existing record is deleted.

-- ═══════════════ 20261229_phone_calls.sql ═══════════════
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

-- ═══════════════ 20261230_chat_resources_notifications.sql ═══════════════
-- SheetFlow CRM: group chat, resource hub and live notifications.
-- Run once in the Supabase SQL Editor, after 20261228_v3_platform.sql. Safe to re-run.
-- Additive: no lead, message, resource, notification or setting is removed.
begin;
do $$ begin if to_regclass('public.sf_resources') is null then raise exception 'Run 20261228_v3_platform.sql first'; end if; end $$;

-- ───────────────────────── Settings ─────────────────────────
alter table public.sf_workspace add column if not exists chat_settings jsonb not null default '{}';
create or replace function public.sf_chat_settings() returns jsonb language sql stable security definer set search_path='' as $$
 select '{"everyone_roles":["admin","manager"],"default_notify":"all","notify_resource_new":true,"notify_resource_updated":true,"notify_pins":true}'::jsonb||coalesce((select chat_settings from public.sf_workspace where id=1),'{}') $$;
alter table public.sf_preferences add column if not exists mentions_only boolean not null default false;
alter table public.sf_preferences add column if not exists dnd_until timestamptz;
alter table public.sf_preferences add column if not exists quiet_from time;
alter table public.sf_preferences add column if not exists quiet_to time;
create or replace function public.sf_is_dnd(p_uid uuid) returns boolean language plpgsql stable security definer set search_path='' as $$
declare p public.sf_preferences; t time;
begin
 select * into p from public.sf_preferences where owner_id=p_uid; if not found then return false; end if;
 if p.dnd_until>now() then return true; end if; if p.quiet_from is null or p.quiet_to is null or p.quiet_from=p.quiet_to then return false; end if;
 begin t:=(now() at time zone coalesce(nullif(p.time_zone,''),'Asia/Kolkata'))::time; exception when others then t:=(now() at time zone 'Asia/Kolkata')::time; end;
 return case when p.quiet_from<p.quiet_to then t>=p.quiet_from and t<p.quiet_to else t>=p.quiet_from or t<p.quiet_to end;
end; $$;

-- ───────────────────────── Chat tables ─────────────────────────
create table if not exists public.sf_chat_groups(
 id uuid primary key default gen_random_uuid(), name text not null check(length(btrim(name)) between 1 and 60), description text not null default '' check(length(description)<=300),
 is_default boolean not null default false, archived_at timestamptz, created_by uuid references public.sf_members(id) on delete set null,
 last_seq bigint not null default 0, last_at timestamptz, created_at timestamptz not null default now(), check(not(is_default and archived_at is not null))
);
create unique index if not exists sf_chat_groups_name on public.sf_chat_groups(lower(btrim(name))) where archived_at is null;
create unique index if not exists sf_chat_groups_default on public.sf_chat_groups(is_default) where is_default;
-- Read receipts are one position per person, not one row per message, so they stay small however long the chat gets.
create table if not exists public.sf_chat_members(
 group_id uuid not null references public.sf_chat_groups(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, added_by uuid references public.sf_members(id) on delete set null,
 joined_at timestamptz not null default now(), last_read_seq bigint not null default 0, last_read_at timestamptz, last_delivered_seq bigint not null default 0,
 notify text not null default 'all' check(notify in ('all','mentions','none')), primary key(group_id,member_id)
);
create index if not exists sf_chat_members_member on public.sf_chat_members(member_id);
create table if not exists public.sf_chat_messages(
 id uuid primary key default gen_random_uuid(), group_id uuid not null references public.sf_chat_groups(id) on delete cascade, seq bigint not null,
 sender_id uuid references public.sf_members(id) on delete set null, kind text not null default 'text' check(kind in ('text','announcement')), body text not null default '' check(length(body)<=4000),
 reply_to uuid references public.sf_chat_messages(id) on delete set null, resource_id uuid references public.sf_resources(id) on delete set null,
 mentions uuid[] not null default '{}', everyone boolean not null default false, client_key uuid not null,
 edited_at timestamptz, deleted_at timestamptz, deleted_by uuid references public.sf_members(id) on delete set null, pinned_at timestamptz, pinned_by uuid references public.sf_members(id) on delete set null,
 created_at timestamptz not null default now(), unique(group_id,seq), unique(sender_id,client_key)
);
create index if not exists sf_chat_messages_sender on public.sf_chat_messages(sender_id,created_at desc);
create index if not exists sf_chat_messages_time on public.sf_chat_messages(created_at desc);
create index if not exists sf_chat_messages_reply on public.sf_chat_messages(reply_to) where reply_to is not null;
create index if not exists sf_chat_messages_pins on public.sf_chat_messages(group_id,pinned_at desc) where pinned_at is not null;
create index if not exists sf_chat_messages_resource on public.sf_chat_messages(resource_id) where resource_id is not null;
create index if not exists sf_chat_messages_mentions on public.sf_chat_messages using gin(mentions);
create table if not exists public.sf_chat_reactions(
 message_id uuid not null references public.sf_chat_messages(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, emoji text not null check(length(emoji) between 1 and 16 and emoji !~ '[a-zA-Z<>&"]'),
 created_at timestamptz not null default now(), primary key(message_id,emoji,member_id)
);
create table if not exists public.sf_chat_files(
 id uuid primary key default gen_random_uuid(), message_id uuid not null references public.sf_chat_messages(id) on delete cascade, group_id uuid not null references public.sf_chat_groups(id) on delete cascade,
 uploader_id uuid references public.sf_members(id) on delete set null, path text not null unique, filename text not null check(length(filename) between 1 and 200), mime text not null, size bigint not null check(size between 1 and 52428800),
 created_at timestamptz not null default now()
);
create index if not exists sf_chat_files_message on public.sf_chat_files(message_id);
create index if not exists sf_chat_files_group on public.sf_chat_files(group_id,created_at desc);
-- Faster text search where the extension is available. Search works without it too.
do $$ begin create extension if not exists pg_trgm; create index if not exists sf_chat_messages_text on public.sf_chat_messages using gin(body gin_trgm_ops); exception when others then raise notice 'Text index skipped: %',sqlerrm; end $$;

-- ───────────────────────── Resource hub ─────────────────────────
create table if not exists public.sf_resource_categories(key text primary key check(key ~ '^[a-z0-9_-]{1,60}$'), name text not null check(length(btrim(name)) between 1 and 60), position int not null default 100, archived_at timestamptz, created_at timestamptz not null default now());
insert into public.sf_resource_categories(key,name,position) values('announcement','Announcement',1),('policy','Company policy',2),('sop','SOP',3),('training','Training',4),('script','Sales script',5),('template','Template',6),('proposal','Proposal template',7),('presentation','Presentation',8),('pricing','Pricing',9),('meeting','Meeting material',10),('article','Knowledge article',11),('document','Document',12),('sheet','Spreadsheet',13),('media','Image or video',14),('tool','Internal tool',15),('attachment','Attachment',99) on conflict(key) do nothing;
update public.sf_resources set category='document' where category !~ '^[a-z0-9_-]{1,60}$';
insert into public.sf_resource_categories(key,name) select distinct category,category from public.sf_resources on conflict(key) do nothing;
alter table public.sf_resources add column if not exists status text not null default 'published';
alter table public.sf_resources add column if not exists featured boolean not null default false;
alter table public.sf_resources add column if not exists allow_download boolean not null default true;
alter table public.sf_resources add column if not exists keywords text not null default '';
alter table public.sf_resources add column if not exists published_at timestamptz;
alter table public.sf_resources drop constraint if exists sf_resources_status_check;
alter table public.sf_resources add constraint sf_resources_status_check check(status in ('draft','published'));
alter table public.sf_resources drop constraint if exists sf_resources_category_fkey;
alter table public.sf_resources add constraint sf_resources_category_fkey foreign key(category) references public.sf_resource_categories(key);
update public.sf_resources set published_at=created_at where published_at is null and status='published';
create index if not exists sf_resources_updated on public.sf_resources(updated_at desc) where archived_at is null;
create index if not exists sf_resources_category on public.sf_resources(category);
create index if not exists sf_resource_links_entity on public.sf_resource_links(entity,entity_id);
alter table public.sf_resource_versions add column if not exists url text;
alter table public.sf_resource_versions add column if not exists note text not null default '';
-- Used when a resource is shared with "chosen" people: whole roles, teams and chat groups.
create table if not exists public.sf_resource_access(resource_id uuid not null references public.sf_resources(id) on delete cascade, kind text not null check(kind in ('role','team','group')), value text not null check(length(value)<=60), primary key(resource_id,kind,value));
create table if not exists public.sf_resource_events(id bigint generated always as identity primary key, resource_id uuid not null references public.sf_resources(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, action text not null check(action in ('view','download','share')), created_at timestamptz not null default now());
create index if not exists sf_resource_events_resource on public.sf_resource_events(resource_id,created_at desc);
create index if not exists sf_resource_events_member on public.sf_resource_events(member_id,resource_id,action,created_at desc);

-- The one rule for who may see a resource. Page, search, chat cards and notifications all use it.
create or replace function public.sf_sees_resource(p_uid uuid,r public.sf_resources) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_members m where m.id=p_uid and m.status='active' and (m.role='admin' or r.owner_id=p_uid or (r.archived_at is null and r.status='published' and (r.access='team' or (r.access='selected' and (p_uid=any(r.shared_with)
  or exists(select 1 from public.sf_resource_access a where a.resource_id=r.id and ((a.kind='role' and a.value=m.role) or (a.kind='team' and a.value=m.team_id::text)
   or (a.kind='group' and exists(select 1 from public.sf_chat_members g where g.member_id=p_uid and g.group_id::text=a.value)))))))))) $$;
create or replace function public.sf_visible_resources(p_uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(r.id),'[]') from public.sf_resources r where public.sf_sees_resource(p_uid,r) $$;
-- Only published, non-private resources can be put in a chat. A lead attachment never can.
create or replace function public.sf_can_share(p_uid uuid,p_id uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_resources r where r.id=p_id and r.archived_at is null and r.status='published' and r.access<>'private' and public.sf_sees_resource(p_uid,r)) $$;
create or replace function public.sf_resource_card(p_id uuid,p_uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select case when p_id is null then null else coalesce((select jsonb_build_object('id',r.id,'title',r.title,'kind',r.kind,'category',c.name,'filename',v.filename,'url_host',case when r.kind='link' then substring(r.url from '^https?://([^/:?#]+)') end)
  from public.sf_resources r join public.sf_resource_categories c on c.key=r.category left join lateral (select filename from public.sf_resource_versions where resource_id=r.id order by version desc limit 1) v on true
  where r.id=p_id and r.archived_at is null and public.sf_sees_resource(p_uid,r)),'{"restricted":true}') end $$;
create or replace function public.sf_resource_log(p_uid uuid,p_id uuid,p_action text) returns void language sql security definer set search_path='' as $$
 insert into public.sf_resource_events(resource_id,member_id,action) select p_id,p_uid,p_action where not exists(select 1 from public.sf_resource_events where member_id=p_uid and resource_id=p_id and action=p_action and created_at>now()-interval '10 minutes') $$;
create or replace function public.sf_resource_report(p_days int) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(x order by x.views desc,x.title),'[]') from (select r.id,r.title,r.category,r.status,r.archived_at is not null archived,r.updated_at,
  count(e.id) filter(where e.action='view') views,count(e.id) filter(where e.action='download') downloads,count(e.id) filter(where e.action='share') shares,count(distinct e.member_id) people,max(e.created_at) last_at,
  (select count(*) from public.sf_resource_favorites f where f.resource_id=r.id) bookmarks
  from public.sf_resources r left join public.sf_resource_events e on e.resource_id=r.id and e.created_at>now()-make_interval(days=>p_days) where r.access<>'private' group by r.id) x $$;

-- ───────────────────────── Notifications and push ─────────────────────────
alter table public.sf_notifications add column if not exists group_id uuid references public.sf_chat_groups(id) on delete cascade;
alter table public.sf_notifications add column if not exists message_id uuid references public.sf_chat_messages(id) on delete cascade;
alter table public.sf_notifications add column if not exists resource_id uuid references public.sf_resources(id) on delete cascade;
alter table public.sf_notifications add column if not exists count int not null default 1;
create index if not exists sf_notifications_message on public.sf_notifications(message_id) where message_id is not null;
create index if not exists sf_notifications_group on public.sf_notifications(group_id,recipient_id) where group_id is not null;
create index if not exists sf_notifications_resource on public.sf_notifications(resource_id) where resource_id is not null;
create table if not exists public.sf_push_subscriptions(id uuid primary key default gen_random_uuid(), member_id uuid not null references public.sf_members(id) on delete cascade, endpoint text not null unique check(length(endpoint)<=1000 and endpoint like 'https://%'), p256dh text not null check(length(p256dh)<=200), auth text not null check(length(auth)<=100), device text not null default '', created_at timestamptz not null default now(), last_ok_at timestamptz);
create index if not exists sf_push_subscriptions_member on public.sf_push_subscriptions(member_id);
create table if not exists public.sf_push_queue(notification_id uuid primary key references public.sf_notifications(id) on delete cascade, attempts int not null default 0, next_at timestamptz not null default now(), created_at timestamptz not null default now());
create index if not exists sf_push_queue_due on public.sf_push_queue(next_at);

-- Live events go to one private channel per person, so someone removed from a group stops receiving it at once.
create or replace function public.sf_live(p_to uuid,p_event text,p_payload jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return; end if;
 execute 'select realtime.send($1,$2,$3,true)' using p_payload,p_event,'user:'||p_to;
exception when others then raise warning 'Live update skipped: %',sqlerrm;
end; $$;
create or replace function public.sf_notification_live() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.read_at is not null or (tg_op='UPDATE' and old.created_at=new.created_at) then return null; end if;
 perform public.sf_live(new.recipient_id,'notification',jsonb_build_object('n',jsonb_build_object('id',new.id,'recipient_id',new.recipient_id,'actor_id',new.actor_id,'lead_id',new.lead_id,'kind',new.kind,'detail',new.detail,'link',new.link,'read_at',null,'created_at',new.created_at,'group_id',new.group_id,'message_id',new.message_id,'resource_id',new.resource_id,'count',new.count)));
 if exists(select 1 from public.sf_push_subscriptions where member_id=new.recipient_id) and not public.sf_is_dnd(new.recipient_id) then
  insert into public.sf_push_queue(notification_id) values(new.id) on conflict(notification_id) do update set attempts=0,next_at=now(),created_at=now();
 end if;
 return null;
end; $$;
drop trigger if exists sf_notification_live on public.sf_notifications;
create trigger sf_notification_live after insert or update of created_at on public.sf_notifications for each row execute function public.sf_notification_live();
create or replace function public.sf_claim_push(p_limit int default 50) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 delete from public.sf_push_queue q using public.sf_notifications n where n.id=q.notification_id and (n.read_at is not null or q.attempts>=3 or q.created_at<now()-interval '6 hours');
 with due as (select notification_id from public.sf_push_queue where next_at<=now() order by next_at limit p_limit for update skip locked),
 up as (update public.sf_push_queue q set attempts=attempts+1,next_at=now()+interval '2 minutes' from due where q.notification_id=due.notification_id returning q.notification_id,q.created_at)
 select coalesce(jsonb_agg(jsonb_build_object('id',n.id,'queued_at',up.created_at,'kind',n.kind,'detail',n.detail,'link',n.link,'lead_id',n.lead_id,'group_id',n.group_id,'message_id',n.message_id,'count',n.count,'group',g.name,
  'subs',(select coalesce(jsonb_agg(jsonb_build_object('id',s.id,'endpoint',s.endpoint,'p256dh',s.p256dh,'auth',s.auth)),'[]') from public.sf_push_subscriptions s join public.sf_members m on m.id=s.member_id and m.status='active' where s.member_id=n.recipient_id))),'[]')
 into r from up join public.sf_notifications n on n.id=up.notification_id left join public.sf_chat_groups g on g.id=n.group_id;
 return r;
end; $$;
-- A newer message may have queued the same notification again while it was being sent; keep that one.
create or replace function public.sf_push_done(p_id uuid,p_queued timestamptz) returns void language sql security definer set search_path='' as $$ delete from public.sf_push_queue where notification_id=p_id and created_at=p_queued $$;

create or replace function public.sf_notify_item(p_to uuid,p_actor uuid,p_kind text,p_detail text,p_link text,p_key text,p_group uuid default null,p_message uuid default null,p_resource uuid default null) returns void language plpgsql security definer set search_path='' as $$
declare n public.sf_notifications; pr public.sf_preferences; m public.sf_members;
begin
 if p_to is null or p_to=p_actor then return; end if;
 select * into m from public.sf_members where id=p_to and status='active'; if not found then return; end if;
 select * into pr from public.sf_preferences where owner_id=p_to;
 if p_kind=any(coalesce(pr.muted_kinds,'{}')) or (p_kind='mention' and pr.notify_mentions is false) then return; end if;
 insert into public.sf_notifications as x(recipient_id,actor_id,kind,detail,link,dedupe_key,group_id,message_id,resource_id) values(p_to,p_actor,p_kind,left(p_detail,500),p_link,p_key,p_group,p_message,p_resource)
 on conflict(recipient_id,dedupe_key) do update set actor_id=excluded.actor_id,kind=excluded.kind,detail=excluded.detail,link=excluded.link,message_id=excluded.message_id,count=case when x.read_at is null then x.count+1 else 1 end,read_at=null,created_at=clock_timestamp()
 returning * into n;
 if pr.email_notifications and p_kind in ('mention','announcement','group_invite') then
  insert into public.sf_outbox(notification_id,recipient,subject,body) values(n.id,m.email,'SheetFlow: '||left(regexp_replace(p_detail,'\s+',' ','g'),120),p_detail) on conflict(notification_id) do nothing;
 end if;
end; $$;

-- ───────────────────────── Database-level guards ─────────────────────────
-- These run for every writer, including the API server, so no request can get past the text-only rule.
create or replace function public.sf_chat_guard() returns trigger language plpgsql security definer set search_path='' as $$
declare r text;
begin
 if tg_table_name='sf_chat_files' then
  select role into r from public.sf_members where id=new.uploader_id and status='active';
  if r is distinct from 'admin' then raise exception 'Only administrators can share files in chat' using errcode='SF403'; end if;
  if new.mime !~ '^(image/(png|jpeg|webp|gif)|video/(mp4|webm|quicktime)|application/(pdf|msword|vnd\.openxmlformats-officedocument\.(wordprocessingml\.document|spreadsheetml\.sheet|presentationml\.presentation)|vnd\.ms-(excel|powerpoint))|text/(plain|csv))$' then raise exception 'This file type is not allowed' using errcode='SF400'; end if;
  if not exists(select 1 from public.sf_chat_messages where id=new.message_id and group_id=new.group_id and sender_id=new.uploader_id) then raise exception 'The file does not belong to this message' using errcode='SF400'; end if;
  return new;
 end if;
 select role into r from public.sf_members where id=new.sender_id and status='active';
 if r is null or not exists(select 1 from public.sf_chat_members where group_id=new.group_id and member_id=new.sender_id) then raise exception 'You are not in this group' using errcode='SF404'; end if;
 if new.kind='announcement' and r<>'admin' then raise exception 'Only administrators can post announcements' using errcode='SF403'; end if;
 if new.resource_id is not null and not public.sf_can_share(new.sender_id,new.resource_id) then raise exception 'This resource cannot be shared' using errcode='SF404'; end if;
 if new.reply_to is not null and not exists(select 1 from public.sf_chat_messages where id=new.reply_to and group_id=new.group_id) then raise exception 'The message you replied to is not in this group' using errcode='SF400'; end if;
 return new;
end; $$;
drop trigger if exists sf_chat_files_guard on public.sf_chat_files;
create trigger sf_chat_files_guard before insert or update on public.sf_chat_files for each row execute function public.sf_chat_guard();
drop trigger if exists sf_chat_messages_guard on public.sf_chat_messages;
create trigger sf_chat_messages_guard before insert on public.sf_chat_messages for each row execute function public.sf_chat_guard();

-- Everyone active is in the default group. The administrator is in every group, and members can see that.
create or replace function public.sf_chat_enroll() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if new.status='active' then
  insert into public.sf_chat_members(group_id,member_id,last_read_seq,last_delivered_seq,notify) select g.id,new.id,g.last_seq,g.last_seq,public.sf_chat_settings()->>'default_notify' from public.sf_chat_groups g where g.is_default or new.role='admin' on conflict do nothing;
 end if; return null;
end; $$;
drop trigger if exists sf_chat_enroll on public.sf_members;
create trigger sf_chat_enroll after insert or update of status,role on public.sf_members for each row execute function public.sf_chat_enroll();
insert into public.sf_chat_groups(name,description,is_default) select 'General','Everyone in the workspace',true where not exists(select 1 from public.sf_chat_groups where is_default);
insert into public.sf_chat_members(group_id,member_id) select g.id,m.id from public.sf_chat_groups g join public.sf_members m on m.status='active' and (g.is_default or m.role='admin') on conflict do nothing;

-- ───────────────────────── Chat functions ─────────────────────────
create or replace function public.sf_in_group(p_uid uuid,p_group uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_chat_members c join public.sf_members m on m.id=c.member_id and m.status='active' where c.group_id=p_group and c.member_id=p_uid) $$;
create or replace function public.sf_chat_json(m public.sf_chat_messages,p_uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('id',m.id,'group_id',m.group_id,'seq',m.seq,'sender_id',m.sender_id,'kind',m.kind,'key',m.client_key,'body',m.body,'created_at',m.created_at,'edited_at',m.edited_at,'deleted',m.deleted_at is not null,'pinned_at',m.pinned_at,'mentions',to_jsonb(m.mentions),'everyone',m.everyone,
 'reply',(select jsonb_build_object('id',r.id,'seq',r.seq,'sender_id',r.sender_id,'body',left(r.body,160),'deleted',r.deleted_at is not null) from public.sf_chat_messages r where r.id=m.reply_to),
 'files',coalesce((select jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename,'mime',f.mime,'size',f.size) order by f.created_at,f.id) from public.sf_chat_files f where f.message_id=m.id),'[]'),
 'reactions',coalesce((select jsonb_agg(jsonb_build_object('emoji',x.emoji,'by',x.by) order by x.first,x.emoji) from (select emoji,jsonb_agg(member_id order by created_at) "by",min(created_at) "first" from public.sf_chat_reactions where message_id=m.id group by emoji) x),'[]'),
 'resource',public.sf_resource_card(m.resource_id,p_uid)) $$;
create or replace function public.sf_chat_publish(m public.sf_chat_messages,p_event text) returns void language plpgsql security definer set search_path='' as $$
declare u uuid; j jsonb;
begin
 for u in select c.member_id from public.sf_chat_members c join public.sf_members x on x.id=c.member_id and x.status='active' where c.group_id=m.group_id loop
  -- Resource names are resolved per person, so nobody receives the name of one they cannot open.
  if j is null or m.resource_id is not null then j:=public.sf_chat_json(m,u); end if;
  perform public.sf_live(u,p_event,jsonb_build_object('m',j));
 end loop;
end; $$;
create or replace function public.sf_chat_mentions(p_group uuid,p_body text) returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(distinct m.id),'{}') from regexp_matches(lower(p_body),'(?:^|[^a-z0-9._%+-])@([a-z0-9][a-z0-9._+-]*)','g') x(a) join public.sf_chat_members c on c.group_id=p_group join public.sf_members m on m.id=c.member_id and m.status='active' and lower(split_part(m.email,'@',1)) in (x.a[1],rtrim(x.a[1],'._+-')) $$;
create or replace function public.sf_chat_everyone(p_uid uuid,p_body text) returns boolean language plpgsql stable security definer set search_path='' as $$
begin
 if p_body !~* '(^|[^a-z0-9._%+-])@everyone([^a-z0-9_]|$)' then return false; end if;
 if not exists(select 1 from public.sf_members where id=p_uid and (role='admin' or public.sf_chat_settings()->'everyone_roles' ? role)) then raise exception 'You do not have permission to use @everyone' using errcode='SF403'; end if;
 return true;
end; $$;
create or replace function public.sf_chat_notify(m public.sf_chat_messages,p_only uuid[] default null) returns void language plpgsql security definer set search_path='' as $$
declare c record; who text; grp text; k text; said text; replied uuid;
begin
 select coalesce(nullif(name,''),email) into who from public.sf_members where id=m.sender_id; select name into grp from public.sf_chat_groups where id=m.group_id; select sender_id into replied from public.sf_chat_messages where id=m.reply_to;
 said:=left(regexp_replace(m.body,'\s+',' ','g'),160); if said='' then said:=case when m.resource_id is not null then 'shared a resource' else 'shared a file' end; end if;
 for c in select x.member_id,x.notify,coalesce(p.mentions_only,false) quiet from public.sf_chat_members x left join public.sf_preferences p on p.owner_id=x.member_id where x.group_id=m.group_id and x.member_id<>m.sender_id and x.notify<>'none' and (p_only is null or x.member_id=any(p_only)) loop
  k:=case when c.member_id=any(m.mentions) then 'mention' when c.member_id=replied then 'chat_reply' when m.kind='announcement' then 'announcement' when m.everyone then 'everyone' else 'chat_message' end;
  if k='chat_message' and (c.notify='mentions' or c.quiet) then continue; end if;
  -- Plain messages share one notification per group. Mentions, replies and announcements each get their own.
  perform public.sf_notify_item(c.member_id,m.sender_id,k,case k when 'mention' then who||' mentioned you in '||grp when 'chat_reply' then who||' replied to you in '||grp when 'announcement' then 'Announcement in '||grp when 'everyone' then who||' notified everyone in '||grp else who||' in '||grp end||': '||said,
   '#/chat?group='||m.group_id||'&message='||m.id,case when k='chat_message' then 'chat:'||m.group_id else 'message:'||m.id end,m.group_id,m.id,null);
 end loop;
end; $$;
create or replace function public.sf_chat_send(p_uid uuid,p_group uuid,p_key uuid,p_body text,p_reply uuid default null,p_resource uuid default null,p_kind text default 'text',p_files jsonb default '[]') returns jsonb language plpgsql security definer set search_path='' as $$
declare g public.sf_chat_groups; m public.sf_chat_messages; f jsonb;
begin
 if not public.sf_in_group(p_uid,p_group) then raise exception 'Group not found' using errcode='SF404'; end if;
 -- One message at a time per group keeps the numbering free of gaps, which is what lets a client notice a missed one.
 select * into g from public.sf_chat_groups where id=p_group for update;
 select * into m from public.sf_chat_messages where sender_id=p_uid and client_key=p_key; if found then return public.sf_chat_json(m,p_uid); end if;
 if g.archived_at is not null then raise exception 'This group is archived' using errcode='SF409'; end if;
 if (select count(*) from public.sf_chat_messages where sender_id=p_uid and created_at>now()-interval '10 seconds')>=12 or (select count(*) from public.sf_chat_messages where sender_id=p_uid and created_at>now()-interval '1 minute')>=40 then raise exception 'You are sending messages too fast. Wait a few seconds.' using errcode='SF429'; end if;
 if btrim(coalesce(p_body,''))='' and p_resource is null and jsonb_array_length(p_files)=0 then raise exception 'Write a message first' using errcode='SF400'; end if;
 if jsonb_array_length(p_files)>0 and not exists(select 1 from public.sf_members where id=p_uid and role='admin') then raise exception 'Only administrators can share files in chat' using errcode='SF403'; end if;
 insert into public.sf_chat_messages(group_id,seq,sender_id,kind,body,reply_to,resource_id,mentions,everyone,client_key) values(p_group,g.last_seq+1,p_uid,p_kind,btrim(coalesce(p_body,'')),p_reply,p_resource,public.sf_chat_mentions(p_group,p_body),public.sf_chat_everyone(p_uid,p_body),p_key) returning * into m;
 for f in select * from jsonb_array_elements(p_files) loop insert into public.sf_chat_files(message_id,group_id,uploader_id,path,filename,mime,size) values(m.id,p_group,p_uid,f->>'path',f->>'filename',f->>'mime',(f->>'size')::bigint); end loop;
 update public.sf_chat_groups set last_seq=m.seq,last_at=m.created_at where id=p_group;
 update public.sf_chat_members set last_read_seq=m.seq,last_delivered_seq=m.seq,last_read_at=now() where group_id=p_group and member_id=p_uid;
 if p_resource is not null then perform public.sf_resource_log(p_uid,p_resource,'share'); end if;
 perform public.sf_chat_publish(m,'message'); perform public.sf_chat_notify(m);
 return public.sf_chat_json(m,p_uid);
end; $$;
-- Shared checks for edit, delete, react and pin.
create or replace function public.sf_chat_open(p_uid uuid,p_id uuid) returns public.sf_chat_messages language plpgsql security definer set search_path='' as $$
declare m public.sf_chat_messages;
begin
 select * into m from public.sf_chat_messages where id=p_id for update;
 if m.id is null or not public.sf_in_group(p_uid,m.group_id) then raise exception 'Message not found' using errcode='SF404'; end if;
 if m.deleted_at is not null then raise exception 'This message was deleted' using errcode='SF409'; end if;
 if exists(select 1 from public.sf_chat_groups where id=m.group_id and archived_at is not null) then raise exception 'This group is archived' using errcode='SF409'; end if;
 return m;
end; $$;
create or replace function public.sf_chat_edit(p_uid uuid,p_id uuid,p_body text) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.sf_chat_messages; old uuid[]; ev boolean; was boolean;
begin
 m:=public.sf_chat_open(p_uid,p_id); if m.sender_id is distinct from p_uid then raise exception 'You can edit only your own messages' using errcode='SF403'; end if;
 if btrim(coalesce(p_body,''))='' and m.resource_id is null and not exists(select 1 from public.sf_chat_files where message_id=m.id) then raise exception 'Write a message first' using errcode='SF400'; end if;
 old:=m.mentions; was:=m.everyone; ev:=public.sf_chat_everyone(p_uid,p_body);
 update public.sf_chat_messages set body=btrim(coalesce(p_body,'')),mentions=public.sf_chat_mentions(m.group_id,p_body),everyone=ev,edited_at=now() where id=m.id returning * into m;
 update public.sf_notifications set detail=split_part(detail,': ',1)||': '||left(regexp_replace(m.body,'\s+',' ','g'),160) where message_id=m.id;
 perform public.sf_chat_publish(m,'message_update');
 if ev and not was then perform public.sf_chat_notify(m); else perform public.sf_chat_notify(m,array(select unnest(m.mentions) except select unnest(old))); end if;
 return public.sf_chat_json(m,p_uid);
end; $$;
create or replace function public.sf_chat_delete(p_uid uuid,p_id uuid) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.sf_chat_messages; paths jsonb; boss boolean; who text;
begin
 m:=public.sf_chat_open(p_uid,p_id); boss:=exists(select 1 from public.sf_members where id=p_uid and role='admin');
 if m.sender_id is distinct from p_uid and not boss then raise exception 'You can delete only your own messages' using errcode='SF403'; end if;
 with d as (delete from public.sf_chat_files where message_id=m.id returning path) select coalesce(jsonb_agg(path),'[]') into paths from d;
 delete from public.sf_chat_reactions where message_id=m.id; delete from public.sf_notifications where message_id=m.id;
 update public.sf_chat_messages set body='',resource_id=null,mentions='{}',everyone=false,pinned_at=null,pinned_by=null,deleted_at=now(),deleted_by=p_uid where id=m.id returning * into m;
 if m.sender_id is distinct from p_uid then select coalesce(nullif(name,''),email) into who from public.sf_members where id=m.sender_id;
  insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,'delete','chat',m.id,'Deleted a message by '||coalesce(who,'a former member')||' in '||(select name from public.sf_chat_groups where id=m.group_id)); end if;
 perform public.sf_chat_publish(m,'message_update'); return jsonb_build_object('message',public.sf_chat_json(m,p_uid),'paths',paths);
end; $$;
create or replace function public.sf_chat_remove_file(p_uid uuid,p_id uuid) returns text language plpgsql security definer set search_path='' as $$
declare f public.sf_chat_files; m public.sf_chat_messages;
begin
 if not exists(select 1 from public.sf_members where id=p_uid and role='admin' and status='active') then raise exception 'Admin access required' using errcode='SF403'; end if;
 delete from public.sf_chat_files where id=p_id returning * into f; if f.id is null then raise exception 'File not found' using errcode='SF404'; end if;
 insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,'delete file','chat',f.message_id,'Removed '||f.filename);
 select * into m from public.sf_chat_messages where id=f.message_id;
 if m.body='' and m.resource_id is null and not exists(select 1 from public.sf_chat_files where message_id=m.id) then
  delete from public.sf_chat_reactions where message_id=m.id; delete from public.sf_notifications where message_id=m.id;
  update public.sf_chat_messages set deleted_at=now(),deleted_by=p_uid,pinned_at=null,pinned_by=null where id=m.id returning * into m;
 end if;
 perform public.sf_chat_publish(m,'message_update'); return f.path;
end; $$;
create or replace function public.sf_chat_react(p_uid uuid,p_id uuid,p_emoji text,p_on boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.sf_chat_messages;
begin
 m:=public.sf_chat_open(p_uid,p_id);
 if p_on then
  if not exists(select 1 from public.sf_chat_reactions where message_id=m.id and emoji=p_emoji) and (select count(distinct emoji) from public.sf_chat_reactions where message_id=m.id)>=20 then raise exception 'This message has enough different reactions' using errcode='SF409'; end if;
  insert into public.sf_chat_reactions(message_id,member_id,emoji) values(m.id,p_uid,p_emoji) on conflict do nothing;
 else delete from public.sf_chat_reactions where message_id=m.id and member_id=p_uid and emoji=p_emoji; end if;
 perform public.sf_chat_publish(m,'message_update'); return public.sf_chat_json(m,p_uid);
end; $$;
create or replace function public.sf_chat_pin(p_uid uuid,p_id uuid,p_on boolean) returns jsonb language plpgsql security definer set search_path='' as $$
declare m public.sf_chat_messages; grp text; u uuid;
begin
 if not exists(select 1 from public.sf_members where id=p_uid and role='admin' and status='active') then raise exception 'Only administrators can pin messages' using errcode='SF403'; end if;
 m:=public.sf_chat_open(p_uid,p_id); if (m.pinned_at is not null)=p_on then return public.sf_chat_json(m,p_uid); end if;
 if p_on and (select count(*) from public.sf_chat_messages where group_id=m.group_id and pinned_at is not null)>=50 then raise exception 'Unpin an older message first. A group can have 50.' using errcode='SF409'; end if;
 update public.sf_chat_messages set pinned_at=case when p_on then now() end,pinned_by=case when p_on then p_uid end where id=m.id returning * into m; select name into grp from public.sf_chat_groups where id=m.group_id;
 insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,case when p_on then 'pin' else 'unpin' end,'chat',m.id,case when p_on then 'Pinned' else 'Unpinned' end||' a message in '||grp);
 perform public.sf_chat_publish(m,'message_update');
 if p_on and (public.sf_chat_settings()->>'notify_pins')::boolean then
  for u in select c.member_id from public.sf_chat_members c left join public.sf_preferences p on p.owner_id=c.member_id where c.group_id=m.group_id and c.notify='all' and not coalesce(p.mentions_only,false) loop
   perform public.sf_notify_item(u,p_uid,'pin','Pinned in '||grp||': '||coalesce(nullif(left(regexp_replace(m.body,'\s+',' ','g'),160),''),'a shared item'),'#/chat?group='||m.group_id||'&message='||m.id,'pin:'||m.id,m.group_id,m.id,null);
  end loop;
 end if;
 return public.sf_chat_json(m,p_uid);
end; $$;
create or replace function public.sf_chat_read(p_uid uuid,p_group uuid,p_read bigint,p_delivered bigint) returns jsonb language plpgsql security definer set search_path='' as $$
declare a public.sf_chat_members; b public.sf_chat_members; u uuid; top bigint;
begin
 if not public.sf_in_group(p_uid,p_group) then raise exception 'Group not found' using errcode='SF404'; end if;
 select last_seq into top from public.sf_chat_groups where id=p_group; select * into a from public.sf_chat_members where group_id=p_group and member_id=p_uid for update;
 update public.sf_chat_members set last_read_seq=greatest(last_read_seq,least(p_read,top)),last_delivered_seq=greatest(last_delivered_seq,least(greatest(p_read,p_delivered),top)),last_read_at=case when least(p_read,top)>last_read_seq then now() else last_read_at end where group_id=p_group and member_id=p_uid returning * into b;
 if p_read>0 then update public.sf_notifications n set read_at=now() where n.recipient_id=p_uid and n.group_id=p_group and n.read_at is null and (n.message_id is null or exists(select 1 from public.sf_chat_messages m where m.id=n.message_id and m.seq<=b.last_read_seq)); end if;
 -- Live ticks only in groups small enough for "who has seen this" to mean something.
 if (a.last_read_seq,a.last_delivered_seq) is distinct from (b.last_read_seq,b.last_delivered_seq) then
  for u in select c.member_id from public.sf_chat_members c join public.sf_members x on x.id=c.member_id and x.status='active' where c.group_id=p_group and (select count(*) from public.sf_chat_members where group_id=p_group)<=100 loop
   perform public.sf_live(u,'read',jsonb_build_object('group_id',p_group,'member_id',p_uid,'read',b.last_read_seq,'delivered',b.last_delivered_seq)); end loop;
 end if;
 return jsonb_build_object('read',b.last_read_seq,'delivered',b.last_delivered_seq);
end; $$;
create or replace function public.sf_chat_home(p_uid uuid) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('settings',public.sf_chat_settings(),'dnd',public.sf_is_dnd(p_uid),'groups',coalesce((select jsonb_agg(x order by x.is_default desc,x.last_at desc nulls last,x.name) from (
  select g.id,g.name,g.description,g.is_default,g.archived_at,g.last_seq,g.last_at,c.notify,c.last_read_seq,(select count(*) from public.sf_chat_members z join public.sf_members y on y.id=z.member_id and y.status='active' where z.group_id=g.id) members,
   (select count(*) from (select 1 from public.sf_chat_messages m where m.group_id=g.id and m.seq>c.last_read_seq and m.sender_id is distinct from p_uid and m.deleted_at is null limit 100) q) unread,
   (select count(*) from (select 1 from public.sf_chat_messages m where m.group_id=g.id and m.seq>c.last_read_seq and m.sender_id is distinct from p_uid and m.deleted_at is null and (m.everyone or p_uid=any(m.mentions)) limit 100) q) mentions,
   (select jsonb_build_object('seq',m.seq,'sender_id',m.sender_id,'body',left(m.body,120),'deleted',m.deleted_at is not null,'extra',case when m.resource_id is not null then 'resource' when exists(select 1 from public.sf_chat_files f where f.message_id=m.id) then 'file' end) from public.sf_chat_messages m where m.group_id=g.id order by m.seq desc limit 1) "last"
  from public.sf_chat_members c join public.sf_chat_groups g on g.id=c.group_id where c.member_id=p_uid and exists(select 1 from public.sf_members where id=p_uid and status='active')) x),'[]')) $$;
create or replace function public.sf_chat_page(p_uid uuid,p_group uuid,p_before bigint default null,p_after bigint default null,p_around bigint default null,p_limit int default 40) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare lim int:=greatest(1,least(coalesce(p_limit,40),100)); lo bigint; hi bigint; r jsonb; a bigint; b bigint;
begin
 if not public.sf_in_group(p_uid,p_group) then raise exception 'Group not found' using errcode='SF404'; end if;
 if p_after is not null then select max(seq) into hi from (select seq from public.sf_chat_messages where group_id=p_group and seq>p_after order by seq limit lim) x; lo:=p_after+1;
 else hi:=coalesce(p_before-1,p_around+lim/2,(select last_seq from public.sf_chat_groups where id=p_group)); select min(seq) into lo from (select seq from public.sf_chat_messages where group_id=p_group and seq<=hi order by seq desc limit lim) x; end if;
 select coalesce(jsonb_agg(public.sf_chat_json(m,p_uid) order by m.seq),'[]'),min(m.seq),max(m.seq) into r,a,b from public.sf_chat_messages m where m.group_id=p_group and m.seq between lo and hi;
 return jsonb_build_object('messages',r,'older',exists(select 1 from public.sf_chat_messages where group_id=p_group and seq<a),'newer',exists(select 1 from public.sf_chat_messages where group_id=p_group and seq>b));
end; $$;
create or replace function public.sf_chat_group(p_uid uuid,p_group uuid) returns jsonb language plpgsql stable security definer set search_path='' as $$
begin
 if not public.sf_in_group(p_uid,p_group) then raise exception 'Group not found' using errcode='SF404'; end if;
 return jsonb_build_object(
  'members',(select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'read',c.last_read_seq,'delivered',c.last_delivered_seq,'last_seen',(select max(d.last_seen) from public.sf_devices d where d.owner_id=m.id)) order by m.name),'[]') from public.sf_chat_members c join public.sf_members m on m.id=c.member_id and m.status='active' where c.group_id=p_group),
  'pins',(select coalesce(jsonb_agg(public.sf_chat_json(m,p_uid) order by m.pinned_at desc),'[]') from public.sf_chat_messages m where m.group_id=p_group and m.pinned_at is not null),
  'resources',(select coalesce(jsonb_agg(x.card order by x.at desc),'[]') from (select public.sf_resource_card(m.resource_id,p_uid) card,max(m.created_at) at from public.sf_chat_messages m where m.group_id=p_group and m.resource_id is not null group by m.resource_id order by 2 desc limit 30) x where not x.card ? 'restricted'),
  'files',(select coalesce(jsonb_agg(jsonb_build_object('id',f.id,'filename',f.filename,'mime',f.mime,'size',f.size,'created_at',f.created_at) order by f.created_at desc),'[]') from (select * from public.sf_chat_files where group_id=p_group order by created_at desc limit 30) f));
end; $$;
create or replace function public.sf_chat_search(p_uid uuid,p_q text,p_group uuid default null,p_member uuid default null,p_from timestamptz default null,p_to timestamptz default null,p_before timestamptz default null) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(public.sf_chat_json(m,p_uid) order by m.created_at desc),'[]') from (select m.* from public.sf_chat_messages m where m.group_id in (select c.group_id from public.sf_chat_members c join public.sf_members x on x.id=c.member_id and x.status='active' where c.member_id=p_uid) and m.deleted_at is null
  and (p_group is null or m.group_id=p_group) and (p_member is null or m.sender_id=p_member) and (p_from is null or m.created_at>=p_from) and (p_to is null or m.created_at<p_to) and (p_before is null or m.created_at<p_before)
  and (coalesce(p_q,'')='' or m.body ilike '%'||replace(replace(replace(p_q,'\','\\'),'%','\%'),'_','\_')||'%') order by m.created_at desc limit 30) m $$;

-- ───────────────────────── Group administration ─────────────────────────
create or replace function public.sf_need_admin(p_uid uuid) returns void language plpgsql stable security definer set search_path='' as $$
begin if not exists(select 1 from public.sf_members where id=p_uid and role='admin' and status='active') then raise exception 'Admin access required' using errcode='SF403'; end if; end; $$;
create or replace function public.sf_chat_ping(p_group uuid) returns void language plpgsql security definer set search_path='' as $$
declare u uuid; begin for u in select member_id from public.sf_chat_members where group_id=p_group loop perform public.sf_live(u,'groups','{"changed":true}'); end loop; end; $$;
create or replace function public.sf_chat_set_members(p_uid uuid,p_group uuid,p_add uuid[],p_remove uuid[]) returns void language plpgsql security definer set search_path='' as $$
declare g public.sf_chat_groups; u uuid; who text;
begin
 perform public.sf_need_admin(p_uid); select * into g from public.sf_chat_groups where id=p_group for update; if g.id is null then raise exception 'Group not found' using errcode='SF404'; end if;
 if cardinality(p_remove)>0 and g.is_default then raise exception 'Everyone stays in the default group' using errcode='SF409'; end if;
 if exists(select 1 from public.sf_members where id=any(p_remove) and role='admin') then raise exception 'The administrator stays in every group' using errcode='SF409'; end if;
 foreach u in array p_add loop
  select coalesce(nullif(name,''),email) into who from public.sf_members where id=u and status='active'; if not found then raise exception 'Choose an active team member' using errcode='SF400'; end if;
  insert into public.sf_chat_members(group_id,member_id,added_by,last_read_seq,last_delivered_seq,notify) values(p_group,u,p_uid,g.last_seq,g.last_seq,public.sf_chat_settings()->>'default_notify') on conflict do nothing;
  if found then insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,'add member','chat',p_group,who||' added to '||g.name); perform public.sf_notify_item(u,p_uid,'group_invite','You were added to the group '||g.name,'#/chat?group='||p_group,'invite:'||p_group,p_group,null,null); end if;
 end loop;
 foreach u in array p_remove loop
  delete from public.sf_chat_members where group_id=p_group and member_id=u;
  if found then delete from public.sf_notifications where recipient_id=u and group_id=p_group; insert into public.sf_audit(actor_id,action,entity,entity_id,summary) select p_uid,'remove member','chat',p_group,coalesce(nullif(name,''),email)||' removed from '||g.name from public.sf_members where id=u; perform public.sf_live(u,'groups',jsonb_build_object('removed',p_group)); end if;
 end loop;
 perform public.sf_chat_ping(p_group);
end; $$;
create or replace function public.sf_chat_save_group(p_uid uuid,p_id uuid,p_name text,p_description text,p_archived boolean default null) returns uuid language plpgsql security definer set search_path='' as $$
declare g public.sf_chat_groups; v uuid:=p_id;
begin
 perform public.sf_need_admin(p_uid);
 if v is null then insert into public.sf_chat_groups(name,description,created_by) values(btrim(p_name),btrim(p_description),p_uid) returning id into v;
  insert into public.sf_chat_members(group_id,member_id,added_by) select v,id,p_uid from public.sf_members where role='admin' and status='active' on conflict do nothing;
  insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,'create','chat',v,'Group '||btrim(p_name)||' created');
 else
  select * into g from public.sf_chat_groups where id=v for update; if g.id is null then raise exception 'Group not found' using errcode='SF404'; end if;
  if p_archived and g.is_default then raise exception 'The default group cannot be archived' using errcode='SF409'; end if;
  update public.sf_chat_groups set name=coalesce(btrim(p_name),name),description=coalesce(btrim(p_description),description),archived_at=case when p_archived is null then archived_at when p_archived then coalesce(archived_at,now()) end where id=v;
  insert into public.sf_audit(actor_id,action,entity,entity_id,summary) values(p_uid,case when p_archived then 'archive' when p_archived is false then 'restore' else 'update' end,'chat',v,'Group '||coalesce(btrim(p_name),g.name));
 end if;
 perform public.sf_chat_ping(v); return v;
exception when unique_violation then raise exception 'A group with this name already exists' using errcode='SF409';
end; $$;

-- ───────────────────────── Resource notifications ─────────────────────────
-- Tells people who may open the resource, and withdraws notifications from people who no longer may.
create or replace function public.sf_resource_announce(p_uid uuid,p_id uuid,p_event text) returns void language plpgsql security definer set search_path='' as $$
declare r public.sf_resources; u uuid; k text; s jsonb:=public.sf_chat_settings(); label text;
begin
 select * into r from public.sf_resources where id=p_id; if r.id is null then return; end if;
 delete from public.sf_notifications n where n.resource_id=p_id and not public.sf_sees_resource(n.recipient_id,r);
 if p_event is null or r.status<>'published' or r.archived_at is not null or r.access='private' then return; end if;
 k:=case when r.category='announcement' then 'announcement' else 'resource_'||p_event end;
 if k<>'announcement' and not coalesce((s->>('notify_'||k))::boolean,true) then return; end if;
 label:=case when k='announcement' then 'Announcement: ' when p_event='new' then 'New resource: ' else 'Updated resource: ' end;
 for u in select m.id from public.sf_members m where m.status='active' and public.sf_sees_resource(m.id,r) loop perform public.sf_notify_item(u,p_uid,k,label||r.title,'#/resources?resource='||r.id,'resource:'||r.id,null,null,r.id); end loop;
end; $$;

-- Search now follows the same visibility rule as the Resources page.
create or replace function public.sf_search(p_uid uuid,p_q text) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare q text:='%'||replace(replace(replace(left(btrim(p_q),80),'\','\\'),'%','\%'),'_','\_')||'%'; scope uuid[]:=public.sf_scope(p_uid);
begin
 if cardinality(scope)=0 then return '[]'; end if;
 return (select coalesce(jsonb_agg(z),'[]') from (
  (select 'lead' type,(r->>'id')::uuid id,coalesce(nullif(r->>'name',''),r->>'email',r->>'phone') title,concat_ws(' · ',nullif(r->>'company',''),nullif(r->>'phone','')) subtitle,'#/leads?lead='||(r->>'id') link from jsonb_array_elements(public.sf_query(p_uid,'leads',jsonb_build_object('search',p_q,'limit',6))->'rows') r)
  union all (select 'deal',(r->>'id')::uuid,r->>'title',(r->>'pipeline_name')||' · '||(r->>'stage_name'),'#/pipelines?pipeline='||(r->>'pipeline_id')||'&lead='||(r->>'lead_id') from jsonb_array_elements(public.sf_query(p_uid,'deals',jsonb_build_object('search',p_q,'limit',5))->'rows') r)
  union all (select 'company',c.id,c.name,c.industry,'#/companies?company='||c.id from public.sf_companies c where c.name ilike q and exists(select 1 from public.sf_leads l where l.company_id=c.id and (l.owner_id=any(scope) or l.id in (select public.sf_shared_leads(p_uid)))) limit 5)
  union all (select 'meeting',m.id,m.title,to_char(m.starts_at at time zone m.time_zone,'DD Mon, HH12:MI AM'),'#/meetings' from public.sf_meetings m where (m.title ilike q or m.company ilike q or m.client_name ilike q) and (m.organizer_id=any(scope) or m.attendee_id=any(scope)) order by m.starts_at desc limit 5)
  union all (select 'task',t.id,t.title,t.status,'#/tasks' from public.sf_tasks t where t.title ilike q and (t.assignee_id=any(scope) or t.created_by=p_uid) order by t.created_at desc limit 5)
  union all (select 'resource',r.id,r.title,r.category,'#/resources?resource='||r.id from public.sf_resources r where r.archived_at is null and (r.title ilike q or r.description ilike q or r.keywords ilike q) and public.sf_sees_resource(p_uid,r) limit 5)
 ) z);
end; $$;

-- ───────────────────────── Live channels ─────────────────────────
create or replace function public.sf_my_typing(p_topic text) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_chat_members c join public.sf_members m on m.id=c.member_id and m.status='active' where c.member_id=auth.uid() and p_topic='typing:'||c.group_id) $$;
-- user:<id>      private feed, only its owner can listen and only the database can send
-- team           who is online
-- typing:<group> typing indicators, group members only
-- If this project does not allow it, chat still works and refreshes by itself every few seconds (live_ready = false below).
do $$ begin if to_regclass('realtime.messages') is not null then
 execute 'drop policy if exists sf_live_read on realtime.messages'; execute 'drop policy if exists sf_live_send on realtime.messages';
 execute $p$create policy sf_live_read on realtime.messages for select to authenticated using((select public.sf_active()) and (
  (realtime.messages.extension='broadcast' and (select realtime.topic())='user:'||(select auth.uid())::text)
  or (realtime.messages.extension in ('broadcast','presence') and (select realtime.topic())='team')
  or (realtime.messages.extension='broadcast' and (select public.sf_my_typing((select realtime.topic()))))))$p$;
 execute $p$create policy sf_live_send on realtime.messages for insert to authenticated with check((select public.sf_active()) and (
  (realtime.messages.extension='presence' and (select realtime.topic())='team')
  or (realtime.messages.extension='broadcast' and (select public.sf_my_typing((select realtime.topic()))))))$p$;
end if; exception when others then raise warning 'Live channels were not set up: %',sqlerrm; end $$;

-- ───────────────────────── Access ─────────────────────────
-- Row-level security is on and browsers get no policy, so every read and write goes through the checked API.
do $$ declare t text; f record; begin
 foreach t in array array['sf_chat_groups','sf_chat_members','sf_chat_messages','sf_chat_reactions','sf_chat_files','sf_resource_categories','sf_resource_access','sf_resource_events','sf_push_subscriptions','sf_push_queue'] loop
  execute format('alter table public.%I enable row level security',t); execute format('revoke all on public.%I from public,anon,authenticated',t); execute format('grant all on public.%I to service_role',t); end loop;
 for f in select p.oid::regprocedure sig,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and (p.proname like 'sf\_chat\_%' or p.proname like 'sf\_resource\_%' or p.proname in ('sf_is_dnd','sf_sees_resource','sf_visible_resources','sf_can_share','sf_live','sf_notification_live','sf_claim_push','sf_push_done','sf_notify_item','sf_in_group','sf_need_admin','sf_search','sf_my_typing')) loop
  execute format('revoke all on function %s from public,anon,authenticated',f.sig); execute format('grant execute on function %s to service_role',f.sig);
  if f.proname='sf_my_typing' then execute format('grant execute on function %s to authenticated',f.sig); end if; end loop;
end $$;
do $$ declare kinds text[]:=array['application/pdf','image/png','image/jpeg','image/webp','image/gif','video/mp4','video/webm','video/quicktime','text/plain','text/csv','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation'];
begin if exists(select 1 from pg_namespace where nspname='storage') then
 insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('sheetflow-chat','sheetflow-chat',false,52428800,kinds) on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
 update storage.buckets set file_size_limit=52428800,allowed_mime_types=kinds where id='sheetflow-resources';
end if; end $$;
commit;
notify pgrst,'reload schema';

-- ═══════════════ 20261231_employee_access.sql ═══════════════
-- Access for each employee: pages, actions and whose work they can see. Everything is then set in Manage → Employees and access.
-- Run once, after 20261230_chat_resources_notifications.sql. Safe to run again. If an earlier file is ever run again, run this one again after it.
-- Nothing changes for anyone until an admin changes it: every switch starts at what the role already allows.
begin;
do $$ begin if to_regclass('public.sf_chat_messages') is null then raise exception 'Run 20261230_chat_resources_notifications.sql first, then this file.'; end if; end $$;

alter table public.sf_members add column if not exists access jsonb not null default '{}';
-- Set when an admin adds someone. Their account opens by itself at the first sign-in.
alter table public.sf_members add column if not exists approved_at timestamptz;

-- For switches that are on by default (the pages, add_leads, send_email). server/access.js holds the full list.
create or replace function public.sf_may(p_uid uuid,p_perm text) returns boolean language sql stable security definer set search_path='' as $$
 select coalesce((select m.role='admin' or coalesce((m.access->'perms'->>p_perm)::boolean,(w.role_perms->m.role->>p_perm)::boolean,true) from public.sf_members m left join public.sf_workspace w on w.id=1 where m.id=p_uid and m.status='active'),false) $$;
create or replace function public.sf_i_may(p_perm text) returns boolean language sql stable security definer set search_path='' as $$ select public.sf_may(auth.uid(),p_perm) $$;

-- Whose work a person sees: own, their team, everyone. Without a setting the role decides, as before.
create or replace function public.sf_scope(p_uid uuid) returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(m.id),'{}') from public.sf_members m join public.sf_members me on me.id=p_uid and me.status='active'
 where me.role='admin' or m.id=me.id or me.access->>'scope'='all'
  or (me.access->>'scope'='team' and m.team_id=me.team_id)
  or ((me.access->>'scope'='team' or (me.role='manager' and me.access->>'scope' is null)) and m.team_id in (select id from public.sf_teams where manager_id=me.id)) $$;

-- The browser adds leads directly, so this switch is also enforced here.
drop policy if exists sf_leads_may_add on public.sf_leads;
create policy sf_leads_may_add on public.sf_leads as restrictive for insert to authenticated with check((select public.sf_i_may('add_leads')));

-- Same rule as before, plus the Resources switch.
create or replace function public.sf_sees_resource(p_uid uuid,r public.sf_resources) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_members m where m.id=p_uid and m.status='active' and (m.role='admin' or r.owner_id=p_uid or (r.archived_at is null and r.status='published' and (r.access='team' or (r.access='selected' and (p_uid=any(r.shared_with)
  or exists(select 1 from public.sf_resource_access a where a.resource_id=r.id and ((a.kind='role' and a.value=m.role) or (a.kind='team' and a.value=m.team_id::text)
   or (a.kind='group' and exists(select 1 from public.sf_chat_members g where g.member_id=p_uid and g.group_id::text=a.value))))))) and public.sf_may(p_uid,'use_resources')))) $$;

-- With chat turned off, no messages, typing or chat notifications reach the person. Other notifications still do.
create or replace function public.sf_live(p_to uuid,p_event text,p_payload jsonb) returns void language plpgsql security definer set search_path='' as $$
begin
 if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is null then return; end if;
 if p_event<>'notification' and not public.sf_may(p_to,'use_chat') then return; end if;
 execute 'select realtime.send($1,$2,$3,true)' using p_payload,p_event,'user:'||p_to;
exception when others then raise warning 'Live update skipped: %',sqlerrm;
end; $$;
create or replace function public.sf_my_typing(p_topic text) returns boolean language sql stable security definer set search_path='' as $$
 select public.sf_may(auth.uid(),'use_chat') and exists(select 1 from public.sf_chat_members c join public.sf_members m on m.id=c.member_id and m.status='active' where c.member_id=auth.uid() and p_topic='typing:'||c.group_id) $$;
create or replace function public.sf_notify_item(p_to uuid,p_actor uuid,p_kind text,p_detail text,p_link text,p_key text,p_group uuid default null,p_message uuid default null,p_resource uuid default null) returns void language plpgsql security definer set search_path='' as $$
declare n public.sf_notifications; pr public.sf_preferences; m public.sf_members;
begin
 if p_to is null or p_to=p_actor then return; end if;
 select * into m from public.sf_members where id=p_to and status='active'; if not found then return; end if;
 if p_group is not null and not public.sf_may(p_to,'use_chat') then return; end if;
 select * into pr from public.sf_preferences where owner_id=p_to;
 if p_kind=any(coalesce(pr.muted_kinds,'{}')) or (p_kind='mention' and pr.notify_mentions is false) then return; end if;
 insert into public.sf_notifications as x(recipient_id,actor_id,kind,detail,link,dedupe_key,group_id,message_id,resource_id) values(p_to,p_actor,p_kind,left(p_detail,500),p_link,p_key,p_group,p_message,p_resource)
 on conflict(recipient_id,dedupe_key) do update set actor_id=excluded.actor_id,kind=excluded.kind,detail=excluded.detail,link=excluded.link,message_id=excluded.message_id,count=case when x.read_at is null then x.count+1 else 1 end,read_at=null,created_at=clock_timestamp()
 returning * into n;
 if pr.email_notifications and p_kind in ('mention','announcement','group_invite') then
  insert into public.sf_outbox(notification_id,recipient,subject,body) values(n.id,m.email,'SheetFlow: '||left(regexp_replace(p_detail,'\s+',' ','g'),120),p_detail) on conflict(notification_id) do nothing;
 end if;
end; $$;

do $$ declare f record; begin
 for f in select p.oid::regprocedure sig,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('sf_may','sf_i_may','sf_scope','sf_sees_resource','sf_live','sf_my_typing','sf_notify_item') loop
  execute format('revoke all on function %s from public,anon,authenticated',f.sig); execute format('grant execute on function %s to service_role',f.sig);
  if f.proname in ('sf_i_may','sf_my_typing') then execute format('grant execute on function %s to authenticated',f.sig); end if; end loop;
end $$;
commit;
notify pgrst,'reload schema';

select to_regclass('public.sf_phone_calls') is not null as calls_ready, to_regclass('public.sf_chat_messages') is not null as chat_ready,
 exists(select 1 from pg_policies where schemaname='realtime' and policyname='sf_live_read') as live_ready, to_regprocedure('public.sf_may(uuid,text)') is not null as access_ready;
