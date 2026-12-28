# Google setup: Calendar, Meet and personal Sheets

This is optional. Without it the CRM works, and people paste Meet links by hand. The older service-account connection for team sheets keeps working separately.

You create **one** Google Cloud project and **one** OAuth client. Each teammate then connects their own Google account in the CRM.

## 1. Project and APIs
1. Open https://console.cloud.google.com and choose or create a project.
2. Go to APIs & Services → Library. Enable **Google Calendar API** and **Google Sheets API**.

The Drive and Meet APIs are not used.

## 2. Consent screen
1. Open Google Auth Platform (or OAuth consent screen).
2. Choose **Internal** if everyone uses the same Google Workspace company domain. Google does not need to review internal apps.
3. Otherwise choose **External** and add each teammate as a test user. In testing mode Google expires each connection after 7 days, so people must reconnect weekly. To avoid that, publish the app.
4. Add these scopes:

| Scope | Why |
|---|---|
| `openid`, `email` | Show which account is connected |
| `calendar.events` | Create, move and cancel meetings with Meet links |
| `calendar.calendarlist.readonly` | Let the person choose a calendar |
| `spreadsheets.readonly` | Read sheets. The CRM never writes to them |

Calendar and Sheets are "sensitive" scopes. A published External app needs Google's verification: a verified domain, a privacy policy page and a short demo video. Until it is verified, users see a warning screen and there is a 100-user limit.

## 3. OAuth client
Create credentials → OAuth client ID → **Web application**. Add the exact redirect URLs you use:

- Local: `http://localhost:5173/api/google/callback`
- Live: `https://YOUR-CRM-DOMAIN/api/google/callback`

## 4. Environment variables
Add these to `.env.local` (local) or to your host's settings (live):

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REDIRECT_URI=http://localhost:5173/api/google/callback
APP_URL=http://localhost:5173
TOKEN_ENCRYPTION_KEY=...
```

Create the encryption key with:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Keep the key safe. If it changes, everyone must connect Google again. Restart the server after changing any value.

## 5. Check it
1. Settings → Integrations → Calendar and Meet → Allow.
2. Schedule a test meeting with your own second email as guest.
3. Check that the event is in Google Calendar, the guest got an invitation, and Join opens Meet.
4. Open the branded link (`/meet/company-client`) in a private window.
5. Reschedule, delegate and cancel it, and check Google Calendar each time.

## How it behaves
- The person who schedules is the Google organizer. Delegating adds the teammate as a guest; it does not change the organizer.
- Branded links redirect to the real `meet.google.com` link. Google still decides who is admitted.
- Branded links are easy to guess by design. Keep Meet's "host must admit" setting on for private calls.
- A link stops working when the meeting is cancelled, has an outcome, or ended more than 24 hours ago.
