# Database

Run order for a new project: `schema.sql`, then `20261201_crm_upgrade.sql`, `20261226_bug_fixes.sql`, `20261228_v3_platform.sql`. For an existing workspace run only the ones you have not run yet. Take a Supabase backup first.

## How records connect
- `sf_leads` is the single record for a person. Contacts is a view over leads, grouped by phone or email, so nothing is stored twice.
- `sf_companies` is filled from each lead's company name.
- `sf_lists` ↔ `sf_list_leads` and `sf_campaigns` ↔ `sf_campaign_leads` link leads without copying them.
- `sf_pipelines` → `sf_stages` → `sf_deals`. A lead can have several deals. Its first ("primary") deal and the lead's status update each other.
- `sf_deal_history` keeps every stage and pipeline move. `sf_activities` is the lead timeline. `sf_audit` is the workspace log.
- `sf_meetings`, `sf_tasks`, `sf_followups` hold work. `sf_delegations` records who handed what to whom. `sf_collaborators` gives a teammate access.
- `sf_imports`, `sf_import_rows`, `sf_sync_runs` hold import and sync history. `sf_outbox` holds emails waiting to be sent.

## Access
- New tables have row-level security on and **no** browser policies. Only the API server reads them, after checking permissions.
- Leads, notes, follow-ups and activities are still readable from the browser, limited by row-level security.
- A person sees a lead if they own it, manage the owner's team, are admin, were added to it, have access to one of its lists, own one of its deals, or have open work on it. Access through a task, meeting or follow-up ends when that work ends.
- One deployment is one company. There is no multi-company separation.

## What the v3 migration changes in existing tables
Adds columns to `sf_leads`, `sf_members`, `sf_sources`, `sf_notifications`, `sf_preferences`; adds the `manager` role; replaces some functions and policies; creates one deal for each existing lead. It deletes nothing and can be run twice.

## Going back
The older app version still works after this migration, so to go back, redeploy the older code. Leave the new tables in place. To remove them completely, restore the backup you took before the migration.
