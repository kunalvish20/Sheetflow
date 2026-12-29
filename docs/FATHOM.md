# Fathom meetings CRM me

Flow: meeting → Fathom record karta hai → CRM me transcript, summary aur action items → sahi lead se judta hai → Claude insights → admin ko notification.

## Setup (ek baar)
1. **Database:** Supabase → SQL Editor me `supabase/migrations/20270101_fathom_meetings.sql` chalayein. Result me `fathom_ready = true` aana chahiye.
2. **Key:** Fathom → User Settings → API Access me key banayein. Vercel → Settings → Environment Variables me `FATHOM_API_KEY` naam se daalein aur Redeploy karein. Key chat ya GitHub me na daalein.
3. Vercel me `APP_URL` me website ka https address hona chahiye. Isi par Fathom nayi meeting turant bhejta hai.
4. CRM → **Meeting insights** → **Connect Fathom**. Pichhle 30 din ki meetings aa jaati hain, aur aage ki apne aap aati hain.

Claude ke insights ke liye `ANTHROPIC_API_KEY` chahiye. Uske bina bhi transcript aur Fathom ki summary aati hai.

## Lead kaise judta hai
Is order me: CRM ki meeting ka wahi link, phir CRM meeting ke guest ka email, phir lead ka email. Do lead me shak ho to CRM khud nahi chunta; meeting **Needs a lead** me jaati hai aur aap chunte hain. Isliye meeting banate waqt customer ka email guest me daalein.

## Kaun dekh sakta hai
Admin sab dekhta hai. Baaki log sirf wo meetings dekhte hain jisme wo ya unki team thi. Fathom aur CRM ka email alag ho to employee CRM me apna Google account jod le, ya admin dekhega.

## Seemayein
- Ek key sirf us Fathom account ki aur uske saath share ki hui meetings dekhti hai. Employees ko apni meetings share karni hongi.
- Fathom ki summary aur action items hamesha English me aate hain. Insights Hinglish me bante hain.
- Hindi aur English mix hone par Fathom ka transcript galat ho sakta hai.
- Claude din me 50 meetings tak padhta hai. Sirf team ki aapsi meeting ka insight apne aap nahi banta.
