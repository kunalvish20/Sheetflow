# Phone calls: setup

Flow: phone call → phone khud record karta hai → SheetFlow Calls app file bhejta hai → Supabase → Sarvam text banata hai → Claude summary → CRM me Calls page.

## 1. Database (ek baar)
Supabase → SQL Editor → `supabase/migrations/20261229_phone_calls.sql` ka poora text paste karke Run. Neeche `phone_calls_ready = true` aana chahiye. Purana data nahi badalta.

## 2. Website ko live karna
Code `main` par push hone ke baad Vercel khud deploy karta hai. Pehle step 1 karein.

## 3. Keys (sirf summary ke liye, paid)
Vercel → Project → Settings → Environment Variables. Values kisi chat ya GitHub me na daalein. Daalne ke baad Redeploy karein.

| Name | Kahan se |
|---|---|
| `SARVAM_API_KEY` | https://dashboard.sarvam.ai |
| `ANTHROPIC_API_KEY` | https://platform.claude.com → API keys |

Keys ke bina bhi call tracking, missed calls, dashboard aur recording chalte hain.

## 4. App ki file (APK)
GitHub → Actions → **Android app** → sabse naya run → Artifacts → **SheetFlow-Calls**. Zip kholkar `app-release.apk` phone me bhejein aur install karein.

Signing key ke bina har naye build se pehle purani app hatani padegi. Pakki key ke liye, jis computer par Java ho wahan:

```
keytool -genkeypair -keystore sheetflow.jks -alias sheetflow -keyalg RSA -keysize 2048 -validity 10000
```

Phir GitHub → Settings → Secrets and variables → Actions me teen secrets: `ANDROID_KEYSTORE_BASE64` (file ka base64), `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` (`sheetflow`). Key aur password ka backup rakhein aur inhe git me kabhi na daalein.

## 5. Phone jodna
1. CRM → Calls → Phones → **Get a code**.
2. App me site address aur code daalein → **Agree and connect**.
3. Call logs, Phone aur Notifications allow karein. Android sawal na dikhaye to app info → teen dots → **Allow restricted settings**.
4. Do SIM hain to app → Settings → **Work SIM** chunein.
5. Battery ko **Unrestricted** karein.

## 6. Recording
1. CRM → Calls → Setup → **Save call recordings**. Customers aur employees ko batana zaroori hai.
2. Phone ki apni Phone app me automatic call recording on karein.
3. SheetFlow Calls app → **Choose folder** → jis folder me phone recording rakhta hai.

Phone recording file folder me na rakhe to app use nahi bhej sakti. Tab neeche wala tareeka use karein.

## 6b. Phone khud record na kare to
1. Call speaker par rakhkar kisi doosre phone ya recorder se record karein, ya phone ke recorder ki file lein.
2. CRM → Calls → **Upload recording** (lead ke page par bhi hai).
3. File aur customer chunein. Samay aur minute file se apne aap bhar jaate hain, galat ho to badal dein.
4. Admin ko turant notification jaati hai aur wo recording sun sakta hai. List me us par **Uploaded by hand** likha rehta hai.

## Ek recording ko CRM ke bina test karna
`.env.call-test` me dono keys daalein, audio `call-tests` folder me rakhein, phir `npm run test:call`. Transcript aur summary usi folder me banti hai. Yeh dono GitHub par nahi jaate.

## Kya save hota hai
- Sirf un numbers ki calls jo CRM me lead hain. Baaki numbers check hote hain, save nahi hote.
- Phone jodne ke din se pehle ki calls nahi padhi jaati.
- Recording tabhi bheji jaati hai jab file saaf taur par lead wali call ki ho. Shak ho to nahi bheji jaati.
- Audio 90 din baad delete hota hai (Setup me badal sakte hain). Summary rehti hai.

## Seemayein
- iPhone aur WhatsApp calls track nahi hoti.
- Summary tab aage badhti hai jab koi jodi hui app sync kare ya koi Calls page khole.
- Claude Opus 5.6 ke liye Anthropic data 30 din rakhta hai.
