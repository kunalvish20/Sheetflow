-- Sheetflow Team v2. Dedicated sf_* tables; does not overwrite v1 data.
begin;
create table if not exists public.sf_members (
 id uuid primary key references auth.users(id) on delete restrict,
 email text not null, name text not null default '',
 role text not null default 'sales' check(role in ('admin','sales','member')),
 status text not null default 'pending' check(status in ('pending','active','disabled')),
 created_at timestamptz not null default now()
);
create table if not exists public.sf_sources (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null references public.sf_members(id),
 label text not null, sheet_id text not null, tab text not null, mapping jsonb not null default '{}',
 enabled boolean not null default false, headers jsonb not null default '[]', last_sync timestamptz,
 sync_summary jsonb not null default '{}', last_error text, created_at timestamptz not null default now(), unique(sheet_id,tab)
);
create table if not exists public.sf_rotation(id int primary key check(id=1), cursor bigint not null default 0);
insert into public.sf_rotation(id) values(1) on conflict do nothing;
create table if not exists public.sf_leads (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null default auth.uid() references public.sf_members(id),
 source_key text unique, source_id uuid references public.sf_sources(id) on delete set null,
 name text not null default '', email text not null default '', phone text not null default '', company text not null default '',
 source text not null default 'Manual', custom_fields jsonb not null default '{}',
 stage text not null default 'new' check(stage in ('new','contacted','qualified','proposal','won','lost')),
 follow_up_at timestamptz, notes text not null default '', created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create table if not exists public.sf_activities (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null default auth.uid() references public.sf_members(id),
 lead_id uuid not null references public.sf_leads(id) on delete cascade, kind text not null check(kind in ('call','email','sms','whatsapp','note','stage','system')),
 status text not null default 'logged', detail text not null default '', provider_id text, created_at timestamptz not null default now()
);
create table if not exists public.sf_devices (
 id uuid primary key, owner_id uuid not null default auth.uid() references public.sf_members(id), name text not null,
 platform text not null check(platform in ('mobile','desktop')), last_seen timestamptz not null default now(), unique(owner_id,id)
);
create table if not exists public.sf_call_requests (
 id uuid primary key default gen_random_uuid(), owner_id uuid not null default auth.uid() references public.sf_members(id),
 lead_id uuid not null references public.sf_leads(id) on delete cascade, device_id uuid not null,
 status text not null default 'pending' check(status in ('pending','opened','completed','cancelled')), outcome text,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
 foreign key(owner_id,device_id) references public.sf_devices(owner_id,id) on delete cascade
);
create index if not exists sf_leads_owner_created on public.sf_leads(owner_id,created_at desc);
create index if not exists sf_activity_lead on public.sf_activities(lead_id,created_at desc);
create index if not exists sf_call_owner on public.sf_call_requests(owner_id,status,created_at desc);
create or replace function public.sf_on_signup() returns trigger language plpgsql security definer set search_path='' as $$
begin insert into public.sf_members(id,email,name) values(new.id,coalesce(new.email,''),left(coalesce(new.raw_user_meta_data->>'name',''),100)) on conflict(id) do nothing; return new; end; $$;
drop trigger if exists sf_create_member on auth.users;
create trigger sf_create_member after insert on auth.users for each row execute function public.sf_on_signup();
insert into public.sf_members(id,email,name) select id,coalesce(email,''),left(coalesce(raw_user_meta_data->>'name',''),100) from auth.users on conflict(id) do nothing;
create or replace function public.sf_active() returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.sf_members where id=auth.uid() and status='active') $$;
create or replace function public.sf_admin() returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.sf_members where id=auth.uid() and status='active' and role='admin') $$;
create or replace function public.sf_can_lead(p_id uuid) returns boolean language sql stable security definer set search_path='' as $$ select public.sf_active() and exists(select 1 from public.sf_leads where id=p_id and (owner_id=auth.uid() or public.sf_admin())) $$;
do $$ declare t text; begin foreach t in array array['sf_members','sf_sources','sf_rotation','sf_leads','sf_activities','sf_devices','sf_call_requests'] loop
 execute format('alter table public.%I enable row level security',t);
 execute format('revoke all on public.%I from public,anon,authenticated',t);
 execute format('grant all on public.%I to service_role',t);
 end loop; end $$;
