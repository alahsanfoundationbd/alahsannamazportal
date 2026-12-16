# আল আহসান নামাজ — Telegram বট

Telegram হলো নোটিফিকেশন ইঞ্জিনের আরেকটি মাধ্যম (channel)। নতুন কোনো scheduler নেই:
- **Scheduler** (প্রতি ১০ মিনিট) পোর্টালের একই নামাজের হিসাব (`prayerCore`, অ্যাডমিনের ওয়াক্ত-সংশোধন, মসজিদের জামাত ক্যালেন্ডার) দিয়ে Telegram বার্তা `notification_jobs` সারিতে রাখে।
- **Dispatcher** (প্রতি ১০ সেকেন্ড) একই সারি থেকে Telegram বার্তা পাঠায় — সেকেন্ডে ~২৫টির কম, একই চ্যাটে সেকেন্ডে ১টি, 429 হলে Telegram যতক্ষণ বলে ততক্ষণ অপেক্ষা, 403 (বট ব্লক) হলে সেই চ্যাট বন্ধ।
- প্রতিটি বার্তার `idempotency_key` = চ্যাট + দিন + নামাজ, তাই একই বার্তা দুবার যায় না; webhook-এর প্রতিটি `update_id` একবারই চলে।

## একবারের সেটআপ
1. @BotFather → `/newbot` → Bot Token।
2. BotFather → বট → Bot Settings → **Login Widget** → Allowed URLs: `https://alahsanonation-nu.vercel.app` ও `https://alahsanonation-nu.vercel.app/namaz/telegram/callback` → Client ID ও Client Secret।
3. Supabase → Edge Functions → Secrets: `TELEGRAM_BOT_TOKEN`, `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET` (`TELEGRAM_WEBHOOK_SECRET` আগেই তৈরি করা আছে)।
4. অ্যাডমিন প্যানেল → আরও → **Telegram বট** → “বট ও webhook চালু / হালনাগাদ”।

## ব্যবহারকারী
- Telegram-এ বট খুলে **Start** → পাঁচ ওয়াক্তের বার্তা সাথে সাথে চালু (ঢাকা, বা /settings থেকে নিজের জেলা)।
- ওয়েবসাইট → প্রোফাইল → **Telegram যুক্ত করুন** → এককালীন লিংক (১০ মিনিট, একবার) → বার্তা ওয়েবসাইটের এলাকা ও মসজিদের জামাত অনুযায়ী; “নামাজ পড়েছি” বোতাম ট্র্যাকারে লেখে।
- লগইন পেজে **Telegram দিয়ে লগইন** (OpenID Connect, PKCE)। প্রথমবার: ইমেইল/Google দিয়ে লগইন করলে Telegram নিজে থেকে যুক্ত হয়।
- কমান্ড: /start /today /namaz /fajr /settings /connect /stop /about /help /lang

## নিরাপত্তা
- বট টোকেন ও Client Secret শুধু Edge Function-এ; ব্রাউজারে কখনো যায় না।
- সংযোগ টোকেনের শুধু SHA-256 হ্যাশ সংরক্ষিত; বট কখনো আইডি/পাসওয়ার্ড চায় না।
- Webhook: secret header (constant-time মিল), প্রতি চ্যাটে মিনিটে ২০টির বেশি আপডেট উপেক্ষা।
- সব নতুন টেবিলে RLS; ব্যবহারকারী শুধু নিজের Telegram দেখে ও নিজের পছন্দ বদলাতে পারে; অ্যাডমিনের কাজ audit log-এ।
