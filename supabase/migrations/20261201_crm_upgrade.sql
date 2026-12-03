-- Apply once in Supabase SQL Editor after the existing schema.sql.
-- Additive upgrade: existing members, leads, sources and activities are retained.
begin;

alter table public.sf_leads add column if not exists priority text not null default 'normal';
alter table public.sf_leads add column if not exists tags text[] not null default '{}';
alter table public.sf_leads add column if not exists deal_value numeric(14,2);
alter table public.sf_leads add column if not exists last_contacted_at timestamptz;
alter table public.sf_leads drop constraint if exists sf_leads_priority_check;
alter table public.sf_leads add constraint sf_leads_priority_check check (priority in ('hot','warm','cold','high','normal'));
alter table public.sf_leads drop constraint if exists sf_leads_stage_check;
alter table public.sf_leads add constraint sf_leads_stage_check check (stage in ('new','contacted','interested','qualified','follow_up','proposal','negotiation','won','lost'));
alter table public.sf_leads drop constraint if exists sf_leads_deal_value_nonnegative;
alter table public.sf_leads add constraint sf_leads_deal_value_nonnegative check (deal_value is null or deal_value >= 0);
create index if not exists sf_leads_follow_up on public.sf_leads(follow_up_at) where follow_up_at is not null;
create index if not exists sf_leads_tags on public.sf_leads using gin(tags);
grant update(priority,tags,deal_value) on public.sf_leads to authenticated;

alter table public.sf_activities add column if not exists metadata jsonb not null default '{}';
alter table public.sf_activities drop constraint if exists sf_activities_kind_check;
alter table public.sf_activities add constraint sf_activities_kind_check check (kind in ('call','email','sms','whatsapp','note','stage','system','follow_up','priority','tags','assignment'));
alter table public.sf_call_requests add column if not exists duration_seconds integer;
alter table public.sf_call_requests drop constraint if exists sf_call_requests_duration_check;
alter table public.sf_call_requests add constraint sf_call_requests_duration_check check(duration_seconds is null or duration_seconds between 0 and 86400);

