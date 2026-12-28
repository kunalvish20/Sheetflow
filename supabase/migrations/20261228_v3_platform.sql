-- SheetFlow CRM v3. Run once in Supabase SQL Editor, after 20261226_bug_fixes.sql.
-- Additive and safe to re-run: no lead, note, follow-up, member or source is removed.
-- Rollback notes: docs/DATABASE.md
begin;

-- ───────────────────────── Workspace, teams, members ─────────────────────────
create table if not exists public.sf_workspace(
 id int primary key default 1 check(id=1),
 brand text not null default 'sheetflow' check(brand ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
 seat_limit int not null default 5 check(seat_limit between 1 and 500),
 role_perms jsonb not null default '{}',
 updated_at timestamptz not null default now()
);
insert into public.sf_workspace(id) values(1) on conflict do nothing;

create table if not exists public.sf_teams(
 id uuid primary key default gen_random_uuid(), name text not null unique check(length(name) between 1 and 80),
 manager_id uuid references public.sf_members(id) on delete set null, created_at timestamptz not null default now()
);
alter table public.sf_members add column if not exists team_id uuid references public.sf_teams(id) on delete set null;
alter table public.sf_members add column if not exists availability text not null default 'available';
alter table public.sf_members add column if not exists availability_note text not null default '';
alter table public.sf_members add column if not exists away_from timestamptz;
alter table public.sf_members add column if not exists away_until timestamptz;
alter table public.sf_members add column if not exists monthly_target numeric(14,2);
alter table public.sf_members drop constraint if exists sf_members_availability_check;
alter table public.sf_members add constraint sf_members_availability_check check(availability in ('available','busy','on_leave','unavailable','custom'));
alter table public.sf_members drop constraint if exists sf_members_role_check;
alter table public.sf_members add constraint sf_members_role_check check(role in ('admin','manager','sales','member'));

create or replace function public.sf_set_member(p_id uuid,p_role text,p_status text) returns void language plpgsql security definer set search_path='' as $$
declare seats int;
begin perform pg_advisory_xact_lock(817521);
if p_role not in ('sales','member','manager','admin') or p_status not in ('active','disabled','pending') then raise exception 'Invalid role/status';end if;
if exists(select 1 from public.sf_members where id=p_id and role='admin') then raise exception 'Admin account is protected'; end if;
if p_role='admin' and exists(select 1 from public.sf_members where role='admin') then raise exception 'Only one admin allowed'; end if;
select seat_limit into seats from public.sf_workspace where id=1;
if p_status='active' and (select count(*) from public.sf_members where status='active' and id<>p_id)>=coalesce(seats,5) then raise exception 'All % active seats are in use',coalesce(seats,5);end if;
update public.sf_members set role=p_role,status=p_status where id=p_id;
if not found then raise exception 'Member not found'; end if;
end; $$;

-- On leave right now? Used by assignment rules and the team page.
create or replace function public.sf_is_away(m public.sf_members) returns boolean language sql stable set search_path='' as $$
 select (m.availability in ('on_leave','unavailable') and coalesce(m.away_from,now())<=now() and coalesce(m.away_until,'infinity'::timestamptz)>now()) $$;

-- ───────────────────────── Normalised lead identity ─────────────────────────
create or replace function public.sf_phone_key(p text) returns text language sql immutable set search_path='' as $$
 with x as (select btrim(coalesce(p,'')) raw, regexp_replace(coalesce(p,''),'\D','','g') d)
 select case when length(d)<7 then null
  when raw like '+%' then d
  when d like '00%' then substr(d,3)
  when length(d)=10 then '91'||d
  when length(d)=11 and d like '0%' then '91'||right(d,10)
  else d end from x $$;
create or replace function public.sf_name_key(p text) returns text language sql immutable set search_path='' as $$
 select nullif(regexp_replace(lower(btrim(coalesce(p,''))),'\s+',' ','g'),'') $$;

create table if not exists public.sf_companies(
 id uuid primary key default gen_random_uuid(), name text not null, name_key text not null unique,
 website text not null default '', industry text not null default '', notes text not null default '',
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
alter table public.sf_leads add column if not exists phone_key text generated always as (public.sf_phone_key(phone)) stored;
alter table public.sf_leads add column if not exists email_key text generated always as (nullif(lower(btrim(email)),'')) stored;
alter table public.sf_leads add column if not exists company_id uuid references public.sf_companies(id) on delete set null;
alter table public.sf_leads add column if not exists archived_at timestamptz;
alter table public.sf_leads add column if not exists import_id uuid;
create index if not exists sf_leads_phone_key on public.sf_leads(phone_key);
create index if not exists sf_leads_email_key on public.sf_leads(email_key);
create index if not exists sf_leads_company on public.sf_leads(company_id);
create index if not exists sf_leads_live on public.sf_leads(owner_id,created_at desc) where archived_at is null;

create or replace function public.sf_link_company() returns trigger language plpgsql security definer set search_path='' as $$
declare k text:=public.sf_name_key(new.company);
begin
 if k is null then new.company_id:=null; return new; end if;
 insert into public.sf_companies(name,name_key) values(btrim(new.company),k) on conflict(name_key) do nothing;
 select id into new.company_id from public.sf_companies where name_key=k;
 return new;
end; $$;
drop trigger if exists sf_link_company_trigger on public.sf_leads;
create trigger sf_link_company_trigger before insert or update of company on public.sf_leads for each row execute function public.sf_link_company();
insert into public.sf_companies(name,name_key) select distinct on(public.sf_name_key(company)) btrim(company),public.sf_name_key(company) from public.sf_leads where public.sf_name_key(company) is not null order by public.sf_name_key(company),created_at on conflict do nothing;
update public.sf_leads l set company_id=c.id from public.sf_companies c where l.company_id is null and c.name_key=public.sf_name_key(l.company);

-- ───────────────────────── Lists and campaigns ─────────────────────────
create table if not exists public.sf_campaigns(
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 120), channel text not null default 'manual'
  check(channel in ('manual','google_ads','meta_ads','website','email','linkedin','referral','custom')),
 status text not null default 'planned' check(status in ('planned','active','paused','completed')),
 owner_id uuid not null references public.sf_members(id), start_on date, end_on date, cost numeric(14,2) check(cost is null or cost>=0),
 description text not null default '', archived_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 check(end_on is null or start_on is null or end_on>=start_on)
);
create table if not exists public.sf_campaign_leads(
 campaign_id uuid not null references public.sf_campaigns(id) on delete cascade, lead_id uuid not null references public.sf_leads(id) on delete cascade,
 added_by uuid references public.sf_members(id), created_at timestamptz not null default now(), primary key(campaign_id,lead_id)
);
create index if not exists sf_campaign_leads_lead on public.sf_campaign_leads(lead_id);
create table if not exists public.sf_lists(
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 120), description text not null default '',
 owner_id uuid not null references public.sf_members(id), campaign_id uuid references public.sf_campaigns(id) on delete set null,
 archived_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create unique index if not exists sf_lists_name on public.sf_lists(lower(name)) where archived_at is null;
create table if not exists public.sf_list_leads(
 list_id uuid not null references public.sf_lists(id) on delete cascade, lead_id uuid not null references public.sf_leads(id) on delete cascade,
 added_by uuid references public.sf_members(id), created_at timestamptz not null default now(), primary key(list_id,lead_id)
);
create index if not exists sf_list_leads_lead on public.sf_list_leads(lead_id);
create table if not exists public.sf_list_members(
 list_id uuid not null references public.sf_lists(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, primary key(list_id,member_id)
);
create index if not exists sf_list_members_member on public.sf_list_members(member_id);

-- ───────────────────────── Pipelines and deals ─────────────────────────
create table if not exists public.sf_pipelines(
 id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 80), description text not null default '',
 color text not null default '#2f6b4f' check(color ~ '^#[0-9a-fA-F]{6}$'), owner_id uuid references public.sf_members(id) on delete set null,
 is_default boolean not null default false, restricted boolean not null default false, target numeric(14,2),
 position int not null default 0, archived_at timestamptz, created_at timestamptz not null default now()
);
create unique index if not exists sf_pipelines_default on public.sf_pipelines(is_default) where is_default;
create table if not exists public.sf_pipeline_members(
 pipeline_id uuid not null references public.sf_pipelines(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, primary key(pipeline_id,member_id)
);
-- category links a stage to the lead status that existed before v3.
create table if not exists public.sf_stages(
 id uuid primary key default gen_random_uuid(), pipeline_id uuid not null references public.sf_pipelines(id) on delete cascade,
 name text not null check(length(name) between 1 and 60), color text not null default '#78877c' check(color ~ '^#[0-9a-fA-F]{6}$'),
 category text not null check(category in ('new','contacted','interested','qualified','follow_up','proposal','negotiation','won','lost')),
 probability int not null default 0 check(probability between 0 and 100), required_fields text[] not null default '{}',
 position int not null default 0, unique(pipeline_id,id)
);
create index if not exists sf_stages_pipeline on public.sf_stages(pipeline_id,position);
create table if not exists public.sf_deals(
 id uuid primary key default gen_random_uuid(), lead_id uuid not null references public.sf_leads(id) on delete cascade,
 pipeline_id uuid not null references public.sf_pipelines(id), stage_id uuid not null, owner_id uuid not null references public.sf_members(id),
 campaign_id uuid references public.sf_campaigns(id) on delete set null, title text not null default '', value numeric(14,2) check(value is null or value>=0),
 priority text not null default 'normal' check(priority in ('hot','warm','cold','high','normal')), tags text[] not null default '{}',
 expected_close date, custom jsonb not null default '{}', lost_reason text not null default '', is_primary boolean not null default false,
 stage_since timestamptz not null default now(), closed_at timestamptz, archived_at timestamptz,
 created_by uuid references public.sf_members(id), updated_by uuid references public.sf_members(id), version int not null default 1,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(pipeline_id,stage_id) references public.sf_stages(pipeline_id,id)
);
create unique index if not exists sf_deals_primary on public.sf_deals(lead_id) where is_primary;
create index if not exists sf_deals_lead on public.sf_deals(lead_id);
create index if not exists sf_deals_board on public.sf_deals(pipeline_id,stage_id,created_at desc) where archived_at is null;
create index if not exists sf_deals_owner on public.sf_deals(owner_id) where archived_at is null;
create table if not exists public.sf_deal_history(
 id bigint generated always as identity primary key, deal_id uuid not null references public.sf_deals(id) on delete cascade, actor_id uuid references public.sf_members(id),
 from_pipeline uuid, to_pipeline uuid, from_stage uuid, to_stage uuid, created_at timestamptz not null default now()
);
create index if not exists sf_deal_history_deal on public.sf_deal_history(deal_id,created_at);
create table if not exists public.sf_custom_fields(
 id uuid primary key default gen_random_uuid(), pipeline_id uuid not null references public.sf_pipelines(id) on delete cascade,
 key text not null check(key ~ '^[a-z][a-z0-9_]{0,39}$'), label text not null, type text not null default 'text' check(type in ('text','number','date','select','checkbox')),
 options text[] not null default '{}', position int not null default 0, unique(pipeline_id,key)
);

do $$ declare p uuid; begin
 if not exists(select 1 from public.sf_pipelines) then
  insert into public.sf_pipelines(name,description,is_default,position) values('General Sales','The default pipeline. New leads start here.',true,0) returning id into p;
  insert into public.sf_stages(pipeline_id,name,color,category,probability,position) values
   (p,'New lead','#5275b7','new',5,0),(p,'Contacted','#9b752f','contacted',10,1),(p,'Interested','#6f659f','interested',20,2),(p,'Qualified','#775db0','qualified',35,3),
   (p,'Follow-up required','#aa683e','follow_up',40,4),(p,'Proposal sent','#2c8d89','proposal',60,5),(p,'Negotiation','#5c79a0','negotiation',80,6),(p,'Won','#41845a','won',100,7),(p,'Lost','#ac6664','lost',0,8);
  insert into public.sf_pipelines(name,description,color,position) values('AI Sales','AI services and automation deals','#5b5bd6',1) returning id into p;
  insert into public.sf_stages(pipeline_id,name,color,category,probability,position) values
   (p,'New lead','#5275b7','new',5,0),(p,'Contacted','#9b752f','contacted',10,1),(p,'Qualified','#775db0','qualified',30,2),(p,'Meeting scheduled','#3f7cac','qualified',40,3),(p,'Meeting completed','#2c8d89','qualified',50,4),
   (p,'Proposal sent','#b0642f','proposal',65,5),(p,'Negotiation','#5c79a0','negotiation',80,6),(p,'Won','#41845a','won',100,7),(p,'Lost','#ac6664','lost',0,8);
  insert into public.sf_pipelines(name,description,color,position) values('B2B Sales','Business accounts and partnerships','#b0642f',2) returning id into p;
  insert into public.sf_stages(pipeline_id,name,color,category,probability,position) select p,s.name,s.color,s.category,s.probability,s.position from public.sf_stages s join public.sf_pipelines x on x.id=s.pipeline_id and x.name='AI Sales';
 end if;
end $$;

-- The person who made the change: signed-in user, or the actor passed by the API server.
create or replace function public.sf_actor(p_fallback uuid) returns uuid language sql stable set search_path='' as $$
 select coalesce(auth.uid(),nullif(current_setting('sf.actor',true),'')::uuid,p_fallback) $$;

create or replace function public.sf_deal_before() returns trigger language plpgsql security definer set search_path='' as $$
declare c text;
begin
 select category into c from public.sf_stages where id=new.stage_id;
 if tg_op='UPDATE' then
  new.updated_at=now(); new.version=old.version+1;
  if new.stage_id is distinct from old.stage_id then new.stage_since=now(); end if;
 end if;
 if c in ('won','lost') then new.closed_at=coalesce(new.closed_at,now()); else new.closed_at=null; end if;
 return new;
end; $$;
create or replace function public.sf_deal_after() returns trigger language plpgsql security definer set search_path='' as $$
declare c text; a uuid:=coalesce(new.updated_by,new.created_by,new.owner_id);
begin
 if tg_op='INSERT' then
  insert into public.sf_deal_history(deal_id,actor_id,to_pipeline,to_stage) values(new.id,a,new.pipeline_id,new.stage_id);
 elsif new.stage_id is distinct from old.stage_id or new.pipeline_id is distinct from old.pipeline_id then
  insert into public.sf_deal_history(deal_id,actor_id,from_pipeline,to_pipeline,from_stage,to_stage) values(new.id,a,old.pipeline_id,new.pipeline_id,old.stage_id,new.stage_id);
  if not new.is_primary or new.pipeline_id is distinct from old.pipeline_id then
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata) select a,new.lead_id,'deal',case when new.pipeline_id is distinct from old.pipeline_id then 'pipeline changed' else 'stage changed' end,
    coalesce(nullif(new.title,''),'Deal'),jsonb_build_object('before',p1.name||' / '||s1.name,'after',p2.name||' / '||s2.name)
    from public.sf_stages s1 join public.sf_pipelines p1 on p1.id=s1.pipeline_id,public.sf_stages s2 join public.sf_pipelines p2 on p2.id=s2.pipeline_id where s1.id=old.stage_id and s2.id=new.stage_id;
  end if;
 end if;
 if new.is_primary and (tg_op='INSERT' or new.stage_id is distinct from old.stage_id or new.value is distinct from old.value) then
  select category into c from public.sf_stages where id=new.stage_id;
  perform set_config('sf.actor',a::text,true);
  update public.sf_leads set stage=c,deal_value=new.value where id=new.lead_id and (stage,deal_value) is distinct from (c,new.value);
 end if;
 return new;
end; $$;
drop trigger if exists sf_deal_before_trigger on public.sf_deals;
create trigger sf_deal_before_trigger before insert or update on public.sf_deals for each row execute function public.sf_deal_before();
drop trigger if exists sf_deal_after_trigger on public.sf_deals;
create trigger sf_deal_after_trigger after insert or update on public.sf_deals for each row execute function public.sf_deal_after();

-- Adds one deal per pipeline request. The first deal of a lead mirrors the lead status.
create or replace function public.sf_add_deal(p_lead uuid,p_pipeline uuid,p_stage uuid,p_actor uuid,p_title text default '') returns uuid language plpgsql security definer set search_path='' as $$
declare l public.sf_leads; s uuid; d uuid; prim boolean; pl uuid:=p_pipeline;
begin
 select * into l from public.sf_leads where id=p_lead for update;
 if l.id is null then raise exception 'Lead not found'; end if;
 if pl is null then select id into pl from public.sf_pipelines where is_default; end if;
 prim:=not exists(select 1 from public.sf_deals where lead_id=p_lead and is_primary);
 s:=p_stage;
 if s is null and prim then select id into s from public.sf_stages where pipeline_id=pl and category=l.stage order by position limit 1; end if;
 if s is null then select id into s from public.sf_stages where pipeline_id=pl order by position limit 1; end if;
 if s is null then raise exception 'Pipeline has no stages'; end if;
 insert into public.sf_deals(lead_id,pipeline_id,stage_id,owner_id,title,value,priority,tags,is_primary,created_by,campaign_id)
 values(p_lead,pl,s,l.owner_id,coalesce(nullif(btrim(p_title),''),nullif(l.company,''),nullif(l.name,''),nullif(l.email,''),l.phone),case when prim then l.deal_value end,l.priority,l.tags,prim,p_actor,
  (select campaign_id from public.sf_campaign_leads where lead_id=p_lead order by created_at desc limit 1)) returning id into d;
 return d;
end; $$;

create or replace function public.sf_lead_deal_sync() returns trigger language plpgsql security definer set search_path='' as $$
declare d public.sf_deals; s uuid;
begin
 if tg_op='INSERT' then
  -- Raw imports stay out of the pipeline until someone adds them.
  if coalesce(current_setting('sf.skip_deal',true),'')<>'1' then perform public.sf_add_deal(new.id,null,null,public.sf_actor(new.owner_id)); end if;
  return new;
 end if;
 select * into d from public.sf_deals where lead_id=new.id and is_primary;
 if d.id is null then return new; end if;
 if new.stage is distinct from old.stage and (select category from public.sf_stages where id=d.stage_id) is distinct from new.stage then
  select id into s from public.sf_stages where pipeline_id=d.pipeline_id and category=new.stage order by position limit 1;
  if s is not null then update public.sf_deals set stage_id=s,updated_by=public.sf_actor(new.owner_id) where id=d.id; end if;
 end if;
 if new.deal_value is distinct from old.deal_value and d.value is distinct from new.deal_value then
  update public.sf_deals set value=new.deal_value,updated_by=public.sf_actor(new.owner_id) where id=d.id;
 end if;
 return new;
end; $$;
drop trigger if exists sf_lead_deal_trigger on public.sf_leads;
create trigger sf_lead_deal_trigger after insert or update of stage,deal_value on public.sf_leads for each row execute function public.sf_lead_deal_sync();

insert into public.sf_deals(lead_id,pipeline_id,stage_id,owner_id,title,value,priority,tags,is_primary,created_by,created_at,stage_since,closed_at)
select l.id,p.id,s.id,l.owner_id,coalesce(nullif(l.company,''),nullif(l.name,''),nullif(l.email,''),l.phone),l.deal_value,l.priority,l.tags,true,l.owner_id,l.created_at,l.updated_at,case when l.stage in ('won','lost') then l.updated_at end
from public.sf_leads l join public.sf_pipelines p on p.is_default join public.sf_stages s on s.pipeline_id=p.id and s.category=l.stage
where l.import_id is null and not exists(select 1 from public.sf_deals d where d.lead_id=l.id);

-- ───────────────────────── Meetings, tasks, delegation ─────────────────────────
create table if not exists public.sf_meetings(
 id uuid primary key default gen_random_uuid(), slug text not null unique check(slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'), title text not null check(length(title) between 1 and 200),
 lead_id uuid references public.sf_leads(id) on delete set null, deal_id uuid references public.sf_deals(id) on delete set null,
 company text not null default '', client_name text not null default '', organizer_id uuid not null references public.sf_members(id), attendee_id uuid not null references public.sf_members(id),
 starts_at timestamptz not null, ends_at timestamptz not null, time_zone text not null default 'Asia/Kolkata', description text not null default '', agenda text not null default '', notes text not null default '',
 guests jsonb not null default '[]', reminder_minutes int not null default 15 check(reminder_minutes between 0 and 10080),
 status text not null default 'scheduled' check(status in ('scheduled','completed','cancelled','no_show')),
 google_member_id uuid references public.sf_members(id), google_event_id text, google_calendar_id text, meet_url text,
 conference_status text not null default 'none' check(conference_status in ('none','pending','ready','failed','manual')), conference_error text not null default '',
 reminded_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), check(ends_at>starts_at)
);
create index if not exists sf_meetings_attendee on public.sf_meetings(attendee_id,starts_at);
create index if not exists sf_meetings_organizer on public.sf_meetings(organizer_id,starts_at);
create index if not exists sf_meetings_lead on public.sf_meetings(lead_id);
create table if not exists public.sf_tasks(
 id uuid primary key default gen_random_uuid(), title text not null check(length(title) between 1 and 200), description text not null default '',
 assignee_id uuid not null references public.sf_members(id), created_by uuid not null references public.sf_members(id),
 lead_id uuid references public.sf_leads(id) on delete cascade, deal_id uuid references public.sf_deals(id) on delete cascade, meeting_id uuid references public.sf_meetings(id) on delete cascade,
 priority text not null default 'normal' check(priority in ('low','normal','high','urgent')), due_at timestamptz,
 status text not null default 'open' check(status in ('open','in_progress','done','cancelled')),
 recurrence text not null default 'none' check(recurrence in ('none','daily','weekly','monthly')), series_id uuid,
 reminded_at timestamptz, completed_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index if not exists sf_tasks_assignee on public.sf_tasks(assignee_id,status,due_at);
create index if not exists sf_tasks_creator on public.sf_tasks(created_by,status);
create index if not exists sf_tasks_lead on public.sf_tasks(lead_id);
create table if not exists public.sf_delegations(
 id uuid primary key default gen_random_uuid(), kind text not null check(kind in ('lead','meeting','task','followup')), record_id uuid not null, title text not null default '',
 from_id uuid not null references public.sf_members(id), to_id uuid not null references public.sf_members(id), created_by uuid not null references public.sf_members(id),
 mode text not null default 'permanent' check(mode in ('temporary','permanent')), status text not null default 'pending' check(status in ('pending','accepted','rejected','ended')),
 note text not null default '', ends_at timestamptz, handover_id uuid, responded_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists sf_delegations_to on public.sf_delegations(to_id,status,created_at desc);
create index if not exists sf_delegations_from on public.sf_delegations(from_id,created_at desc);
create table if not exists public.sf_collaborators(
 lead_id uuid not null references public.sf_leads(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade,
 kind text not null default 'collaborator' check(kind in ('collaborator','delegate')), ends_at timestamptz, note text not null default '',
 added_by uuid references public.sf_members(id), created_at timestamptz not null default now(), primary key(lead_id,member_id,kind)
);
create index if not exists sf_collaborators_member on public.sf_collaborators(member_id);

-- ───────────────────────── Google accounts, imports, views, resources, logs ─────────────────────────
create table if not exists public.sf_google_accounts(
 member_id uuid primary key references public.sf_members(id) on delete cascade, email text not null default '', tokens text not null, scopes text[] not null default '{}',
 calendar_id text not null default 'primary', status text not null default 'connected' check(status in ('connected','reconnect')), last_error text not null default '',
 created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.sf_oauth_states(state_hash text primary key, member_id uuid not null references public.sf_members(id) on delete cascade, payload text not null, expires_at timestamptz not null);
create table if not exists public.sf_imports(
 id uuid primary key default gen_random_uuid(), idempotency_key text not null, created_by uuid not null references public.sf_members(id), source text not null, filename text not null default '',
 list_id uuid references public.sf_lists(id) on delete set null, campaign_id uuid references public.sf_campaigns(id) on delete set null, pipeline_id uuid references public.sf_pipelines(id) on delete set null,
 duplicate_mode text not null default 'skip' check(duplicate_mode in ('skip','merge','update','review','create')), match_company boolean not null default false,
 assign_mode text not null default 'me' check(assign_mode in ('me','round_robin','member')), assign_to uuid references public.sf_members(id),
 total int not null default 0, status text not null default 'running' check(status in ('running','completed','failed')), created_at timestamptz not null default now(), finished_at timestamptz,
 unique(created_by,idempotency_key)
);
create table if not exists public.sf_import_rows(
 import_id uuid not null references public.sf_imports(id) on delete cascade, row_no int not null,
 status text not null check(status in ('imported','updated','merged','skipped','invalid','review','failed')), reason text not null default '', lead_id uuid references public.sf_leads(id) on delete set null,
 data jsonb not null default '{}', primary key(import_id,row_no)
);
alter table public.sf_sources add column if not exists list_id uuid references public.sf_lists(id) on delete set null;
alter table public.sf_sources add column if not exists campaign_id uuid references public.sf_campaigns(id) on delete set null;
alter table public.sf_sources add column if not exists google_member_id uuid references public.sf_members(id) on delete set null;
alter table public.sf_sources add column if not exists dedupe boolean not null default false;
create table if not exists public.sf_sync_runs(
 id uuid primary key default gen_random_uuid(), source_id uuid not null references public.sf_sources(id) on delete cascade, summary jsonb not null default '{}', error text, created_at timestamptz not null default now()
);
create index if not exists sf_sync_runs_source on public.sf_sync_runs(source_id,created_at desc);
create table if not exists public.sf_views(
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references public.sf_members(id) on delete cascade, entity text not null check(entity in ('leads','deals')),
 pipeline_id uuid references public.sf_pipelines(id) on delete cascade, name text not null check(length(name) between 1 and 60), shared boolean not null default false,
 is_default boolean not null default false, config jsonb not null default '{}', created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.sf_folders(
 id uuid primary key default gen_random_uuid(), parent_id uuid references public.sf_folders(id) on delete restrict, name text not null check(length(name) between 1 and 80),
 created_by uuid references public.sf_members(id), created_at timestamptz not null default now()
);
create table if not exists public.sf_resources(
 id uuid primary key default gen_random_uuid(), folder_id uuid references public.sf_folders(id) on delete set null, kind text not null check(kind in ('file','link','article')),
 title text not null check(length(title) between 1 and 200), description text not null default '', category text not null default 'document', tags text[] not null default '{}',
 url text, body text not null default '', owner_id uuid not null references public.sf_members(id), access text not null default 'team' check(access in ('team','private','selected')),
 shared_with uuid[] not null default '{}', version int not null default 1, archived_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.sf_resource_versions(
 id uuid primary key default gen_random_uuid(), resource_id uuid not null references public.sf_resources(id) on delete cascade, version int not null, path text, filename text not null default '', mime text not null default '',
 size bigint not null default 0, body text not null default '', created_by uuid references public.sf_members(id), created_at timestamptz not null default now(), unique(resource_id,version)
);
create table if not exists public.sf_resource_favorites(resource_id uuid not null references public.sf_resources(id) on delete cascade, member_id uuid not null references public.sf_members(id) on delete cascade, primary key(resource_id,member_id));
create table if not exists public.sf_resource_links(
 resource_id uuid not null references public.sf_resources(id) on delete cascade, entity text not null check(entity in ('lead','deal','company','meeting','task')), entity_id uuid not null, primary key(resource_id,entity,entity_id)
);
create table if not exists public.sf_audit(
 id bigint generated always as identity primary key, actor_id uuid references public.sf_members(id), action text not null, entity text not null, entity_id text, summary text not null default '',
 before jsonb, after jsonb, created_at timestamptz not null default now()
);
create index if not exists sf_audit_created on public.sf_audit(created_at desc);
create table if not exists public.sf_ops(key text not null, actor_id uuid not null, result jsonb, created_at timestamptz not null default now(), primary key(actor_id,key));

-- ───────────────────────── Notifications and email outbox ─────────────────────────
alter table public.sf_notifications drop constraint if exists sf_notifications_kind_check;
alter table public.sf_notifications add column if not exists link text not null default '';
alter table public.sf_notifications add column if not exists dedupe_key text;
create unique index if not exists sf_notifications_dedupe on public.sf_notifications(recipient_id,dedupe_key);
alter table public.sf_preferences add column if not exists email_notifications boolean not null default false;
alter table public.sf_preferences add column if not exists muted_kinds text[] not null default '{}';
create table if not exists public.sf_outbox(
 id uuid primary key default gen_random_uuid(), notification_id uuid unique references public.sf_notifications(id) on delete cascade, recipient text not null, subject text not null, body text not null,
 status text not null default 'queued' check(status in ('queued','sending','accepted','failed')), attempts int not null default 0, next_at timestamptz not null default now(), last_error text not null default '', created_at timestamptz not null default now()
);
create index if not exists sf_outbox_due on public.sf_outbox(next_at) where status in ('queued','sending');

create or replace function public.sf_notify(p_to uuid,p_actor uuid,p_kind text,p_detail text,p_link text default '',p_lead uuid default null,p_dedupe text default null) returns void language plpgsql security definer set search_path='' as $$
declare n uuid; pr public.sf_preferences; m public.sf_members;
begin
 if p_to is null or p_to=p_actor then return; end if;
 select * into m from public.sf_members where id=p_to and status='active';
 if m.id is null then return; end if;
 select * into pr from public.sf_preferences where owner_id=p_to;
 if p_kind=any(coalesce(pr.muted_kinds,'{}')) or (p_kind='mention' and pr.notify_mentions is false) or (p_kind='follow_up' and pr.notify_followups is false) then return; end if;
 insert into public.sf_notifications(recipient_id,actor_id,lead_id,kind,detail,link,dedupe_key) values(p_to,p_actor,p_lead,p_kind,left(p_detail,500),p_link,p_dedupe) on conflict(recipient_id,dedupe_key) do nothing returning id into n;
 if n is not null and pr.email_notifications then
  insert into public.sf_outbox(notification_id,recipient,subject,body) values(n,m.email,'SheetFlow: '||left(regexp_replace(p_detail,'\s+',' ','g'),120),p_detail);
 end if;
end; $$;
create or replace function public.sf_claim_outbox(p_limit int default 20) returns jsonb language plpgsql security definer set search_path='' as $$
declare r jsonb;
begin
 with due as (select id from public.sf_outbox where status in ('queued','sending') and next_at<=now() order by next_at limit p_limit for update skip locked),
 up as (update public.sf_outbox o set status='sending',attempts=attempts+1,next_at=now()+interval '10 minutes' from due where o.id=due.id returning o.*)
 select coalesce(jsonb_agg(jsonb_build_object('id',u.id,'to',u.recipient,'subject',u.subject,'body',u.body,'attempts',u.attempts,'link',n.link)),'[]') into r from up u left join public.sf_notifications n on n.id=u.notification_id;
 return r;
end; $$;

-- ───────────────────────── Access rules ─────────────────────────
-- Members whose records p_uid may see: self, managed team, or everyone for the admin.
create or replace function public.sf_scope(p_uid uuid) returns uuid[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(m.id),'{}') from public.sf_members m join public.sf_members me on me.id=p_uid and me.status='active'
 where me.role='admin' or m.id=me.id or (me.role='manager' and m.team_id in (select id from public.sf_teams where manager_id=me.id)) $$;
-- Leads shared with p_uid. Access through an open task, meeting or follow-up ends when that work ends.
create or replace function public.sf_shared_leads(p_uid uuid) returns setof uuid language sql stable security definer set search_path='' as $$
 select lead_id from public.sf_collaborators where member_id=p_uid and (ends_at is null or ends_at>now())
 union select ll.lead_id from public.sf_list_leads ll join public.sf_list_members lm on lm.list_id=ll.list_id where lm.member_id=p_uid
 union select lead_id from public.sf_tasks where assignee_id=p_uid and status in ('open','in_progress') and lead_id is not null
 union select lead_id from public.sf_meetings where attendee_id=p_uid and status='scheduled' and lead_id is not null
 union select lead_id from public.sf_followups where owner_id=p_uid and status='pending'
 union select lead_id from public.sf_deals where owner_id=p_uid and archived_at is null $$;
create or replace function public.sf_sees_lead(p_uid uuid,p_lead uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_members where id=p_uid and status='active') and exists(select 1 from public.sf_leads l where l.id=p_lead and (l.owner_id=any(public.sf_scope(p_uid)) or l.id in (select public.sf_shared_leads(p_uid)))) $$;
create or replace function public.sf_can_lead(p_id uuid) returns boolean language sql stable security definer set search_path='' as $$ select public.sf_sees_lead(auth.uid(),p_id) $$;
create or replace function public.sf_my_scope() returns uuid[] language sql stable security definer set search_path='' as $$ select public.sf_scope(auth.uid()) $$;
create or replace function public.sf_my_shared() returns setof uuid language sql stable security definer set search_path='' as $$ select x from public.sf_shared_leads(auth.uid()) x where public.sf_active() $$;
create or replace function public.sf_sees_pipeline(p_uid uuid,p_pipeline uuid) returns boolean language sql stable security definer set search_path='' as $$
 select exists(select 1 from public.sf_pipelines p join public.sf_members me on me.id=p_uid and me.status='active' where p.id=p_pipeline and
 (not p.restricted or me.role='admin' or p.owner_id=p_uid or exists(select 1 from public.sf_pipeline_members x where x.pipeline_id=p.id and x.member_id=p_uid))) $$;

drop policy if exists sf_leads_read on public.sf_leads;
create policy sf_leads_read on public.sf_leads for select to authenticated using(owner_id=any((select public.sf_my_scope())::uuid[]) or id in (select public.sf_my_shared()));
drop policy if exists sf_leads_edit on public.sf_leads;
create policy sf_leads_edit on public.sf_leads for update to authenticated using(owner_id=any((select public.sf_my_scope())::uuid[]) or id in (select public.sf_my_shared()))
 with check(owner_id=any((select public.sf_my_scope())::uuid[]) or id in (select public.sf_my_shared()));
-- A follow-up may belong to a temporary delegate, so completing it no longer requires owner = lead owner.
drop policy if exists sf_followups_edit on public.sf_followups;
create policy sf_followups_edit on public.sf_followups for update to authenticated using(public.sf_can_lead(lead_id)) with check(public.sf_can_lead(lead_id));

do $$ declare t text; begin
 foreach t in array array['sf_workspace','sf_teams','sf_companies','sf_campaigns','sf_campaign_leads','sf_lists','sf_list_leads','sf_list_members','sf_pipelines','sf_pipeline_members','sf_stages','sf_deals','sf_deal_history','sf_custom_fields',
  'sf_meetings','sf_tasks','sf_delegations','sf_collaborators','sf_google_accounts','sf_oauth_states','sf_imports','sf_import_rows','sf_sync_runs','sf_views','sf_folders','sf_resources','sf_resource_versions','sf_resource_favorites','sf_resource_links','sf_audit','sf_ops','sf_outbox'] loop
  -- No policies on purpose: browsers cannot read these tables; every request goes through the permission-checked API.
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;

-- ───────────────────────── Timeline kinds and actors ─────────────────────────
alter table public.sf_activities drop constraint if exists sf_activities_kind_check;
alter table public.sf_activities add constraint sf_activities_kind_check check (kind in ('call','email','sms','whatsapp','note','stage','system','follow_up','priority','tags','assignment','deal','list','campaign','meeting','task','collaborator','resource','import'));
create or replace function public.sf_stage_log() returns trigger language plpgsql security definer set search_path='' as $$ begin
 if old.stage is distinct from new.stage then insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(public.sf_actor(new.owner_id),new.id,'stage',new.stage,old.stage||' → '||new.stage);end if;return new;end; $$;
create or replace function public.sf_audit_lead() returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid := public.sf_actor(new.owner_id);
begin
 if old.priority is distinct from new.priority then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata) values(actor,new.id,'priority','changed','Priority changed',jsonb_build_object('before',old.priority,'after',new.priority));
 end if;
 if old.tags is distinct from new.tags then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata) values(actor,new.id,'tags','changed','Tags updated',jsonb_build_object('before',old.tags,'after',new.tags));
 end if;
 if old.follow_up_at is distinct from new.follow_up_at then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata) values(actor,new.id,'follow_up',case when new.follow_up_at is null then 'cancelled' else 'scheduled' end,'Lead follow-up updated',jsonb_build_object('before',old.follow_up_at,'after',new.follow_up_at));
 end if;
 return new;
end; $$;

-- ───────────────────────── Query views (API only) ─────────────────────────
create or replace view public.sf_v_leads as
select l.id,l.owner_id,l.name,l.email,l.phone,l.company,l.company_id,l.source,l.source_id,l.stage,l.priority,l.tags,l.deal_value,l.custom_fields,l.created_at,l.updated_at,l.last_contacted_at,l.archived_at,l.phone_key,l.email_key,
 coalesce(nullif(m.name,''),m.email) owner_name,f.due_at follow_up_at,
 case when f.due_at is null then 'none' when f.due_at<now() then 'overdue' when f.due_at<now()+interval '24 hours' then 'due_soon' else 'upcoming' end follow_up_status,
 case when exists(select 1 from public.sf_meetings x where x.lead_id=l.id and x.status='scheduled' and x.ends_at>now()) then 'upcoming' when exists(select 1 from public.sf_meetings x where x.lead_id=l.id and x.status='completed') then 'completed' else 'none' end meeting_status,
 array(select list_id from public.sf_list_leads x where x.lead_id=l.id) list_ids,
 array(select campaign_id from public.sf_campaign_leads x where x.lead_id=l.id) campaign_ids,
 array(select pipeline_id from public.sf_deals x where x.lead_id=l.id and x.archived_at is null) pipeline_ids,
 array(select stage_id from public.sf_deals x where x.lead_id=l.id and x.archived_at is null) stage_ids,
 array(select distinct case when a.kind='email' then 'emailed' when a.status in ('No answer','No Answer','Not Reachable') then 'no_response' else 'called' end from public.sf_activities a where a.lead_id=l.id and ((a.kind='email' and a.status='accepted') or (a.kind='call' and a.status not in ('requested','opened')))) outreach
from public.sf_leads l join public.sf_members m on m.id=l.owner_id
left join lateral (select min(due_at) due_at from public.sf_followups x where x.lead_id=l.id and x.status='pending') f on true;
create or replace view public.sf_v_deals as
select d.id,d.lead_id,d.pipeline_id,d.stage_id,d.owner_id,d.campaign_id,d.title,d.value,d.priority,d.tags,d.expected_close,d.custom,d.lost_reason,d.stage_since,d.closed_at,d.archived_at,d.version,d.created_at,d.updated_at,d.is_primary,
 s.name stage_name,s.category,s.probability,s.position stage_position,p.name pipeline_name,coalesce(nullif(m.name,''),m.email) owner_name,c.name campaign_name,
 v.name,v.email,v.phone,v.company,v.company_id,v.source,v.owner_id lead_owner_id,v.follow_up_at,v.follow_up_status,v.meeting_status,v.last_contacted_at,v.list_ids,v.phone_key,v.archived_at lead_archived_at
from public.sf_deals d join public.sf_v_leads v on v.id=d.lead_id join public.sf_stages s on s.id=d.stage_id join public.sf_pipelines p on p.id=d.pipeline_id join public.sf_members m on m.id=d.owner_id left join public.sf_campaigns c on c.id=d.campaign_id;
revoke all on public.sf_v_leads,public.sf_v_deals from public,anon,authenticated;
grant select on public.sf_v_leads,public.sf_v_deals to service_role;

-- Compiles a filter tree to SQL. Field names come from a fixed list; values are always quoted.
create or replace function public.sf_filter_sql(p_entity text,p jsonb,p_depth int default 0) returns text language plpgsql stable set search_path='' as $$
declare r jsonb; parts text[]:='{}'; f text; o text; col text; typ text; vals text[]; v text; x text;
begin
 if p is null or jsonb_typeof(p)<>'object' or p_depth>3 then return null; end if;
 for r in select * from jsonb_array_elements(coalesce(p->'rules','[]')) limit 40 loop
  if r ? 'rules' then x:=public.sf_filter_sql(p_entity,r,p_depth+1); if x is not null then parts:=parts||x; end if; continue; end if;
  f:=r->>'field'; o:=r->>'op'; typ:=null;
  if f in ('name','email','phone','company','source','stage','priority','owner_name','follow_up_status','meeting_status') then
   col:=quote_ident(f); typ:='text'; if p_entity='deals' and f='stage' then col:='category'; end if;
  elsif f='title' and p_entity='deals' then col:='title'; typ:='text';
  elsif f in ('owner_id','company_id') then col:=f; typ:='uuid';
  elsif f in ('pipeline_id','stage_id','campaign_id') and p_entity='deals' then col:=f; typ:='uuid';
  elsif f in ('list_id','pipeline_id','stage_id','campaign_id') then col:=f||'s'; typ:='uuid[]';
  elsif f='tags' or (f='outreach' and p_entity='leads') then col:=f; typ:='text[]';
  elsif f='value' then col:=case when p_entity='deals' then 'value' else 'deal_value' end; typ:='numeric';
  elsif f in ('created_at','last_contacted_at','follow_up_at','updated_at') then col:=f; typ:='timestamptz';
  elsif f='expected_close' and p_entity='deals' then col:=f; typ:='date';
  elsif f like 'custom.%' then col:=format('(%s->>%L)',case when p_entity='deals' then 'custom' else 'custom_fields' end,substr(f,8)); typ:='text';
  else raise exception 'Unknown filter field: %',left(f,60); end if;
  if o in ('empty','not_empty') then
   x:=case when typ like '%[]' then format('cardinality(%s)=0',col) when typ='text' then format('coalesce(%s,'''')=''''',col) else format('%s is null',col) end;
   parts:=parts||case when o='empty' then '('||x||')' else '(not ('||x||'))' end; continue;
  end if;
  if jsonb_typeof(r->'value')='array' then select coalesce(array_agg(e),'{}') into vals from jsonb_array_elements_text(r->'value') e; else vals:=array[r->>'value']; end if;
  v:=vals[1]; if v is null or v='' then continue; end if;
  if o in ('is','is_not') then
   if typ like '%[]' then x:=format('%s && %L::%s',col,vals::text,typ);
   elsif typ='text' then x:=format('lower(%s)=any(%L::text[])',col,(select array_agg(lower(e)) from unnest(vals) e)::text);
   else x:=format('%s=any(%L::%s[])',col,vals::text,typ); end if;
   parts:=parts||case when o='is' then '('||x||')' else '(('||x||') is not true)' end;
  elsif o='contains' and typ='text' then parts:=parts||format('(%s ilike %L)',col,'%'||replace(replace(replace(v,'\','\\'),'%','\%'),'_','\_')||'%');
  elsif o in ('gte','lte') and typ in ('numeric','date','timestamptz') then parts:=parts||format('(%s %s %L::%s)',col,case when o='gte' then '>=' else '<=' end,v,typ);
  else raise exception 'Unsupported filter'; end if;
 end loop;
 if cardinality(parts)=0 then return null; end if;
 return '('||array_to_string(parts,case when p->>'match'='or' then ' or ' else ' and ' end)||')';
end; $$;

create or replace function public.sf_query(p_uid uuid,p_entity text,p_q jsonb) returns jsonb language plpgsql stable security definer set search_path='' as $$
declare w text; src text; ord text:=''; s jsonb; f text; q text:=btrim(coalesce(p_q->>'search','')); total bigint; res jsonb; agg jsonb; lim int; scope uuid[]:=public.sf_scope(p_uid); x text;
begin
 if cardinality(scope)=0 then raise exception 'Your account needs admin approval.'; end if;
 if p_entity not in ('leads','deals') then raise exception 'Unknown entity'; end if;
 src:='public.sf_v_'||p_entity;
 if p_entity='leads' then w:=format('(owner_id=any(%L::uuid[]) or id in (select public.sf_shared_leads(%L)))',scope::text,p_uid);
 else w:=format('(owner_id=any(%L::uuid[]) or lead_id in (select id from public.sf_leads where owner_id=any(%L::uuid[])) or lead_id in (select public.sf_shared_leads(%L))) and pipeline_id in (select id from public.sf_pipelines where archived_at is null and public.sf_sees_pipeline(%L,id)) and lead_archived_at is null',scope::text,scope::text,p_uid,p_uid); end if;
 w:=w||case when p_q->>'archived'='true' then ' and archived_at is not null' else ' and archived_at is null' end;
 if q<>'' then
  x:='%'||replace(replace(replace(left(q,100),'\','\\'),'%','\%'),'_','\_')||'%';
  w:=w||format(' and (name ilike %L or email ilike %L or company ilike %L or phone ilike %L%s%s)',x,x,x,x,
   case when length(regexp_replace(q,'\D','','g'))>=4 then format(' or phone_key like %L','%'||regexp_replace(q,'\D','','g')||'%') else '' end,
   case when p_entity='deals' then format(' or title ilike %L',x) else format(' or custom_fields::text ilike %L',x) end);
 end if;
 x:=public.sf_filter_sql(p_entity,p_q->'filters'); if x is not null then w:=w||' and '||x; end if;
 if p_q->>'ids'='true' then
  execute format('select coalesce(jsonb_agg(id),''[]'') from (select id from %s where %s order by created_at desc,id limit 10000) z',src,w) into res; return res;
 end if;
 for s in select * from jsonb_array_elements(coalesce(p_q->'sort','[]')) limit 4 loop
  f:=s->>'field'; if f='value' and p_entity='leads' then f:='deal_value'; end if; if f='stage' and p_entity='deals' then f:='stage_position'; end if;
  if f in ('name','company','email','phone','source','owner_name','stage','priority','created_at','updated_at','last_contacted_at','follow_up_at','deal_value') or (p_entity='deals' and f in ('title','value','expected_close','stage_position','campaign_name','stage_since')) then
   ord:=ord||format('%I %s nulls last,',f,case when s->>'dir'='asc' then 'asc' else 'desc' end); end if;
 end loop;
 lim:=least(greatest(coalesce((p_q->>'limit')::int,50),1),1000);
 execute format('select count(*) from %s where %s',src,w) into total;
 execute format('select coalesce(jsonb_agg(to_jsonb(z)),''[]'') from (select * from %s where %s order by %screated_at desc,id limit %s offset %s) z',src,w,ord,lim,greatest(coalesce((p_q->>'offset')::int,0),0)) into res;
 if p_entity='deals' then execute format('select coalesce(jsonb_object_agg(stage_id,jsonb_build_object(''count'',n,''value'',v)),''{}'') from (select stage_id,count(*) n,coalesce(sum(value),0) v from %s where %s group by stage_id) z',src,w) into agg; end if;
 return jsonb_build_object('total',total,'rows',res,'stages',agg);
end; $$;

-- ───────────────────────── Assignment and bulk actions ─────────────────────────
create or replace function public.sf_apply_assignments(p_actor uuid,p_items jsonb,p_key text default null,p_note text default '') returns jsonb language plpgsql security definer set search_path='' as $$
declare a record; cur uuid; scope uuid[]; done int:=0; conflicts int:=0; denied int:=0; same int:=0; prev jsonb; r jsonb; n record; who text;
begin
 perform pg_advisory_xact_lock(817521);
 if p_key is not null then select result into prev from public.sf_ops where actor_id=p_actor and key=p_key; if prev is not null then return prev||'{"replayed":true}'; end if; end if;
 scope:=public.sf_scope(p_actor); if cardinality(scope)=0 then raise exception 'Your account is not active'; end if;
 if exists(select 1 from jsonb_to_recordset(p_items) as x(member uuid) left join public.sf_members m on m.id=x.member and m.status='active' where m.id is null) then raise exception 'Choose active team members only'; end if;
 for a in select * from jsonb_to_recordset(p_items) as x(lead uuid,member uuid,owner uuid) order by lead loop
  select owner_id into cur from public.sf_leads where id=a.lead for update;
  if cur is null or not cur=any(scope) then denied:=denied+1; continue; end if;
  if a.owner is not null and cur<>a.owner then conflicts:=conflicts+1; continue; end if;
  if cur=a.member then same:=same+1; continue; end if;
  update public.sf_leads set owner_id=a.member where id=a.lead;
  update public.sf_followups set owner_id=a.member,reminded_at=null where lead_id=a.lead and status='pending' and owner_id=cur;
  update public.sf_deals set owner_id=a.member,updated_by=p_actor where lead_id=a.lead and owner_id=cur and closed_at is null;
  update public.sf_call_requests set status='cancelled' where lead_id=a.lead and status in ('pending','opened');
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata) values(p_actor,a.lead,'assignment','reassigned',coalesce(nullif(left(p_note,500),''),'Lead ownership transferred'),
   jsonb_build_object('before',(select coalesce(nullif(name,''),email) from public.sf_members where id=cur),'after',(select coalesce(nullif(name,''),email) from public.sf_members where id=a.member),'from',cur,'to',a.member));
  done:=done+1;
 end loop;
 select coalesce(nullif(name,''),email) into who from public.sf_members where id=p_actor;
 if done>0 then
  for n in select x.member,count(*) c,min(x.lead::text)::uuid one from jsonb_to_recordset(p_items) as x(lead uuid,member uuid,owner uuid) join public.sf_leads l on l.id=x.lead and l.owner_id=x.member where x.owner is distinct from x.member group by x.member loop
   perform public.sf_notify(n.member,p_actor,case when n.c>1 then 'bulk_assignment' else 'lead_assigned' end,who||' assigned '||case when n.c>1 then n.c||' leads' else coalesce((select nullif(name,'') from public.sf_leads where id=n.one),'a lead') end||' to you',case when n.c>1 then '#/leads' else '#/leads?lead='||n.one end,case when n.c=1 then n.one end);
  end loop;
 end if;
 r:=jsonb_build_object('assigned',done,'conflicts',conflicts,'denied',denied,'unchanged',same);
 insert into public.sf_audit(actor_id,action,entity,summary,after) values(p_actor,'assign','lead',done||' leads assigned',r);
 if p_key is not null then insert into public.sf_ops(key,actor_id,result) values(p_key,p_actor,r); end if;
 return r;
end; $$;

create or replace function public.sf_bulk(p_actor uuid,p_entity text,p_ids uuid[],p_action text,p_args jsonb,p_key text default null) returns jsonb language plpgsql security definer set search_path='' as $$
declare ids uuid[]; prev jsonb; r jsonb; n int:=0; i uuid; scope uuid[]:=public.sf_scope(p_actor); nm text; skipped int:=0; pl uuid; st uuid; dl public.sf_deals;
begin
 if cardinality(scope)=0 then raise exception 'Your account is not active'; end if;
 if cardinality(p_ids)>10000 then raise exception 'Select at most 10,000 records'; end if;
 if p_key is not null then perform pg_advisory_xact_lock(hashtext(p_actor::text||p_key)); select result into prev from public.sf_ops where actor_id=p_actor and key=p_key; if prev is not null then return prev||'{"replayed":true}'; end if; end if;
 perform set_config('sf.actor',p_actor::text,true);
 if p_entity='leads' then
  select coalesce(array_agg(id),'{}') into ids from public.sf_leads where id=any(p_ids) and (owner_id=any(scope) or (p_action not in ('archive','restore') and id in (select public.sf_shared_leads(p_actor))));
  if p_action='priority' then update public.sf_leads set priority=p_args->>'value' where id=any(ids); get diagnostics n=row_count;
  elsif p_action='add_tags' then update public.sf_leads l set tags=(select array_agg(distinct t) from unnest(l.tags||array(select left(btrim(e),40) from jsonb_array_elements_text(p_args->'value') e where btrim(e)<>'')) t) where id=any(ids); get diagnostics n=row_count;
  elsif p_action='remove_tags' then update public.sf_leads l set tags=array(select t from unnest(l.tags) t where not (p_args->'value') ? t) where id=any(ids); get diagnostics n=row_count;
  elsif p_action='add_list' then
   select name into nm from public.sf_lists where id=(p_args->>'value')::uuid and archived_at is null; if nm is null then raise exception 'List not found'; end if;
   with x as (insert into public.sf_list_leads(list_id,lead_id,added_by) select (p_args->>'value')::uuid,u,p_actor from unnest(ids) u on conflict do nothing returning lead_id)
   , a as (insert into public.sf_activities(owner_id,lead_id,kind,status,detail) select p_actor,lead_id,'list','added',nm from x returning 1) select count(*) into n from a;
   if p_args->>'from' is not null then delete from public.sf_list_leads where list_id=(p_args->>'from')::uuid and list_id<>(p_args->>'value')::uuid and lead_id=any(ids); end if;
  elsif p_action='remove_list' then
   select name into nm from public.sf_lists where id=(p_args->>'value')::uuid;
   with x as (delete from public.sf_list_leads where list_id=(p_args->>'value')::uuid and lead_id=any(ids) returning lead_id), a as (insert into public.sf_activities(owner_id,lead_id,kind,status,detail) select p_actor,lead_id,'list','removed',coalesce(nm,'List') from x returning 1) select count(*) into n from a;
  elsif p_action='campaign' then
   select name into nm from public.sf_campaigns where id=(p_args->>'value')::uuid and archived_at is null; if nm is null then raise exception 'Campaign not found'; end if;
   with x as (insert into public.sf_campaign_leads(campaign_id,lead_id,added_by) select (p_args->>'value')::uuid,u,p_actor from unnest(ids) u on conflict do nothing returning lead_id)
   , a as (insert into public.sf_activities(owner_id,lead_id,kind,status,detail) select p_actor,lead_id,'campaign','added',nm from x returning 1) select count(*) into n from a;
   update public.sf_deals set campaign_id=(p_args->>'value')::uuid,updated_by=p_actor where lead_id=any(ids) and campaign_id is null and closed_at is null;
  elsif p_action='pipeline' then
   pl:=(p_args->>'value')::uuid; st:=nullif(p_args->>'stage','')::uuid; if not public.sf_sees_pipeline(p_actor,pl) then raise exception 'Pipeline not available'; end if;
   foreach i in array ids loop
    -- Never create a second open deal for the same lead in one pipeline through a bulk action.
    if exists(select 1 from public.sf_deals where lead_id=i and pipeline_id=pl and archived_at is null and closed_at is null) then skipped:=skipped+1; else perform public.sf_add_deal(i,pl,st,p_actor); n:=n+1; end if;
   end loop;
  elsif p_action='stage' then update public.sf_leads set stage=p_args->>'value' where id=any(ids) and stage<>p_args->>'value'; get diagnostics n=row_count;
  elsif p_action='follow_up' then
   insert into public.sf_followups(lead_id,owner_id,created_by,title,channel,due_at) select id,owner_id,p_actor,left(coalesce(nullif(btrim(p_args->>'title'),''),'Follow up'),200),coalesce(nullif(p_args->>'channel',''),'call'),(p_args->>'value')::timestamptz from public.sf_leads where id=any(ids); get diagnostics n=row_count;
  elsif p_action='archive' then update public.sf_leads set archived_at=now() where id=any(ids) and archived_at is null; get diagnostics n=row_count;
  elsif p_action='restore' then update public.sf_leads set archived_at=null where id=any(ids) and archived_at is not null; get diagnostics n=row_count;
  else raise exception 'Unknown bulk action'; end if;
 elsif p_entity='deals' then
  select coalesce(array_agg(d.id),'{}') into ids from public.sf_deals d join public.sf_leads l on l.id=d.lead_id where d.id=any(p_ids) and public.sf_sees_pipeline(p_actor,d.pipeline_id) and (d.owner_id=any(scope) or l.owner_id=any(scope) or (p_action not in ('archive','restore','owner') and d.lead_id in (select public.sf_shared_leads(p_actor))));
  if p_action='priority' then update public.sf_deals set priority=p_args->>'value',updated_by=p_actor where id=any(ids); get diagnostics n=row_count;
  elsif p_action='owner' then
   if not exists(select 1 from public.sf_members where id=(p_args->>'value')::uuid and status='active') then raise exception 'Choose an active member'; end if;
   with x as (update public.sf_deals set owner_id=(p_args->>'value')::uuid,updated_by=p_actor where id=any(ids) and owner_id<>(p_args->>'value')::uuid returning lead_id,title), a as (insert into public.sf_activities(owner_id,lead_id,kind,status,detail) select p_actor,lead_id,'deal','owner changed',title from x returning 1) select count(*) into n from a;
   if n>0 then perform public.sf_notify((p_args->>'value')::uuid,p_actor,'deal_assigned',n||case when n=1 then ' deal was' else ' deals were' end||' assigned to you','#/pipelines'); end if;
  elsif p_action='stage' then
   st:=(p_args->>'value')::uuid; select pipeline_id into pl from public.sf_stages where id=st; if pl is null or not public.sf_sees_pipeline(p_actor,pl) then raise exception 'Stage not available'; end if;
   foreach i in array ids loop
    select * into dl from public.sf_deals where id=i for update;
    if dl.stage_id=st then continue; end if;
    if public.sf_missing_fields(dl,st)<>'{}' then skipped:=skipped+1; continue; end if;
    update public.sf_deals set pipeline_id=pl,stage_id=st,updated_by=p_actor where id=i; n:=n+1;
   end loop;
  elsif p_action='archive' then update public.sf_deals set archived_at=now(),updated_by=p_actor where id=any(ids) and archived_at is null; get diagnostics n=row_count;
  elsif p_action='restore' then update public.sf_deals set archived_at=null,updated_by=p_actor where id=any(ids); get diagnostics n=row_count;
  else raise exception 'Unknown bulk action'; end if;
 else raise exception 'Unknown entity'; end if;
 r:=jsonb_build_object('changed',n,'skipped',skipped,'denied',cardinality(p_ids)-cardinality(ids));
 insert into public.sf_audit(actor_id,action,entity,summary,after) values(p_actor,'bulk '||p_action,p_entity,n||' records changed',r||jsonb_build_object('args',p_args));
 if p_key is not null then insert into public.sf_ops(key,actor_id,result) values(p_key,p_actor,r); end if;
 return r;
end; $$;

create or replace function public.sf_missing_fields(d public.sf_deals,p_stage uuid) returns text[] language sql stable security definer set search_path='' as $$
 select coalesce(array_agg(f),'{}') from public.sf_stages s,unnest(s.required_fields) f where s.id=p_stage and
 coalesce(case f when 'value' then d.value::text when 'expected_close' then d.expected_close::text when 'lost_reason' then d.lost_reason when 'title' then d.title else d.custom->>f end,'')='' $$;

-- ───────────────────────── Import centre ─────────────────────────
create or replace function public.sf_find_duplicate(p_phone text,p_email text,p_company text,p_match_company boolean) returns uuid language sql stable security definer set search_path='' as $$
 select id from (
  select id,1 r,created_at from public.sf_leads where phone_key=public.sf_phone_key(p_phone)
  union all select id,2,created_at from public.sf_leads where email_key=nullif(lower(btrim(p_email)),'')
  union all select l.id,3,l.created_at from public.sf_leads l join public.sf_companies c on c.id=l.company_id where p_match_company and c.name_key=public.sf_name_key(p_company)
 ) x order by r,created_at limit 1 $$;

create or replace function public.sf_import_row(p_import uuid,p_row jsonb,p_mode text) returns text language plpgsql security definer set search_path='' as $$
declare im public.sf_imports; dup uuid; target uuid; st text; why text:=''; sales uuid[]; pos bigint; cf jsonb:=coalesce(p_row->'custom_fields','{}');
begin
 select * into im from public.sf_imports where id=p_import;
 if coalesce(p_row->>'error','')<>'' then st:='invalid'; why:=p_row->>'error';
 else
  dup:=public.sf_find_duplicate(p_row->>'phone',p_row->>'email',p_row->>'company',im.match_company);
  if dup is not null and p_mode<>'create' then
   if p_mode='review' then st:='review'; why:='Possible duplicate';
   elsif p_mode='skip' then st:='skipped'; why:='Already in CRM';
   elsif not public.sf_sees_lead(im.created_by,dup) then st:='skipped'; why:='Already in CRM with another owner';
   elsif p_mode='merge' then st:='merged';
    update public.sf_leads set name=case when name='' then p_row->>'name' else name end,email=case when email='' then coalesce(p_row->>'email','') else email end,phone=case when phone='' then coalesce(p_row->>'phone','') else phone end,
     company=case when company='' then coalesce(p_row->>'company','') else company end,custom_fields=cf||custom_fields where id=dup;
   else st:='updated';
    update public.sf_leads set name=coalesce(nullif(p_row->>'name',''),name),email=coalesce(nullif(p_row->>'email',''),email),phone=coalesce(nullif(p_row->>'phone',''),phone),company=coalesce(nullif(p_row->>'company',''),company),custom_fields=custom_fields||cf where id=dup;
   end if;
  else
   target:=im.created_by;
   if im.assign_mode='member' then target:=coalesce(im.assign_to,target);
   elsif im.assign_mode='round_robin' then
    select array_agg(m.id order by created_at,id) into sales from public.sf_members m where role='sales' and status='active' and not public.sf_is_away(m);
    if cardinality(sales)>0 then select cursor into pos from public.sf_rotation where id=1 for update; target:=sales[(pos%cardinality(sales))::int+1]; update public.sf_rotation set cursor=pos+1 where id=1; end if;
   end if;
   perform set_config('sf.skip_deal','1',true);
   insert into public.sf_leads(owner_id,name,email,phone,company,source,custom_fields,deal_value,import_id) values(target,coalesce(p_row->>'name',''),coalesce(p_row->>'email',''),coalesce(p_row->>'phone',''),coalesce(p_row->>'company',''),coalesce(nullif(p_row->>'source',''),im.source),cf,(p_row->>'deal_value')::numeric,im.id) returning id into dup;
   perform set_config('sf.skip_deal','',true);
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(im.created_by,dup,'import','created','Imported from '||im.source||case when im.filename<>'' then ' · '||im.filename else '' end);
   st:='imported';
  end if;
  if dup is not null and st in ('imported','updated','merged','skipped') and public.sf_sees_lead(im.created_by,dup) or st='imported' then
   if im.list_id is not null then insert into public.sf_list_leads(list_id,lead_id,added_by) values(im.list_id,dup,im.created_by) on conflict do nothing; end if;
   if im.campaign_id is not null then insert into public.sf_campaign_leads(campaign_id,lead_id,added_by) values(im.campaign_id,dup,im.created_by) on conflict do nothing; end if;
   if im.pipeline_id is not null and not exists(select 1 from public.sf_deals where lead_id=dup and pipeline_id=im.pipeline_id and archived_at is null) then perform public.sf_add_deal(dup,im.pipeline_id,null,im.created_by); end if;
  end if;
 end if;
 insert into public.sf_import_rows(import_id,row_no,status,reason,lead_id,data) values(p_import,(p_row->>'row_no')::int,st,why,dup,case when st in ('invalid','review','skipped') then p_row else '{}' end)
 on conflict(import_id,row_no) do update set status=excluded.status,reason=excluded.reason,lead_id=excluded.lead_id,data=excluded.data;
 return st;
end; $$;
create or replace function public.sf_import_batch(p_import uuid,p_rows jsonb) returns void language plpgsql security definer set search_path='' as $$
declare r jsonb; m text;
begin
 perform pg_advisory_xact_lock(817521);
 select duplicate_mode into m from public.sf_imports where id=p_import and status='running'; if m is null then raise exception 'Import is already finished'; end if;
 for r in select * from jsonb_array_elements(p_rows) loop
  -- A retried batch never imports the same row twice.
  if exists(select 1 from public.sf_import_rows where import_id=p_import and row_no=(r->>'row_no')::int and status<>'failed') then continue; end if;
  begin perform public.sf_import_row(p_import,r,m);
  exception when others then
   insert into public.sf_import_rows(import_id,row_no,status,reason,data) values(p_import,(r->>'row_no')::int,'failed',left(sqlerrm,200),r) on conflict(import_id,row_no) do update set status='failed',reason=excluded.reason;
  end;
 end loop;
end; $$;
create or replace function public.sf_import_check(p_uid uuid,p_rows jsonb,p_company boolean) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(x.row_no,jsonb_build_object('lead',case when public.sf_sees_lead(p_uid,d.id) then d.id end,'name',case when public.sf_sees_lead(p_uid,d.id) then coalesce(nullif(l.name,''),l.email,l.phone) else 'Owned by another teammate' end)),'{}')
 from jsonb_to_recordset(p_rows) as x(row_no int,phone text,email text,company text) cross join lateral (select public.sf_find_duplicate(x.phone,x.email,x.company,p_company) id) d join public.sf_leads l on l.id=d.id $$;
create or replace function public.sf_import_stats(p_ids uuid[]) returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_object_agg(import_id,s),'{}') from (select import_id,jsonb_object_agg(status,n) s from (select import_id,status,count(*) n from public.sf_import_rows where import_id=any(p_ids) group by 1,2) a group by import_id) b $$;

-- Connected sheets: same behaviour as before, plus optional list/campaign linking and cross-source duplicate protection.
create or replace function public.sf_import(p_source uuid,p_rows jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare sales uuid[]; pos bigint; n int; r record; existing uuid; target uuid; added int:=0; changed int:=0; unchanged int:=0; dupes int:=0; src public.sf_sources;
begin
 perform pg_advisory_xact_lock(817521);
 select s.* into src from public.sf_sources s join public.sf_members m on m.id=s.owner_id where s.id=p_source and s.enabled and m.status='active';
 if src.id is null then raise exception 'Source not active'; end if;
 select array_agg(m.id order by created_at,id) into sales from public.sf_members m where role='sales' and status='active' and not public.sf_is_away(m);
 if coalesce(cardinality(sales),0)=0 then select array_agg(id order by created_at,id) into sales from public.sf_members where role='sales' and status='active'; end if;
 if coalesce(cardinality(sales),0)=0 then select array_agg(id order by created_at,id) into sales from public.sf_members where role='admin' and status='active'; end if;
 n:=coalesce(cardinality(sales),0); if n=0 then raise exception 'Activate an administrator or sales member before importing leads'; end if;
 select cursor into pos from public.sf_rotation where id=1 for update;
 for r in select * from jsonb_to_recordset(p_rows) as x(source_key text,name text,email text,phone text,company text,custom_fields jsonb) loop
  select id into existing from public.sf_leads where source_key=r.source_key;
  if existing is null and src.dedupe then
   existing:=public.sf_find_duplicate(r.phone,r.email,null,false);
   if existing is not null then dupes:=dupes+1; end if;
  elsif existing is not null then
   update public.sf_leads set name=coalesce(r.name,''),email=coalesce(r.email,''),phone=coalesce(r.phone,''),company=coalesce(r.company,''),custom_fields=coalesce(r.custom_fields,'{}')
   where id=existing and (name,email,phone,company,custom_fields) is distinct from (coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),coalesce(r.custom_fields,'{}'));
   if found then changed:=changed+1;else unchanged:=unchanged+1;end if;
  end if;
  if existing is null then
   target:=sales[(pos % n)::int+1];
   insert into public.sf_leads(owner_id,source_key,source_id,name,email,phone,company,source,custom_fields)
   values(target,r.source_key,p_source,coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),'Google Sheets',coalesce(r.custom_fields,'{}')) returning id into existing;
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(target,existing,'system','assigned','Imported and assigned by round robin');
   pos:=pos+1;added:=added+1;
  end if;
  if src.list_id is not null then insert into public.sf_list_leads(list_id,lead_id) values(src.list_id,existing) on conflict do nothing; end if;
  if src.campaign_id is not null then insert into public.sf_campaign_leads(campaign_id,lead_id) values(src.campaign_id,existing) on conflict do nothing; end if;
 end loop;
 update public.sf_rotation set cursor=pos where id=1;
 return jsonb_build_object('inserted',added,'updated',changed,'unchanged',unchanged,'existing',dupes);
end; $$;

-- ───────────────────────── Scheduled reminders ─────────────────────────
-- Same function the existing pg_cron job already calls every minute.
create or replace function public.sf_emit_due_notifications() returns integer language plpgsql security definer set search_path='' as $$
declare f record; emitted integer:=0;
begin
 for f in select x.id,x.lead_id,x.owner_id,x.title from public.sf_followups x where x.status='pending' and x.due_at<=now() and x.reminded_at is null for update skip locked loop
  perform public.sf_notify(f.owner_id,null,'follow_up','Follow-up due: '||f.title,'#/leads?lead='||f.lead_id,f.lead_id); emitted:=emitted+1;
  update public.sf_followups set reminded_at=now() where id=f.id;
 end loop;
 for f in select id,title,attendee_id,organizer_id,lead_id,starts_at,time_zone from public.sf_meetings where status='scheduled' and reminded_at is null and starts_at-make_interval(mins=>reminder_minutes)<=now() and ends_at>now() for update skip locked loop
  perform public.sf_notify(f.attendee_id,null,'meeting_reminder','Meeting at '||to_char(f.starts_at at time zone f.time_zone,'HH12:MI AM')||': '||f.title,'#/meetings',null,'meeting-reminder:'||f.id||':'||f.starts_at); emitted:=emitted+1;
  update public.sf_meetings set reminded_at=now() where id=f.id;
 end loop;
 for f in select id,title,assignee_id,due_at from public.sf_tasks where status in ('open','in_progress') and due_at<=now() and reminded_at is null for update skip locked loop
  perform public.sf_notify(f.assignee_id,null,'task_overdue','Task due: '||f.title,'#/tasks',null,'task-due:'||f.id||':'||f.due_at); emitted:=emitted+1;
  update public.sf_tasks set reminded_at=now() where id=f.id;
 end loop;
 -- Temporary cover ends: unfinished tasks and follow-ups go back to the original person.
 for f in select * from public.sf_delegations where mode='temporary' and status in ('pending','accepted') and ends_at<=now() for update skip locked loop
  if f.kind='task' then update public.sf_tasks set assignee_id=f.from_id where id=f.record_id and assignee_id=f.to_id and status in ('open','in_progress');
  elsif f.kind='followup' then update public.sf_followups set owner_id=f.from_id where id=f.record_id and owner_id=f.to_id and status='pending'; end if;
  update public.sf_delegations set status='ended' where id=f.id;
  perform public.sf_notify(f.from_id,null,'delegation','Temporary cover ended: '||f.title,'#/collaboration',null,'cover-ended:'||f.id);
 end loop;
 update public.sf_members set availability='available',away_from=null,away_until=null where availability in ('on_leave','unavailable') and away_until<=now();
 delete from public.sf_oauth_states where expires_at<now();
 delete from public.sf_ops where created_at<now()-interval '7 days';
 return emitted;
end; $$;

-- ───────────────────────── Workload, search, reports ─────────────────────────
create or replace function public.sf_workload() returns jsonb language sql stable security definer set search_path='' as $$
 select coalesce(jsonb_agg(jsonb_build_object('id',m.id,'name',coalesce(nullif(m.name,''),m.email),'email',m.email,'role',m.role,'team_id',m.team_id,'availability',m.availability,'availability_note',m.availability_note,'away_from',m.away_from,'away_until',m.away_until,'away',public.sf_is_away(m),
 'leads',(select count(*) from public.sf_leads where owner_id=m.id and archived_at is null and stage not in ('won','lost')),'deals',(select count(*) from public.sf_deals where owner_id=m.id and archived_at is null and closed_at is null),
 'tasks',(select count(*) from public.sf_tasks where assignee_id=m.id and status in ('open','in_progress')),'followups',(select count(*) from public.sf_followups where owner_id=m.id and status='pending'),
 'meetings',(select count(*) from public.sf_meetings where attendee_id=m.id and status='scheduled' and ends_at>now())) order by m.name),'[]') from public.sf_members m where m.status='active' $$;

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
  union all (select 'resource',r.id,r.title,r.category,'#/resources?resource='||r.id from public.sf_resources r where r.archived_at is null and (r.title ilike q or r.description ilike q) and (r.access='team' or r.owner_id=p_uid or p_uid=any(r.shared_with) or exists(select 1 from public.sf_members where id=p_uid and role='admin')) limit 5)
 ) z);
end; $$;

create or replace function public.sf_report(p_uid uuid,p_from timestamptz,p_to timestamptz,p_f jsonb default '{}') returns jsonb language plpgsql stable security definer set search_path='' as $$
declare scope uuid[]:=public.sf_scope(p_uid); pl uuid:=nullif(p_f->>'pipeline','')::uuid; own uuid:=nullif(p_f->>'owner','')::uuid; r jsonb;
begin
 if own is not null then if not own=any(scope) then raise exception 'Not allowed'; end if; scope:=array[own]; end if;
 with l as materialized (select * from public.sf_leads where owner_id=any(scope) and archived_at is null),
 ln as (select * from l where created_at between p_from and p_to),
 d as materialized (select d.*,s.category,s.probability,s.name stage_name,s.color,s.position spos,p.name pname from public.sf_deals d join public.sf_stages s on s.id=d.stage_id join public.sf_pipelines p on p.id=d.pipeline_id where d.owner_id=any(scope) and d.archived_at is null and p.archived_at is null and public.sf_sees_pipeline(p_uid,p.id) and (pl is null or d.pipeline_id=pl) and exists(select 1 from public.sf_leads x where x.id=d.lead_id and x.archived_at is null)),
 won as (select * from d where category='won' and closed_at between p_from and p_to), lost as (select * from d where category='lost' and closed_at between p_from and p_to),
 mt as (select * from public.sf_meetings where attendee_id=any(scope) and starts_at between p_from and p_to),
 first_touch as (select l2.id,l2.created_at,(select min(a.created_at) from public.sf_activities a where a.lead_id=l2.id and ((a.kind='email' and a.status='accepted') or (a.kind='call' and a.status not in ('requested','opened','Cancelled')) or (a.kind in ('sms','whatsapp') and a.status in ('Sent (manual)','Replied (manual)')))) t from ln l2)
 select jsonb_build_object(
 'totals',jsonb_build_object('leads',(select count(*) from l),'new_leads',(select count(*) from ln),'qualified',(select count(*) from l where stage in ('qualified','proposal','negotiation','won')),'never_contacted',(select count(*) from l where last_contacted_at is null and stage not in ('won','lost')),
  'stale',(select count(*) from l where stage not in ('won','lost') and coalesce(last_contacted_at,created_at)<now()-interval '14 days'),
  'away_owner',(select count(*) from l join public.sf_members m on m.id=l.owner_id where l.stage not in ('won','lost') and (m.status<>'active' or public.sf_is_away(m))),
  'active_deals',(select count(*) from d where closed_at is null),'pipeline_value',(select coalesce(sum(value),0) from d where closed_at is null),'forecast',(select coalesce(sum(value*probability/100.0),0) from d where closed_at is null),
  'won',(select count(*) from won),'lost',(select count(*) from lost),'revenue',(select coalesce(sum(value),0) from won),
  'close_days',(select round(avg(extract(epoch from closed_at-created_at)/86400)::numeric,1) from won),'response_hours',(select round(avg(extract(epoch from t-created_at)/3600)::numeric,1) from first_touch where t is not null),
  'overdue_tasks',(select count(*) from public.sf_tasks where assignee_id=any(scope) and status in ('open','in_progress') and due_at<now()),'followups',(select count(*) from public.sf_followups where owner_id=any(scope) and status='pending'),'overdue_followups',(select count(*) from public.sf_followups where owner_id=any(scope) and status='pending' and due_at<now()),
  'meetings',(select count(*) from mt),'meetings_done',(select count(*) from mt where status='completed'),'meetings_cancelled',(select count(*) from mt where status='cancelled'),'no_show',(select count(*) from mt where status='no_show')),
 'stages',(select coalesce(jsonb_agg(x order by x.pname,x.spos),'[]') from (select pipeline_id,pname,stage_id,stage_name name,color,category,spos,count(*) count,coalesce(sum(value),0) value,round(avg(extract(epoch from now()-stage_since)/86400)::numeric,1) age_days from d group by 1,2,3,4,5,6,7) x),
 'pipelines',(select coalesce(jsonb_agg(x),'[]') from (select pipeline_id id,pname name,count(*) filter(where closed_at is null) active,coalesce(sum(value) filter(where closed_at is null),0) value,count(*) filter(where category='won' and closed_at between p_from and p_to) won,count(*) filter(where category='lost' and closed_at between p_from and p_to) lost,coalesce(sum(value) filter(where category='won' and closed_at between p_from and p_to),0) revenue from d group by 1,2 order by 2) x),
 'conversion',(select coalesce(jsonb_agg(x order by x.pname,x.position),'[]') from (select s.id stage_id,s.name,s.position,s.pipeline_id,d.pname,count(distinct h.deal_id) reached from public.sf_deal_history h join d on d.id=h.deal_id join public.sf_stages s on s.id=h.to_stage and s.pipeline_id=d.pipeline_id where h.created_at between p_from and p_to group by 1,2,3,4,5) x),
 'sources',(select coalesce(jsonb_agg(x),'[]') from (select source name,count(*) leads,count(*) filter(where stage='won') won from ln group by 1 order by 2 desc limit 20) x),
 'campaigns',(select coalesce(jsonb_agg(x),'[]') from (select c.id,c.name,c.channel,c.status,c.cost,(select count(*) from public.sf_campaign_leads cl join l on l.id=cl.lead_id where cl.campaign_id=c.id) leads,(select count(*) from public.sf_campaign_leads cl join l on l.id=cl.lead_id where cl.campaign_id=c.id and l.stage in ('qualified','proposal','negotiation','won')) qualified,(select count(*) from won where won.campaign_id=c.id) won,(select coalesce(sum(value),0) from won where won.campaign_id=c.id) revenue from public.sf_campaigns c where c.archived_at is null order by 6 desc limit 50) x),
 'lists',(select coalesce(jsonb_agg(x),'[]') from (select li.id,li.name,count(l.id) leads,count(l.id) filter(where l.last_contacted_at is not null) contacted,count(l.id) filter(where l.stage='won') won from public.sf_lists li join public.sf_list_leads ll on ll.list_id=li.id join l on l.id=ll.lead_id where li.archived_at is null group by 1,2 order by 3 desc limit 50) x),
 'people',(select coalesce(jsonb_agg(x),'[]') from (select m.id,coalesce(nullif(m.name,''),m.email) name,m.monthly_target target,(select count(*) from l where owner_id=m.id) leads,(select count(*) from d where owner_id=m.id and closed_at is null) active,(select count(*) from won where owner_id=m.id) won,(select count(*) from lost where owner_id=m.id) lost,(select coalesce(sum(value),0) from won where owner_id=m.id) revenue,
   (select count(*) from public.sf_activities a where a.owner_id=m.id and a.kind='call' and a.status not in ('requested','opened') and a.created_at between p_from and p_to) calls,(select count(*) from public.sf_activities a where a.owner_id=m.id and a.kind='email' and a.status='accepted' and a.created_at between p_from and p_to) emails,
   (select count(*) from mt where attendee_id=m.id) meetings,(select count(*) from public.sf_tasks t where t.assignee_id=m.id and t.status in ('open','in_progress')) tasks,(select count(*) from public.sf_activities a where a.kind='assignment' and a.metadata->>'to'=m.id::text and a.created_at between p_from and p_to) assigned
   from public.sf_members m where m.id=any(scope) and m.status='active' order by 9 desc,2) x),
 'revenue',(select coalesce(jsonb_agg(x order by x.month),'[]') from (select to_char(date_trunc('month',closed_at at time zone 'Asia/Kolkata'),'YYYY-MM') "month",sum(coalesce(value,0)) revenue,count(*) deals from won group by 1) x)
 ) into r;
 return r;
end; $$;

create or replace function public.sf_contacts(p_uid uuid,p_q text,p_limit int,p_offset int) returns jsonb language sql stable security definer set search_path='' as $$
 with v as materialized (select l.* from public.sf_leads l where l.archived_at is null and (l.owner_id=any(public.sf_scope(p_uid)) or l.id in (select public.sf_shared_leads(p_uid))) and (coalesce(p_q,'')='' or concat_ws(' ',l.name,l.email,l.phone,l.company) ilike '%'||replace(replace(replace(p_q,'\','\\'),'%','\%'),'_','\_')||'%')),
 g as (select (array_agg(id order by created_at desc))[1] id,(array_agg(name order by (name='') ,created_at desc))[1] "name",(array_agg(email order by (email=''),created_at desc))[1] email,(array_agg(phone order by (phone=''),created_at desc))[1] phone,(array_agg(company order by (company=''),created_at desc))[1] company,count(*) records,max(last_contacted_at) last_contacted_at,max(created_at) created_at,array_agg(id) lead_ids from v group by coalesce(phone_key,email_key,id::text))
 select jsonb_build_object('total',(select count(*) from g),'rows',coalesce((select jsonb_agg(z) from (select g.*,(select count(*) from public.sf_deals d where d.lead_id=any(g.lead_ids) and d.archived_at is null) deals from g order by created_at desc limit least(p_limit,100) offset p_offset) z),'[]')) $$;
create or replace function public.sf_company_list(p_uid uuid,p_q text,p_limit int,p_offset int) returns jsonb language sql stable security definer set search_path='' as $$
 with v as materialized (select l.* from public.sf_leads l where l.archived_at is null and l.company_id is not null and (l.owner_id=any(public.sf_scope(p_uid)) or l.id in (select public.sf_shared_leads(p_uid)))),
 g as (select c.*,(select count(*) from v where v.company_id=c.id) contacts from public.sf_companies c where c.id in (select company_id from v) and (coalesce(p_q,'')='' or c.name ilike '%'||replace(replace(replace(p_q,'\','\\'),'%','\%'),'_','\_')||'%'))
 select jsonb_build_object('total',(select count(*) from g),'rows',coalesce((select jsonb_agg(z) from (select g.*,(select count(*) from public.sf_deals d join v on v.id=d.lead_id where v.company_id=g.id and d.archived_at is null and d.closed_at is null) deals,(select coalesce(sum(d.value),0) from public.sf_deals d join v on v.id=d.lead_id where v.company_id=g.id and d.archived_at is null and d.closed_at is null) value from g order by contacts desc,name limit least(p_limit,100) offset p_offset) z),'[]')) $$;

-- ───────────────────────── Function permissions ─────────────────────────
do $$ declare f record; begin
 for f in select p.oid::regprocedure sig,p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'sf\_%' loop
  if f.proname in ('sf_active','sf_admin','sf_can_lead','sf_finish_call','sf_finish_call_v2','sf_my_scope','sf_my_shared') then
   execute format('revoke all on function %s from public,anon',f.sig); execute format('grant execute on function %s to authenticated,service_role',f.sig);
  elsif f.proname in ('sf_phone_key','sf_name_key','sf_actor') then
   -- Needed by generated columns and triggers when a signed-in user saves a lead.
   execute format('revoke all on function %s from public,anon',f.sig); execute format('grant execute on function %s to authenticated,service_role',f.sig);
  else
   execute format('revoke all on function %s from public,anon,authenticated',f.sig); execute format('grant execute on function %s to service_role',f.sig);
  end if;
 end loop;
end $$;
do $$ begin if exists(select 1 from pg_namespace where nspname='storage') then
 insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types) values('sheetflow-resources','sheetflow-resources',false,26214400,
  array['application/pdf','image/png','image/jpeg','image/webp','text/plain','text/csv','application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.ms-powerpoint','application/vnd.openxmlformats-officedocument.presentationml.presentation'])
 on conflict(id) do nothing;
end if; end $$;
commit;

-- Expected: pipelines >= 3, leads_without_deal = 0 on first run.
select (select count(*) from public.sf_pipelines) as pipelines,(select count(*) from public.sf_leads l where l.import_id is null and not exists(select 1 from public.sf_deals d where d.lead_id=l.id)) as leads_without_deal;
notify pgrst,'reload schema';
