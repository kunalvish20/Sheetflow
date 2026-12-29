-- Meetings recorded by Fathom: transcript, summary, action items and insights, linked to leads.
-- Run once, after 20261231_employee_access.sql. Additive and safe to run again.
begin;
create table if not exists public.sf_fathom(
 id int primary key default 1 check(id=1), webhook_id text, webhook_secret text, last_sync timestamptz, sync_at timestamptz not null default 'epoch', last_error text not null default '', updated_at timestamptz not null default now()
);
insert into public.sf_fathom(id) values(1) on conflict do nothing;
create table if not exists public.sf_fathom_meetings(
 id uuid primary key default gen_random_uuid(), recording_id bigint not null unique, title text not null, url text not null default '', meeting_url text, started_at timestamptz not null, ended_at timestamptz,
 language text not null default '', recorded_by text not null default '', people uuid[] not null default '{}', invitees jsonb not null default '[]', transcript jsonb, summary text not null default '', action_items jsonb not null default '[]',
 lead_id uuid references public.sf_leads(id) on delete set null, meeting_id uuid references public.sf_meetings(id) on delete set null, linked_by text check(linked_by in ('link','guest','email','person')), hidden_at timestamptz,
 insights jsonb, ai_status text not null default 'none' check(ai_status in ('none','queued','done','failed')), ai_error text not null default '', ai_attempts int not null default 0, ai_next timestamptz not null default now(), ai_at timestamptz, created_at timestamptz not null default now()
);
create index if not exists sf_fathom_meetings_started on public.sf_fathom_meetings(started_at desc);
create index if not exists sf_fathom_meetings_lead on public.sf_fathom_meetings(lead_id,started_at desc);
create index if not exists sf_fathom_meetings_people on public.sf_fathom_meetings using gin(people);
create index if not exists sf_fathom_meetings_jobs on public.sf_fathom_meetings(ai_next) where ai_status='queued';
-- No browser policies on purpose: every read goes through the permission-checked API.
do $$ declare t text; begin foreach t in array array['sf_fathom','sf_fathom_meetings'] loop
 execute format('alter table public.%I enable row level security',t); execute format('revoke all on public.%I from public,anon,authenticated',t); execute format('grant all on public.%I to service_role',t);
end loop; end $$;
commit;
notify pgrst,'reload schema';
-- Expected: one row, fathom_ready = true.
select to_regclass('public.sf_fathom_meetings') is not null as fathom_ready;
