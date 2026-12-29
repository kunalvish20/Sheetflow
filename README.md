# SheetFlow CRM v3

A private sales workspace for one company: React and Vite, Express, Supabase (Auth, Postgres, row-level security, Storage), Google Sheets, Google Calendar and Meet, and SMTP or Resend email.

## Try it with made-up data

```powershell
npm install
npm run demo
```

Open http://localhost:5199. The sign-in details are printed in the terminal. The demo runs on an in-memory database and never contacts your Supabase, Google or email accounts. Everything resets when you stop it.

## Upgrade an existing v2 workspace

1. Take a backup in Supabase.
2. In Supabase → SQL Editor, run `supabase/migrations/20261228_v3_platform.sql` once. Run the two older migrations first if you have not.
3. Run `npm install`, then `npm run dev`, and open http://localhost:5173.
4. Optional: follow [docs/GOOGLE_SETUP.md](docs/GOOGLE_SETUP.md) for real Meet links.

Existing leads, notes, follow-ups, sheets, users and SMTP settings are kept. Each existing lead gets one deal in the General Sales pipeline. See [docs/DATABASE.md](docs/DATABASE.md).

## What is where

| Area | Use it for |
|---|---|
| Data dump | Import Excel, CSV, pasted rows or Google Sheets. Cleans phones to +91, checks duplicates, previews, keeps error reports |
| Lead lists | Named groups such as "December cold leads" |
| All leads | Every lead. Filters, saved views, bulk assign |
| Campaigns | Where leads came from, cost and revenue |
| Pipelines | Separate pipelines, each as board, table, list, charts, calendar or timeline |
| Meetings, Calendar | Scheduling, Meet links, `/meet/company-client` links, outcomes, notes |
| Tasks and follow-ups | Own, team and client work, repeating tasks |
| Team collaboration | Handover, leave cover, accept or decline, workload |
| Resources | Files, links and articles with versions and access |
| Reports, Audit log | Sales, campaign, team and meeting reports; change history |

**Lists, campaigns and pipelines are different things.** A list is a group. A campaign is a source. A pipeline is the sales process. One lead can be in all three without being copied.

## Roles

| Role | Sees | Can do by default |
|---|---|---|
| Administrator | Everything | Everything |
| Sales manager | Own and managed team's records | Assign, campaigns, lists, import, export, resources |
| Salesperson | Own and shared records | Assign and hand over own leads, lists, import, export |
| Member | Own and shared records | Basic work; not in lead rotation |

Add people and set access in **Manage → Employees and access**: per role, or per person for each page, each action, whose work they see, and restricted pipelines, lists and chat groups. No SQL is needed per employee. The seat limit (5 at first) is in Settings → Workspace. Steps: [docs/EMPLOYEES.md](docs/EMPLOYEES.md).

## Checks

```powershell
npm test
npm run test:render
npm run build
```

`npm test` runs the real SQL and API on an in-memory database. Google and email are mocks in these tests.

## Speed

Pages show the last known data at once and refresh it in the background. After sign-in, the other pages load quietly so they are ready when you open them. The development server (`npm run dev`) is slower than the real build. For daily use on one computer:

```powershell
npm run build
npm start
```

Then open http://localhost:8787. The first sign-in still depends on your internet connection and the distance to your Supabase region.

On Vercel the API runs in Mumbai (`regions` in `vercel.json`). If your team or Supabase project is elsewhere, change it to the closest Vercel region.

## Customize a pipeline

Pipelines → Customize lets each person choose and order the views, the fields on the board, table and list, field names, row height and visible stages. Changes save by themselves and only that person sees them, on every device. People who can manage pipelines can choose **Set for team** to make their layout the default, and may replace everyone's own layouts. Stages, colors and new fields belong to the pipeline itself: use Edit pipeline.

## Meeting alerts

Five minutes before a meeting, the person attending gets a popup with a Join button and a sound, while SheetFlow is open in a tab. After allowing notifications they also get one when they are in another tab or app. Try it with Settings → My preferences → Test alert. Phones often pause background tabs, so an alert there is only certain while SheetFlow is on screen. Nothing is shown when SheetFlow is closed.

