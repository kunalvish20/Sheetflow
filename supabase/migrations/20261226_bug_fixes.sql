-- Run once in Supabase SQL Editor, after 20261201_crm_upgrade.sql and before deploying the matching app version.
-- Safe to re-run. No leads, notes or follow-ups are removed.
begin;

-- 1. "Add lead" sends priority and deal value, but only UPDATE was granted on those columns.
grant insert(priority,tags,deal_value) on public.sf_leads to authenticated;

-- 2. Deleting a lead cascades to its notes. Logging those deletions against the
--    already-deleted lead broke the foreign key and blocked the whole delete.
create or replace function public.sf_note_audit() returns trigger language plpgsql security definer set search_path='' as $$
begin
 if tg_op='DELETE' then
  if exists(select 1 from public.sf_leads where id=old.lead_id) then
   insert into public.sf_activities(owner_id,lead_id,kind,status,detail) values(coalesce(auth.uid(),old.author_id),old.lead_id,'note','deleted','Internal note deleted');
  end if;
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
revoke all on function public.sf_note_audit() from public,anon,authenticated;

-- 3. Copy notes saved through the old edit form into the notes list shown on the profile.
insert into public.sf_notes(lead_id,author_id,body)
select l.id,l.owner_id,l.notes from public.sf_leads l
where btrim(l.notes)<>'' and not exists(select 1 from public.sf_notes n where n.lead_id=l.id and n.body=l.notes);

commit;

-- 4. Check due follow-ups every minute inside Supabase instead of once a day on Vercel.
--    Scheduling the same job name again updates it, so this does not create duplicates.
create extension if not exists pg_cron;
select cron.schedule('sheetflow-follow-up-reminders','* * * * *','select public.sf_emit_due_notifications()');

-- Expected result: add_lead_fixed = true and reminder_job_active = true.
select has_column_privilege('authenticated','public.sf_leads','priority','INSERT') as add_lead_fixed,
 (select active from cron.job where jobname='sheetflow-follow-up-reminders') as reminder_job_active;
