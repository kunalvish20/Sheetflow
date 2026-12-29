# Chat, Resources aur Notifications

## Chalu karne ke steps
1. **Supabase → SQL Editor:** `supabase/migrations/20261230_chat_resources_notifications.sql` ka poora text paste karke Run karein. Pehle `20261228_v3_platform.sql` chala hona chahiye. Purana data waisa hi rehta hai. Aakhri result me `chat_ready = true` aur `live_ready = true` aana chahiye.
   - `live_ready = false` aaye to chat phir bhi chalegi, par naye message turant ki jagah har 15 second me aayenge. `20261228_v3_platform.sql` dobara chalayein to uske baad yeh file bhi dobara chalayein.
2. **Naya code deploy karein.** Code pehle chala gaya aur SQL baad me chali, tab bhi purana CRM chalta rahega. Chat page bas yeh step batayega.
3. **Band browser me bhi notification chahiye (optional, free):** computer par yeh chalayein:
   ```powershell
   npx web-push generate-vapid-keys
   ```
   Phir Vercel → Settings → Environment Variables me yeh teen daalein aur Redeploy karein. Private key kisi ko na bhejein.

   | Naam | Value |
   |---|---|
   | `VAPID_PUBLIC_KEY` | Public key |
   | `VAPID_PRIVATE_KEY` | Private key |
   | `VAPID_SUBJECT` | `mailto:` ke saath aapka email |

   Uske baad har person Settings → My preferences → Chat and live notifications me **Turn on** dabaye. iPhone par pehle SheetFlow ko Home Screen par add karna padta hai.

## Kaun kya kar sakta hai
| Kaam | Admin | Manager | Salesperson, Member |
|---|---|---|---|
| Text, emoji, reply, mention, resource share | Haan | Haan | Haan |
| Photo, video, PDF, document bhejna | Haan | Nahi | Nahi |
| Announcement, pin, kisi ka message delete | Haan | Nahi | Nahi |
| `@everyone` | Haan | Haan (admin badal sakta hai) | Nahi (admin badal sakta hai) |
| Group banana, log jodna ya hatana | Haan | Nahi | Nahi |
| Resource banana aur badalna | Haan | Haan (Employees and access me badal sakte hain) | Nahi |

- File wala niyam screen, server aur database, teeno jagah lagta hai.
- Admin har group me hota hai, aur yeh group ki list me sabko dikhta hai.
- Group me naya person purane messages bhi padh sakta hai.
- Lead, deal ya task par file lagana pehle jaisa hai. Woh file private rehti hai aur chat me share nahi ho sakti.
- "People can download it" band karne se Download button aur server ka download link band hota hai. Jo cheez screen par dikhti hai uska screenshot koi bhi le sakta hai.
- Google Drive link ke liye Drive me bhi file ko team ke saath share karna zaroori hai.

## Chat commands
`/resources onboarding` dhoondhta aur kholta hai, `/resource price` chat me share karta hai, `/help` sab commands dikhata hai.

## Andar kaise kaam karta hai
- Har person ka ek private live channel hai (`user:<id>`), jisme sirf database likh sakta hai. Group se hataate hi us person ko naye messages turant band ho jaate hain.
- Har message ka group me ek number hota hai. Connection tootne par app usi number ke baad ke messages maangta hai, isliye kuch chhootta nahi.
- Har message ki apni key hoti hai, isliye dobara bhejne par bhi ek hi baar save hota hai.
- Normal messages ka har group me ek hi notification banta hai jo update hota rehta hai. Mention, reply aur announcement ka alag banta hai.
- Files private bucket me hain. Unka link 5 minute chalta hai aur sirf group ke logon ke liye banta hai.
- Push us waqt jaata hai jab koi message bheja jaye ya kisi ka CRM khula ho. Follow-up reminder ka push, jab kisi ka bhi CRM khula na ho, der se aa sakta hai.

## Limits
- File 25 MB, video 50 MB, ek message me 5 files, message 4,000 characters.
- Ek person 10 second me 12 aur ek minute me 40 message bhej sakta hai.
- Seen aur delivered ke tick 100 logon tak ke group me turant badalte hain.
- Supabase Free me ek saath 200 connections aur 100 live messages per second hain. Badi team ke liye paid plan lag sakta hai.