## Limits to know

- Actual Meet attendance, recordings and transcripts are not read from Google. Your team marks each meeting completed or no-show.
- Browsers cannot confirm that a call, WhatsApp or SMS really happened. Record the outcome by hand.
- Imports take up to 20,000 rows and 15 MB at a time; exports up to 10,000 rows.
- The board, calendar, timeline and per-person charts load up to 500 deals at once. Column totals always include all deals.
- On Vercel's free plan, scheduled work such as email notifications and sheet sync runs once a day. In-app reminders still run every minute through Supabase `pg_cron`. Use an always-on Node host for frequent email and sync.

The sections below are the original v2 setup guide and still apply.

---

## v2 setup guide

A private five-seat team workspace: React/Vite, Express, Supabase Auth/Postgres/RLS/Realtime, Google Sheets and optional Gmail SMTP or Resend. Each person has their own login. One workspace per deployment (not a public multi-tenant SaaS). The administrator can see and reassign all leads; sales and non-sales members see their own assigned leads. New sheet leads are distributed to active Sales members only, using a persistent database cursor and transaction lock.

## Quick start (Windows PowerShell)

1. Use Node.js 22 LTS and a **dedicated Supabase project**. Go to https://supabase.com/dashboard and create a project. Open SQL Editor → New query. Paste and run the entire `supabase/schema.sql` file. It creates the `sf_*` tables, signup trigger, RLS, RPCs and Realtime configuration. This v2 uses separate tables from v1; old lead data is not automatically migrated.
2. Under project API keys / Connect, obtain the project URL, publishable/anon key, and server-only legacy `service_role` key. Authentication → sign-in providers: enable Email and allow signups. Keep email confirmation enabled; configure Auth site URL / redirect URLs for the deployed CRM, and SMTP for reliable signup email delivery if needed. Pending users cannot read workspace data.
3. Extract the ZIP and open the folder in VS Code. In PowerShell run:

```powershell
Copy-Item .env.example .env
npm install
```

4. Edit `.env` with the credentials below. Use a quoted PEM key with escaped `\n` if pasting from Google JSON. Never expose the service role key or private key to frontend code, Git, or another user.
The API server and admin setup also load `.env.local` when present, with `.env.local` taking precedence over `.env`. Existing process environment variables take priority over both files.

5. Set `ADMIN_EMAIL` in your local environment file, then run `npm run setup:admin`. Enter the administrator password at the hidden prompt (not in a file). This creates and activates the administrator in Supabase Auth. If the email already exists, the script stops and prints a SQL promotion command: verify that you own that account before running the command in SQL Editor. The existing password is not reset. If setup has already run, it does not create another admin. Use a fresh strong password. No password is bundled in the project.
6. Run `npm run dev`. Open http://localhost:5173. Sign in as the admin. The API runs on port 8787, Vite proxies `/api`. For macOS/Linux use `cp .env.example .env` instead of `Copy-Item`.

## ENV (deployment-wide only)

| Variable | Required | Source |
|---|---|---|
| VITE_SUPABASE_URL | Yes | Supabase project URL |
| VITE_SUPABASE_ANON_KEY | Yes | Supabase publishable / legacy anon key |
| SUPABASE_SERVICE_ROLE_KEY | Yes | Supabase legacy service_role key, server only |
| GOOGLE_SERVICE_ACCOUNT_EMAIL | For Sheets | Google service-account JSON `client_email` |
| GOOGLE_PRIVATE_KEY | For Sheets | Google service-account JSON `private_key` |
| RESEND_API_KEY | For direct email | https://resend.com/api-keys |
| EMAIL_FROM | For direct email | Verified sender e.g. `Sales <sales@example.com>` |
| ADMIN_EMAIL | Bootstrap | Your administrator's email address |
| SYNC_INTERVAL_SECONDS | Optional | Default/minimum 60 seconds |
| PORT | Optional | Default 8787 |
| CRON_SECRET | Vercel scheduled sync | Long random secret used to authenticate `/api/cron` |