grant select on public.sf_members,public.sf_leads,public.sf_activities,public.sf_devices,public.sf_call_requests to authenticated;
grant insert(name,email,phone,company,notes,owner_id) on public.sf_leads to authenticated;
grant update(name,email,phone,company,notes,stage,follow_up_at) on public.sf_leads to authenticated;
grant delete on public.sf_leads to authenticated;
grant insert(owner_id,lead_id,kind,status,detail) on public.sf_activities to authenticated;
grant insert,update on public.sf_devices to authenticated;
grant insert(owner_id,lead_id,device_id), update(status) on public.sf_call_requests to authenticated;
drop policy if exists sf_members_read on public.sf_members;
create policy sf_members_read on public.sf_members for select to authenticated using(id=auth.uid() or public.sf_admin());
drop policy if exists sf_leads_read on public.sf_leads;
create policy sf_leads_read on public.sf_leads for select to authenticated using(public.sf_active() and (owner_id=auth.uid() or public.sf_admin()));
drop policy if exists sf_leads_create on public.sf_leads;
create policy sf_leads_create on public.sf_leads for insert to authenticated with check(public.sf_active() and owner_id=auth.uid() and source_key is null);
drop policy if exists sf_leads_edit on public.sf_leads;
create policy sf_leads_edit on public.sf_leads for update to authenticated using(public.sf_active() and (owner_id=auth.uid() or public.sf_admin())) with check(public.sf_active() and (owner_id=auth.uid() or public.sf_admin()));
drop policy if exists sf_leads_delete on public.sf_leads;
create policy sf_leads_delete on public.sf_leads for delete to authenticated using(public.sf_admin());
drop policy if exists sf_activity_read on public.sf_activities;
create policy sf_activity_read on public.sf_activities for select to authenticated using(public.sf_can_lead(lead_id));
drop policy if exists sf_activity_create on public.sf_activities;
create policy sf_activity_create on public.sf_activities for insert to authenticated with check(owner_id=auth.uid() and public.sf_can_lead(lead_id) and kind in ('note','sms','whatsapp') );
drop policy if exists sf_device_own on public.sf_devices;
create policy sf_device_own on public.sf_devices for all to authenticated using(public.sf_active() and owner_id=auth.uid()) with check(public.sf_active() and owner_id=auth.uid());
drop policy if exists sf_calls_read on public.sf_call_requests;
create policy sf_calls_read on public.sf_call_requests for select to authenticated using(public.sf_active() and owner_id=auth.uid() and public.sf_can_lead(lead_id));
drop policy if exists sf_calls_insert on public.sf_call_requests;
create policy sf_calls_insert on public.sf_call_requests for insert to authenticated with check(public.sf_active() and owner_id=auth.uid() and public.sf_can_lead(lead_id));
drop policy if exists sf_calls_update on public.sf_call_requests;
create policy sf_calls_update on public.sf_call_requests for update to authenticated using(public.sf_active() and owner_id=auth.uid() and public.sf_can_lead(lead_id) and status in ('pending','opened')) with check(public.sf_active() and owner_id=auth.uid() and public.sf_can_lead(lead_id) and status in ('opened','cancelled'));
create or replace function public.sf_touch() returns trigger language plpgsql set search_path='' as $$ begin new.updated_at=now();return new;end; $$;
drop trigger if exists sf_lead_touch on public.sf_leads;
create trigger sf_lead_touch before update on public.sf_leads for each row execute function public.sf_touch();
drop trigger if exists sf_call_touch on public.sf_call_requests;
create trigger sf_call_touch before update on public.sf_call_requests for each row execute function public.sf_touch();
create or replace function public.sf_stage_log() returns trigger language plpgsql security definer set search_path='' as $$ begin if old.stage is distinct from new.stage then insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(coalesce(auth.uid(),new.owner_id),new.id,'stage',new.stage,old.stage||' → '||new.stage);end if;return new;end; $$;
drop trigger if exists sf_stage_log_trigger on public.sf_leads;
create trigger sf_stage_log_trigger after update of stage on public.sf_leads for each row execute function public.sf_stage_log();
create or replace function public.sf_finish_call(p_request uuid,p_outcome text,p_detail text default '') returns void language plpgsql security definer set search_path='' as $$
declare l uuid; begin if not public.sf_active() or p_outcome not in ('Answered','No answer','Busy','Wrong number','Cancelled','Not recorded') then raise exception 'Invalid call outcome'; end if;
update public.sf_call_requests set status='completed',outcome=p_outcome where id=p_request and owner_id=auth.uid() and status in ('pending','opened') and public.sf_can_lead(lead_id) returning lead_id into l;
if l is null then raise exception 'Call already closed or unavailable'; end if;
insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(auth.uid(),l,'call',p_outcome,left(p_detail,10000));end; $$;
-- Both membership changes and lead distribution take the same transaction lock.
create or replace function public.sf_set_member(p_id uuid,p_role text,p_status text) returns void language plpgsql security definer set search_path='' as $$
begin perform pg_advisory_xact_lock(817521);
if p_role not in ('sales','member','admin') or p_status not in ('active','disabled','pending') then raise exception 'Invalid role/status';end if;
if exists(select 1 from public.sf_members where id=p_id and role='admin') then raise exception 'Admin account is protected'; end if;
if p_role='admin' and exists(select 1 from public.sf_members where role='admin') then raise exception 'Only one admin allowed'; end if;
if p_status='active' and (select count(*) from public.sf_members where status='active' and id<>p_id)>=5 then raise exception 'Maximum five active team members';end if;
update public.sf_members set role=p_role,status=p_status where id=p_id;
if not found then raise exception 'Member not found'; end if;
end; $$;
create or replace function public.sf_import(p_source uuid,p_rows jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare sales uuid[]; pos bigint; n int; r record; existing uuid; target uuid; added int:=0; changed int:=0; unchanged int:=0;
begin perform pg_advisory_xact_lock(817521);
if not exists(select 1 from public.sf_sources s join public.sf_members m on m.id=s.owner_id where s.id=p_source and s.enabled and m.status='active') then raise exception 'Source not active'; end if;
select array_agg(id order by created_at,id) into sales from public.sf_members where role='sales' and status='active';n:=coalesce(cardinality(sales),0);
select cursor into pos from public.sf_rotation where id=1 for update;
for r in select * from jsonb_to_recordset(p_rows) as x(source_key text,name text,email text,phone text,company text,custom_fields jsonb) loop
select id into existing from public.sf_leads where source_key=r.source_key;
if existing is null then
 if n=0 then raise exception 'Approve at least one sales member before importing leads';end if;
 target:=sales[(pos % n)::int+1];
 insert into public.sf_leads(owner_id,source_key,source_id,name,email,phone,company,source,custom_fields) values(target,r.source_key,p_source,coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),'Google Sheets',coalesce(r.custom_fields,'{}')) returning id into existing;
 insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(target,existing,'system','assigned','Imported and assigned by round robin');
 pos:=pos+1;added:=added+1;
