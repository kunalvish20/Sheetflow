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
-- Expected: one row with access_ready = true.
select exists(select 1 from information_schema.columns where table_schema='public' and table_name='sf_members' and column_name='access') and to_regprocedure('public.sf_may(uuid,text)') is not null as access_ready;