No spreadsheet ID, range, or per-user credentials in ENV. No Twilio. Individual credentials live in Supabase Auth, not in the project. The configured email sender is shared across the workspace.

## Five-person team setup

- Admin opens **Employees and access → Add employee** and sends the one-time link. The employee opens it, chooses a password and is in.
- A teammate can also click **Create account** alone. That account sees nothing until the admin approves it on the same page. The workspace has five active seats **including the administrator**. Suggested setup: 1 Admin, 3 Sales, 1 Member. Sales is included in the rotation. Member is not. Users may sign up while all seats are full, but cannot be activated until a seat is available.
- Approve Sales accounts before connecting/syncing sheets. After the CRM upgrade migration, the active administrator receives imported leads when no Sales account is active; Sales members take over round-robin distribution when activated.
- Admin can filter leads by assignee, see counts in Team, and reassign a lead from its profile. Changing a member's status or role does not silently reassign old leads; admin can reassign them. Disabling a member immediately blocks data access via RLS; the UI may take a few seconds to return to the gate.

## One-time Google API setup (administrator)

1. Create/select a Google Cloud project: https://console.cloud.google.com/projectcreate
2. Enable Sheets API: https://console.cloud.google.com/apis/library/sheets.googleapis.com
3. Create a dedicated service account: https://console.cloud.google.com/iam-admin/serviceaccounts. It does not need broad project IAM access for reading explicitly shared sheets.
4. Create a JSON key from service account → Keys → Add key → Create new key. Copy `client_email` and `private_key` into `.env`. Some organizations prohibit key creation; contact their administrator. Restart the Node app after env changes.
5. Keep this service account dedicated to this CRM. All approved sources are shared team lead pools; do not share personal/private spreadsheets with this service account. It has Viewer access only to the files explicitly shared with it. This is a service-account connection, not per-user Google OAuth.

## Each teammate connects a spreadsheet from the dashboard

1. Open **Settings → Connect a Google Sheet**. Copy the displayed service-account email.
2. In Google Sheets, click Share and grant that email Viewer access. Do not make the file public.
3. Enter a connection name, the spreadsheet URL (or spreadsheet ID), and the exact tab name (e.g. `Leads`). Click Connect spreadsheet. Multiple sheets/tabs can be connected. Same spreadsheet + tab can only be registered once in the workspace.
4. Admin-created sources are enabled immediately. Employee-created sources are pending until the admin opens Settings → Connected sources → Approve / enable. This prevents accidental import of a wrong shared sheet. Any approved source distributes leads across the active sales team, regardless of who connected it.
5. Click Sync now, or allow the Node server's periodic sync. The server must be running; keep it deployed on an always-on host for unattended imports. A temporary failure appears on the source card; correct the sheet sharing, tab or mapping and retry. A 20-second per-source cooldown avoids repeated requests.
6. Row 1 must contain unique nonempty headers. Sample: `Lead ID | Full Name | Phone | Email | Company | City | Budget | Requirement`. Use a stable unique Lead ID and plain-text phone values (international country code for WhatsApp). `example-leads.csv` contains fictitious data for a trial.

### Dynamic columns and duplicate handling

Common fields are mapped automatically. Source card → Column mapping allows exact header overrides; blank = auto, `__none__` = disabled. Extra fields are stored in JSONB and shown in the lead profile. Added/removed columns refresh on subsequent syncs. If an explicitly mapped header is removed, reset that mapping. Identity uses stable Lead ID, then normalized email, then phone digits, scoped to spreadsheet + tab; changing fallback identity may create a new lead. Distinct sources may have the same person as separate leads. Duplicate identities in one source are skipped. Sync does not overwrite stage, assigned member, notes or follow-up. Removing a source row does not remove the lead. Deleting a CRM lead while it remains in the source causes reimport. Use Lost instead if you want to retain history.

### Distribution algorithm