else
 update public.sf_leads set name=coalesce(r.name,''),email=coalesce(r.email,''),phone=coalesce(r.phone,''),company=coalesce(r.company,''),custom_fields=coalesce(r.custom_fields,'{}') where id=existing and (name,email,phone,company,custom_fields) is distinct from (coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),coalesce(r.custom_fields,'{}'));
 if found then changed:=changed+1;else unchanged:=unchanged+1;end if;
end if;
end loop;
update public.sf_rotation set cursor=pos where id=1;return jsonb_build_object('inserted',added,'updated',changed,'unchanged',unchanged);end; $$;
create or replace function public.sf_assign(p_lead uuid,p_member uuid,p_actor uuid) returns void language plpgsql security definer set search_path='' as $$ begin
perform pg_advisory_xact_lock(817521);
if not exists(select 1 from public.sf_members where id=p_actor and role='admin' and status='active') or not exists(select 1 from public.sf_members where id=p_member and status='active') then raise exception 'Invalid assignment';end if;
update public.sf_leads set owner_id=p_member where id=p_lead and owner_id<>p_member;
if found then update public.sf_call_requests set status='cancelled' where lead_id=p_lead and status in ('pending','opened');insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(p_actor,p_lead,'system','reassigned','Lead reassigned by administrator');end if;end; $$;
revoke all on function public.sf_on_signup(),public.sf_touch(),public.sf_stage_log(),public.sf_active(),public.sf_admin(),public.sf_can_lead(uuid),public.sf_finish_call(uuid,text,text),public.sf_set_member(uuid,text,text),public.sf_import(uuid,jsonb),public.sf_assign(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.sf_active(),public.sf_admin(),public.sf_can_lead(uuid),public.sf_finish_call(uuid,text,text) to authenticated;
grant execute on function public.sf_set_member(uuid,text,text),public.sf_import(uuid,jsonb),public.sf_assign(uuid,uuid,uuid) to service_role;
do $$ declare t text; begin if exists(select 1 from pg_publication where pubname='supabase_realtime') then foreach t in array array['sf_leads','sf_call_requests','sf_activities'] loop if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename=t) then execute format('alter publication supabase_realtime add table public.%I',t);end if;end loop;end if;end $$;
commit;
