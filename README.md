# Sarhisob — Kitob va Kino Kundaligi

## Ishga tushirish (GitHub + Vercel + Firebase)

1. Ushbu papkadagi barcha fayllarni (`index.html`, `api/gemini.js`, `vercel.json`, `firestore.rules`) GitHub repozitoriysiga yuklang.
2. [vercel.com](https://vercel.com) saytida **Add New → Project** orqali ushbu GitHub repozitoriysini tanlang.
3. **Environment Variables** bo'limiga quyidagini qo'shing:
   - Name: `GEMINI_API_KEY`
   - Value: Google AI Studio (`aistudio.google.com/apikey`) dan olingan API kalit
4. **Deploy** tugmasini bosing.
5. Sayt havolasi tayyor bo'lgach (masalan, `sarhisob-uz.vercel.app`), Firebase Console → **Authentication → Settings → Authorized domains** ro'yxatiga shu domenni qo'shing.
6. Firebase Console → **Firestore Database → Rules** bo'limiga `firestore.rules` faylidagi kodni joylashtirib **Publish** bosing.