The SQL `sf_import` function locks the shared rotation transaction, looks up active Sales accounts in deterministic creation order, and assigns each new unique record to `sales[cursor % sales_count]`, then increments the cursor. The cursor is persisted in Supabase across imports and server restarts. Existing records are updated without advancing rotation or changing owner. With three active sales members and nine new records, each gets three, assuming membership stays the same during import. Changing active membership affects future distribution only; existing workloads are not automatically balanced. Import batches are 200 rows, each its own transaction; a failed later batch can leave earlier batches committed. Retrying is deduplicated. Run one Node worker for the built-in scheduler; database locking prevents duplicate assignments, but Google requests are only throttled within each server process.

## Communication and phone handoff

On phone or desktop, tap a lead's number or **Call** to open that device's calling app through a `tel:` link. The device may ask which app to use and the user confirms the call there. Return to the CRM and use **Log outcome** to record what happened. On desktop, **Send call to phone** remains available in the lead profile when a phone is paired. **WhatsApp** opens a prefilled draft in WhatsApp or WhatsApp Web; the user taps Send there. **SMS** opens the device's message composer. **Message tools** provides templates and manual outcome logging. Ten-digit local WhatsApp numbers use `VITE_DEFAULT_COUNTRY_CODE` (91 by default); store international numbers with `+` for other countries. A browser cannot silently place a SIM call, send a WhatsApp message, read call logs, or verify delivery. Opening an app is logged separately from a confirmed outcome.

For local mobile testing, connect both devices to the same Wi-Fi, run `ipconfig` and open `http://YOUR_LAPTOP_IPV4:5173` on your phone. Allow private-network port 5173 in your firewall if needed. For separate networks, use an HTTPS deployment.

Email: verify a sender domain at https://resend.com/domains and set `RESEND_API_KEY` and `EMAIL_FROM`. A lead profile can send email using Resend; provider acceptance/failure is logged, not actual delivery/read/reply tracking. Use permissioned communications. Resend is optional; without it, direct send is disabled.

## Production deployment

For a long-running HTTPS service such as Render/Railway, build `npm install && npm run build` and start `npm start`. Express serves `dist` and `/api` and runs periodic sheet sync and follow-up reminders. Configure environment variables before build (`VITE_*` variables are compiled into the frontend) and at runtime (server secrets).

For Vercel, deploy this repository from its root with the Vite framework preset. The `api/[...path].js` function handles `/api/*`; `vercel.json` builds the frontend and schedules a daily background task. In Vercel Project Settings → Environment Variables, set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, and any enabled Google Sheets or email credentials. Set `CRON_SECRET` to a long random value for the scheduled task. Add these to Production, then redeploy because `VITE_*` values are embedded during build. The local `.env.local` file is ignored by Git and is not available on Vercel. Open `https://YOUR_DOMAIN/api/health`; it must return JSON with `configured:true`. If it returns `configured:false`, the server credentials are missing. Then sign in and try **Sync now** on Settings. Vercel's Hobby plan runs scheduled jobs at most once a day; use manual sync for immediate imports or use a persistent Node host for the existing 60-second interval. Set Supabase Auth Site URL and allowed redirects to the HTTPS CRM domain.

No public commercial onboarding, billing, per-organization tenancy, separate per-user email senders, or native telephony bridge is included. Review backups, privacy, permissions, rate limits, domain security and monitoring before relying on it for business-critical operations.

## Verification checklist

1. Run `npm test`, `npm run test:render`, and `npm run build` (no live API credentials needed).
2. On a disposable Supabase project, run schema, create admin, register four members, approve 3 Sales + 1 Member. Check a sixth pending signup cannot be activated.
3. Create a test sheet with nine new IDs, sync and check Team counts show 3/3/3 for Sales, zero for non-sales. Re-sync: zero new, counts unchanged. Add three rows: +1 each. Add/remove a custom header and verify details update. Change a pipeline stage and verify it survives sync.
4. Sign in as each Sales user in a separate browser profile. Verify they see only their own assigned leads, cannot access the admin Team API, and cannot edit someone else's lead. Admin can see and reassign all leads.
5. Test phone handoff, email with a verified domain, mobile layout, pending signup and account disable. Use only fake leads for initial testing.