create table if not exists public.sf_notes (
 id uuid primary key default gen_random_uuid(),
 lead_id uuid not null references public.sf_leads(id) on delete cascade,
 author_id uuid not null references public.sf_members(id),
 body text not null check(length(body) >= 1),
 pinned boolean not null default false,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists sf_notes_lead_created on public.sf_notes(lead_id,pinned desc,created_at desc);
insert into public.sf_notes(lead_id,author_id,body,created_at,updated_at)
select l.id,l.owner_id,l.notes,l.created_at,l.updated_at from public.sf_leads l
where btrim(l.notes)<>'' and not exists(select 1 from public.sf_notes n where n.lead_id=l.id and n.body=l.notes);

create table if not exists public.sf_followups (
 id uuid primary key default gen_random_uuid(),
 lead_id uuid not null references public.sf_leads(id) on delete cascade,
 owner_id uuid not null references public.sf_members(id),
 created_by uuid not null references public.sf_members(id),
 title text not null check(length(title) between 1 and 200),
 description text not null default '',
 channel text not null default 'call' check(channel in ('call','email','whatsapp','sms','other')),
 due_at timestamptz not null,
 status text not null default 'pending' check(status in ('pending','completed','cancelled')),
 completed_at timestamptz,
 reminded_at timestamptz,
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists sf_followups_owner_due on public.sf_followups(owner_id,status,due_at);
create index if not exists sf_followups_lead on public.sf_followups(lead_id,created_at desc);
alter table public.sf_followups add column if not exists reminded_at timestamptz;
insert into public.sf_followups(lead_id,owner_id,created_by,title,channel,due_at,created_at)
select l.id,l.owner_id,l.owner_id,'Existing follow-up','call',l.follow_up_at,l.created_at from public.sf_leads l
where l.follow_up_at is not null and not exists(select 1 from public.sf_followups f where f.lead_id=l.id and f.due_at=l.follow_up_at and f.title='Existing follow-up');

create table if not exists public.sf_templates (
 id uuid primary key default gen_random_uuid(),
 owner_id uuid not null references public.sf_members(id) on delete cascade,
 channel text not null check(channel in ('email','sms','whatsapp')),
 name text not null check(length(name) between 1 and 100),
 subject text not null default '',
 body text not null check(length(body) between 1 and 15000),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create index if not exists sf_templates_owner on public.sf_templates(owner_id,channel,name);

create table if not exists public.sf_preferences (
 owner_id uuid primary key references public.sf_members(id) on delete cascade,
 lead_view text not null default 'table' check(lead_view in ('table','cards','compact')),
 theme text not null default 'light' check(theme in ('light','dark')),
 columns text[] not null default array['name','contact','company','owner','stage','priority','source','follow_up_at','created_at'],
 sort_key text not null default 'created_at',
 sort_direction text not null default 'desc' check(sort_direction in ('asc','desc')),
 saved_views jsonb not null default '[]',
 time_zone text not null default 'Asia/Kolkata',
 notify_mentions boolean not null default true,
 notify_followups boolean not null default true,
 updated_at timestamptz not null default now()
);
alter table public.sf_preferences add column if not exists columns text[] not null default array['name','contact','company','owner','stage','priority','source','follow_up_at','created_at'];
alter table public.sf_preferences add column if not exists sort_key text not null default 'created_at';
alter table public.sf_preferences add column if not exists sort_direction text not null default 'desc';
alter table public.sf_preferences add column if not exists saved_views jsonb not null default '[]';
alter table public.sf_preferences add column if not exists time_zone text not null default 'Asia/Kolkata';

create table if not exists public.sf_notifications (
 id uuid primary key default gen_random_uuid(),
 recipient_id uuid not null references public.sf_members(id) on delete cascade,
 actor_id uuid references public.sf_members(id) on delete set null,
 lead_id uuid references public.sf_leads(id) on delete cascade,
 kind text not null check(kind in ('mention','follow_up')),
 detail text not null default '',
 read_at timestamptz,
 created_at timestamptz not null default now()
);
create index if not exists sf_notifications_recipient on public.sf_notifications(recipient_id,read_at,created_at desc);

do $$ declare t text; begin
 foreach t in array array['sf_notes','sf_followups','sf_templates','sf_preferences','sf_notifications'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated',t);
  execute format('grant all on public.%I to service_role',t);
 end loop;
end $$;

grant select,delete on public.sf_notes,public.sf_followups,public.sf_templates to authenticated;
grant insert(lead_id,author_id,body) on public.sf_notes to authenticated;
grant insert(lead_id,owner_id,created_by,title,description,channel,due_at) on public.sf_followups to authenticated;
grant insert(owner_id,channel,name,subject,body) on public.sf_templates to authenticated;
grant update(body,pinned) on public.sf_notes to authenticated;
grant update(title,description,channel,due_at,status,completed_at) on public.sf_followups to authenticated;
grant update(name,subject,body) on public.sf_templates to authenticated;
grant select,insert,update on public.sf_preferences to authenticated;
grant select,update(read_at) on public.sf_notifications to authenticated;

create policy sf_notes_read on public.sf_notes for select to authenticated using(public.sf_can_lead(lead_id));
create policy sf_notes_create on public.sf_notes for insert to authenticated with check(author_id=auth.uid() and public.sf_can_lead(lead_id));
create policy sf_notes_edit on public.sf_notes for update to authenticated using(public.sf_can_lead(lead_id) and (author_id=auth.uid() or public.sf_admin())) with check(public.sf_can_lead(lead_id) and (author_id=auth.uid() or public.sf_admin()));
create policy sf_notes_delete on public.sf_notes for delete to authenticated using(public.sf_can_lead(lead_id) and (author_id=auth.uid() or public.sf_admin()));

create policy sf_followups_read on public.sf_followups for select to authenticated using(public.sf_can_lead(lead_id));
create policy sf_followups_create on public.sf_followups for insert to authenticated with check(
 created_by=auth.uid() and public.sf_can_lead(lead_id) and
 owner_id=(select l.owner_id from public.sf_leads l where l.id=lead_id)
);
create policy sf_followups_edit on public.sf_followups for update to authenticated using(public.sf_can_lead(lead_id)) with check(
 public.sf_can_lead(lead_id) and owner_id=(select l.owner_id from public.sf_leads l where l.id=lead_id)
);
create policy sf_followups_delete on public.sf_followups for delete to authenticated using(public.sf_can_lead(lead_id));

create policy sf_templates_own on public.sf_templates for all to authenticated using(owner_id=auth.uid() and public.sf_active()) with check(owner_id=auth.uid() and public.sf_active());
create policy sf_preferences_own on public.sf_preferences for all to authenticated using(owner_id=auth.uid() and public.sf_active()) with check(owner_id=auth.uid() and public.sf_active());
create policy sf_notifications_read on public.sf_notifications for select to authenticated using(recipient_id=auth.uid() and public.sf_active());
create policy sf_notifications_update on public.sf_notifications for update to authenticated using(recipient_id=auth.uid() and public.sf_active()) with check(recipient_id=auth.uid() and public.sf_active());
drop policy if exists sf_activity_create on public.sf_activities;
create policy sf_activity_create on public.sf_activities for insert to authenticated with check(owner_id=auth.uid() and public.sf_can_lead(lead_id) and kind in ('sms','whatsapp'));

create or replace function public.sf_audit_lead() returns trigger language plpgsql security definer set search_path='' as $$
declare actor uuid := coalesce(auth.uid(),new.owner_id);
begin
 if old.priority is distinct from new.priority then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
  values(actor,new.id,'priority','changed','Priority changed',jsonb_build_object('before',old.priority,'after',new.priority));
 end if;
 if old.tags is distinct from new.tags then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
  values(actor,new.id,'tags','changed','Tags updated',jsonb_build_object('before',old.tags,'after',new.tags));
 end if;
 if old.follow_up_at is distinct from new.follow_up_at then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
  values(actor,new.id,'follow_up',case when new.follow_up_at is null then 'cancelled' else 'scheduled' end,'Lead follow-up updated',
  jsonb_build_object('before',old.follow_up_at,'after',new.follow_up_at));
 end if;
 return new;
end; $$;
drop trigger if exists sf_audit_lead_trigger on public.sf_leads;
create trigger sf_audit_lead_trigger after update of priority,tags,follow_up_at on public.sf_leads for each row execute function public.sf_audit_lead();

create or replace function public.sf_note_audit() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(coalesce(auth.uid(),old.author_id),old.lead_id,'note','deleted','Internal note deleted');
  return old;
 end if;
 if tg_op='UPDATE' then
  new.updated_at=now();
  if old.body is distinct from new.body then
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
   values(coalesce(auth.uid(),new.author_id),new.lead_id,'note','edited',left(new.body,500),jsonb_build_object('note_id',new.id));
  end if;
  return new;
 end if;
 insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
 values(new.author_id,new.lead_id,'note','added',left(new.body,500),jsonb_build_object('note_id',new.id));
 return new;
end; $$;
drop trigger if exists sf_note_before on public.sf_notes;
create trigger sf_note_before before insert or update or delete on public.sf_notes for each row execute function public.sf_note_audit();

create or replace function public.sf_followup_audit() returns trigger language plpgsql security definer set search_path='' as $$
declare changed boolean:=false;
begin
 new.updated_at=now();
 if tg_op='INSERT' then changed:=true;
 elsif old.status is distinct from new.status or old.due_at is distinct from new.due_at then
  changed:=true;
  if old.due_at is distinct from new.due_at then new.reminded_at=null; end if;
 end if;
 if changed then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
  values(coalesce(auth.uid(),new.created_by),new.lead_id,'follow_up',
   case when new.status='completed' then 'completed' when new.status='cancelled' then 'cancelled' when tg_op='INSERT' then 'scheduled' else 'rescheduled' end,
   new.title,jsonb_build_object('due_at',new.due_at,'channel',new.channel));
 end if;
 return new;
end; $$;
drop trigger if exists sf_followup_before on public.sf_followups;
create trigger sf_followup_before before insert or update on public.sf_followups for each row execute function public.sf_followup_audit();

create or replace function public.sf_activity_contact() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if (new.kind='email' and new.status='accepted')
 or (new.kind='call' and new.status in ('Answered','No answer','No Answer','Busy','Not Reachable','Wrong number','Wrong Number','Interested','Not Interested','Call Back Requested'))
 or (new.kind in ('sms','whatsapp') and new.status in ('Sent (manual)','Replied (manual)')) then
  update public.sf_leads set last_contacted_at=new.created_at where id=new.lead_id
  and (last_contacted_at is null or last_contacted_at < new.created_at);
 end if;
 return new;
end; $$;
drop trigger if exists sf_activity_contact_trigger on public.sf_activities;
create trigger sf_activity_contact_trigger after insert or update of status on public.sf_activities for each row execute function public.sf_activity_contact();
update public.sf_leads l set last_contacted_at=history.last_at
from (select lead_id,max(created_at) as last_at from public.sf_activities where
 (kind='email' and status='accepted') or
 (kind='call' and status in ('Answered','No answer','No Answer','Busy','Not Reachable','Wrong number','Wrong Number','Interested','Not Interested','Call Back Requested')) or
 (kind in ('sms','whatsapp') and status in ('Sent (manual)','Replied (manual)'))
 group by lead_id) history
where l.id=history.lead_id and (l.last_contacted_at is null or l.last_contacted_at<history.last_at);

revoke all on function public.sf_audit_lead(),public.sf_note_audit(),public.sf_followup_audit(),public.sf_activity_contact() from public,anon,authenticated;

create or replace function public.sf_emit_due_notifications() returns integer language plpgsql security definer set search_path='' as $$
declare f record; emitted integer:=0;
begin
 for f in select x.id,x.lead_id,x.owner_id,x.title from public.sf_followups x
  where x.status='pending' and x.due_at<=now() and x.reminded_at is null
  for update skip locked loop
  if coalesce((select p.notify_followups from public.sf_preferences p where p.owner_id=f.owner_id),true) then
   insert into public.sf_notifications(recipient_id,lead_id,kind,detail)
   values(f.owner_id,f.lead_id,'follow_up','Follow-up due: '||f.title);
   emitted:=emitted+1;
  end if;
  update public.sf_followups set reminded_at=now() where id=f.id;
 end loop;
 return emitted;
end; $$;
revoke all on function public.sf_emit_due_notifications() from public,anon,authenticated;
grant execute on function public.sf_emit_due_notifications() to service_role;

create or replace function public.sf_call_request_audit() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='INSERT' then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(new.owner_id,new.lead_id,'call','requested','Call requested on mobile; dialer not yet opened');
 elsif new.status='opened' and old.status is distinct from new.status then
  insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(new.owner_id,new.lead_id,'call','opened','Phone dialer opened; connection not verified');
 end if;
 return new;
end; $$;
drop trigger if exists sf_call_request_audit_trigger on public.sf_call_requests;
create trigger sf_call_request_audit_trigger after insert or update of status on public.sf_call_requests for each row execute function public.sf_call_request_audit();

create or replace function public.sf_finish_call_v2(p_request uuid,p_outcome text,p_detail text default '',p_duration integer default null,p_interest text default null,p_stage text default null,p_follow_up timestamptz default null)
returns void language plpgsql security definer set search_path='' as $$
declare l uuid; lead_owner uuid;
begin
 if not public.sf_active() or p_outcome not in ('Answered','No Answer','Busy','Not Reachable','Wrong Number','Interested','Not Interested','Call Back Requested','Cancelled') then raise exception 'Invalid call outcome'; end if;
 if p_duration is not null and (p_duration<0 or p_duration>86400) then raise exception 'Invalid duration'; end if;
 if p_interest is not null and p_interest not in ('hot','warm','cold','none') then raise exception 'Invalid interest level'; end if;
 if p_stage is not null and p_stage not in ('new','contacted','interested','qualified','follow_up','proposal','negotiation','won','lost') then raise exception 'Invalid stage'; end if;
 update public.sf_call_requests set status='completed',outcome=p_outcome,duration_seconds=p_duration
 where id=p_request and owner_id=auth.uid() and status in ('pending','opened') and public.sf_can_lead(lead_id)
 returning lead_id into l;
 if l is null then raise exception 'Call already closed or unavailable'; end if;
 select owner_id into lead_owner from public.sf_leads where id=l;
 insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
 values(auth.uid(),l,'call',p_outcome,left(coalesce(p_detail,''),10000),jsonb_build_object('duration_seconds',p_duration,'interest',p_interest));
 if p_stage is not null then update public.sf_leads set stage=p_stage where id=l; end if;
 if p_follow_up is not null then
  insert into public.sf_followups(lead_id,owner_id,created_by,title,channel,due_at)
  values(l,lead_owner,auth.uid(),'Call back','call',p_follow_up);
 end if;
end; $$;
revoke all on function public.sf_finish_call_v2(uuid,text,text,integer,text,text,timestamptz) from public,anon,authenticated;
grant execute on function public.sf_finish_call_v2(uuid,text,text,integer,text,text,timestamptz) to authenticated;
revoke all on function public.sf_call_request_audit() from public,anon,authenticated;

-- Keep round-robin when Sales members exist; use the active admin only as fallback.
create or replace function public.sf_import(p_source uuid,p_rows jsonb) returns jsonb language plpgsql security definer set search_path='' as $$
declare sales uuid[]; pos bigint; n int; r record; existing uuid; target uuid; added int:=0; changed int:=0; unchanged int:=0;
begin
 perform pg_advisory_xact_lock(817521);
 if not exists(select 1 from public.sf_sources s join public.sf_members m on m.id=s.owner_id where s.id=p_source and s.enabled and m.status='active') then raise exception 'Source not active'; end if;
 select array_agg(id order by created_at,id) into sales from public.sf_members where role='sales' and status='active';
 if coalesce(cardinality(sales),0)=0 then select array_agg(id order by created_at,id) into sales from public.sf_members where role='admin' and status='active'; end if;
 n:=coalesce(cardinality(sales),0);
 if n=0 then raise exception 'Activate an administrator or sales member before importing leads'; end if;
 select cursor into pos from public.sf_rotation where id=1 for update;
 for r in select * from jsonb_to_recordset(p_rows) as x(source_key text,name text,email text,phone text,company text,custom_fields jsonb) loop
  select id into existing from public.sf_leads where source_key=r.source_key;
  if existing is null then
   target:=sales[(pos % n)::int+1];
   insert into public.sf_leads(owner_id,source_key,source_id,name,email,phone,company,source,custom_fields)
   values(target,r.source_key,p_source,coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),'Google Sheets',coalesce(r.custom_fields,'{}'))
   returning id into existing;
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(target,existing,'system','assigned','Imported and assigned by round robin');
   pos:=pos+1;added:=added+1;
  else
   update public.sf_leads set name=coalesce(r.name,''),email=coalesce(r.email,''),phone=coalesce(r.phone,''),company=coalesce(r.company,''),custom_fields=coalesce(r.custom_fields,'{}')
   where id=existing and (name,email,phone,company,custom_fields) is distinct from
   (coalesce(r.name,''),coalesce(r.email,''),coalesce(r.phone,''),coalesce(r.company,''),coalesce(r.custom_fields,'{}'));
   if found then changed:=changed+1;else unchanged:=unchanged+1;end if;
  end if;
 end loop;
 update public.sf_rotation set cursor=pos where id=1;
 return jsonb_build_object('inserted',added,'updated',changed,'unchanged',unchanged);
end; $$;
revoke all on function public.sf_import(uuid,jsonb) from public,anon,authenticated;
grant execute on function public.sf_import(uuid,jsonb) to service_role;

create or replace function public.sf_assign(p_lead uuid,p_member uuid,p_actor uuid) returns void language plpgsql security definer set search_path='' as $$
declare previous_owner uuid;
begin
 perform pg_advisory_xact_lock(817521);
 if not exists(select 1 from public.sf_members where id=p_actor and role='admin' and status='active')
 or not exists(select 1 from public.sf_members where id=p_member and status='active') then raise exception 'Invalid assignment'; end if;
 select owner_id into previous_owner from public.sf_leads where id=p_lead for update;
 if previous_owner is null then raise exception 'Lead not found'; end if;
 if previous_owner=p_member then return; end if;
 update public.sf_leads set owner_id=p_member where id=p_lead;
 update public.sf_followups set owner_id=p_member,reminded_at=null where lead_id=p_lead and status='pending';
 update public.sf_call_requests set status='cancelled' where lead_id=p_lead and status in ('pending','opened');
 insert into public.sf_activities(owner_id,lead_id,kind,status,detail,metadata)
 values(p_actor,p_lead,'assignment','reassigned','Lead reassigned by administrator',jsonb_build_object('before',previous_owner,'after',p_member));
end; $$;
revoke all on function public.sf_assign(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.sf_assign(uuid,uuid,uuid) to service_role;

commit;
