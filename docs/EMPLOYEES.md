# Employees aur access

## Ek baar ka setup
Supabase → SQL Editor me `supabase/migrations/20261231_employee_access.sql` chalayein, `20261230_chat_resources_notifications.sql` ke baad. Result me `access_ready = true` aana chahiye. Iske baad kisi bhi employee ke liye SQL nahi chalani padti.

Vercel me `APP_URL` me aapki website ka address hona chahiye, kyunki employee ka link usi se banta hai.

## Naya employee
1. **Employees and access → Add employee**. Naam, email aur role bharein.
2. Jo link mile use sirf usi employee ko bhejein (Copy ya WhatsApp).
3. Employee link kholkar apna password rakhta hai aur seedha andar aa jata hai. Alag se approve nahi karna padta.

Link ek hi baar chalta hai aur aam taur par 1 ghante me khatam ho jata hai (Supabase → Authentication me badal sakte hain). Naya link: employee ka page → **New sign-in link**. Password bhoolne par bhi yahi kaam aata hai.

## Access
| Kahan | Kya |
|---|---|
| Access by role | Poore role ke liye normal settings |
| Employee ka page → Pages | Kaunse page dikhenge |
| What they can do | Import, export, bulk assign, email, pipeline banana, etc. |
| Whose work they see | Sirf apna, apni team ka, ya sabka |
| Pipelines, lists and groups | Restricted pipelines, lead lists aur chat groups |

- Employee ki apni setting role se upar chalti hai. **Use role settings** se wapas normal ho jata hai.
- Band page menu se hat jata hai aur server bhi use rok deta hai. Badlav ek minute ke andar lagta hai.
- "Whose work they see" me team ya sabka dene par wo un leads ko badal aur assign bhi kar sakta hai.
- Chat band karne par us person ko chat ke message aur notification nahi jaate. Baaki notifications aate hain.
- Reports band hone par bhi Overview par uske apne numbers dikhte hain.
- Lead hamesha ke liye delete karna, aur chat me file bhejna, sirf admin ke paas hai.
- Admin account ko limit ya disable nahi kiya ja sakta.