Run the checklist before using real lead data. The unit tests do not replace a live Google Sheets, SMTP, Supabase RLS, and mobile device smoke test.


## Gmail SMTP (v2.1)
For direct lead emails, set `EMAIL_PROVIDER=smtp`, `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_SECURE=false`, `SMTP_USER` to your Gmail address, `SMTP_PASS` to a fresh Google App Password without spaces, and `EMAIL_FROM` to your own Gmail sender address. Leave `RESEND_API_KEY` blank. App passwords: https://myaccount.google.com/apppasswords (2-Step Verification required). Never share the password or commit .env. To use Resend instead, set `EMAIL_PROVIDER=resend` and configure its key and verified sender. Restart the server after any ENV changes. No SQL migration is needed from v2.0. This does not configure Supabase Auth email; that is separate. Send to your own test lead first. SMTP acceptance is recorded, not delivery or replies. Gmail sending limits apply; hosting must allow outbound SMTP.

## CRM upgrade migration

For an existing v2 workspace, keep the existing `sf_*` tables. Run [the additive CRM migration](supabase/migrations/20261201_crm_upgrade.sql) once in Supabase SQL Editor before using the upgraded UI. It adds priority, tags, deal value, contact timestamps, notes, follow-ups, templates, preferences, notifications, call details, and activity metadata. Existing leads, source connections, users, stages, notes, and SMTP settings remain. Existing lead notes are copied into the internal notes table, and accepted communication history is used to backfill last-contact timestamps. The Google Sheets importer continues to update only mapped contact fields.

After applying the migration, restart `npm run dev` or redeploy the Node server and built frontend. Use `npm.cmd run dev` in PowerShell if your execution policy blocks `npm.ps1`. The PWA shell is registered only in production over HTTPS or localhost. It caches static assets, never API responses or CRM data.

Then run `supabase/migrations/20261226_bug_fixes.sql` once, before deploying the matching app version. It fixes adding leads and deleting leads that have notes, moves edit-form notes into the profile, and schedules follow-up reminders every minute with Supabase `pg_cron`, so reminders do not depend on Vercel's daily cron. While an admin keeps the CRM open, enabled sheets also sync every five minutes.

Password reset and invitation links open a Set your password screen. Add the deployed CRM address in Supabase Authentication → URL Configuration as both the Site URL and an allowed redirect URL.

The notes mention picker uses the part of a teammate's email before `@`. Only the lead's owner and an active admin can be notified. An employee's sign-in link is shown to the admin to copy; it is also emailed when SheetFlow email is set up. Reminder notifications are generated by the Node server's periodic task or Vercel's configured cron. Browser calling, WhatsApp and SMS cannot verify delivery or call connection; log outcomes manually.

### Upgrade smoke test

1. Confirm an existing lead, sheet connection, and employee remain after migration.
2. Add a note, edit and pin it, mention the lead owner or admin, and verify the recipient sees a notification.
3. Create, reschedule, complete, and cancel follow-ups; verify the owner sees a due reminder.
4. Send an email to your own test lead and verify only provider acceptance appears as sent. Test a failed send separately.
5. Open a mobile call request, log an outcome and optional duration, and check the timeline and lead card.
6. Sync a test sheet and verify it does not overwrite CRM stage, priority, notes, tags, or follow-ups.
7. Check cards, table, pipeline, drawer, and bottom navigation at phone and desktop widths.

## Phone calls

The Calls page and the Android app in `mobile/` track calls, missed calls, recordings and summaries. Run `supabase/migrations/20261229_phone_calls.sql` first, then follow [docs/PHONE_CALLS.md](docs/PHONE_CALLS.md).

## Chat, resources and notifications
Group chat, the resource hub and live notifications need `supabase/migrations/20261230_chat_resources_notifications.sql`. Setup, permissions and limits: [docs/CHAT_AND_RESOURCES.md](docs/CHAT_AND_RESOURCES.md).
