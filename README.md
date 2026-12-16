# আল-আহসান নামাজ পোর্টাল (Al-Ahsan Namaz Portal)

**লাইভ সাইট:** https://alahsanonation-nu.vercel.app
**ফাউন্ডেশনের মূল সাইট:** https://alahsanfoundation.site (মেনুর “আমাদের ফাউন্ডেশন” এখানে নিয়ে যায়)

আল আহসান ফাউন্ডেশন বাংলাদেশ-এর একটি ইসলামিক ওয়েব অ্যাপ: প্রতিদিনের ৫ ওয়াক্ত নামাজের সঠিক সময়, মসজিদভিত্তিক জামাতের ক্যালেন্ডার, ব্যক্তিগত নামাজ ট্র্যাকার, সাপ্তাহিক/মাসিক রিপোর্ট, এবং পুশ/ইমেইল রিমাইন্ডার। আগের অনুদান (donation/campaign) ব্যবস্থা পুরোপুরি সরানো হয়েছে; পুরোনো ঠিকানাগুলো (`/donate`, `/campaigns`, `/login` …) নিজে থেকেই নামাজ পোর্টালে চলে যায়।

> পুরোনো ঠিকানা `https://alahsanonation-yg9f.vercel.app` আর চালু নেই। কোডে কোথাও সেটি নেই; সব লিংক এখন `https://alahsanonation-nu.vercel.app` ব্যবহার করে (`shared/siteContent.js` → `SITE_URL`)।

---

## সূচিপত্র
1. [কী কী আছে](#১-কী-কী-আছে)
2. [প্রযুক্তি ও ফোল্ডার কাঠামো](#২-প্রযুক্তি-ও-ফোল্ডার-কাঠামো)
3. [নিজের কম্পিউটারে চালানো](#৩-নিজের-কম্পিউটারে-চালানো)
4. [Supabase (ডাটাবেস) সেটআপ](#৪-supabase-ডাটাবেস-সেটআপ)
5. [Vercel-এ ডিপ্লয়](#৫-vercel-এ-ডিপ্লয়)
6. [অ্যাডমিন: কে, কোথায়, কীভাবে](#৬-অ্যাডমিন-কে-কোথায়-কীভাবে)
7. [টেস্ট](#৭-টেস্ট)
8. [ডিজাইনের নিয়ম](#৮-ডিজাইনের-নিয়ম)
9. [সমস্যা হলে](#৯-সমস্যা-হলে)
10. [আরও ডকুমেন্টেশন](#১০-আরও-ডকুমেন্টেশন)

---

## ১. কী কী আছে

### সবার জন্য (লগইন ছাড়া)
| ঠিকানা | কী আছে |
|---|---|
| `/` | হোম: হিরো স্লাইডার (ফাউন্ডেশনের নাম + “আল-আহসান নামাজ পোর্টাল”), পরিচিতি ও মসজিদের ছবি, বৈশিষ্ট্য, বিভাগসমূহ, অভিজ্ঞতা, FAQ |
| `/namaz` | আজকের ৫ ওয়াক্ত, পরের নামাজের কাউন্টডাউন, হিজরি তারিখ, সাহরি/ইফতার |
| `/namaz/calendar` | মাসিক সময়সূচি (প্রিন্ট করা যায়) |
| `/namaz/jamaat` | মসজিদভিত্তিক জামাতের মাসিক ক্যালেন্ডার |
| `/about` | আমাদের সম্পর্কে, লক্ষ্য, নির্বাহী কমিটি |
| `/contact` | যোগাযোগ ফর্ম (বার্তা ডাটাবেসে জমা হয়, অ্যাডমিন প্যানেলে দেখা যায়) |

### লগইন করা ব্যবহারকারী
| ঠিকানা | কী আছে |
|---|---|
| `/namaz/login`, `/namaz/register`, `/namaz/forgot-password` | Google বা ইমেইল দিয়ে লগইন/নিবন্ধন, পাসওয়ার্ড রিসেট |
| `/namaz/tracker` | ওয়াক্তভিত্তিক নামাজ ট্র্যাকার (সময়মতো, জামাতে, দেরিতে, কাজা, বাদ) |
| `/namaz/report` | সাপ্তাহিক/মাসিক রিপোর্ট, PDF ডাউনলোড |
| `/namaz/notifications` | রিমাইন্ডার: বিভাগ, জেলা, মসজিদ বাছাই; পুশ/ইমেইল চালু |
| `/namaz/inbox`, `/namaz/profile` | ইনবক্স ও প্রোফাইল |

### অ্যাডমিন
| ঠিকানা | কী আছে |
|---|---|
| `/admin` | **সাইটের লেখা ও ছবি**: নাম, থিম রং, হিরো স্লাইড, পরিচিতি ও ছবি, মেনুর লেখা, নির্বাহী কমিটি (যোগ/মুছা/ছবি), রিভিউ ও FAQ (যোগ/মুছা), যোগাযোগ ও সোশ্যাল লিংক, **যোগাযোগের বার্তা (ইনবক্স)** |
| `/namaz/admin/*` | **নামাজ পোর্টাল কনসোল**: ওয়াক্ত, মসজিদ ও জামাত ক্যালেন্ডার, হাজিরা, নোটিফিকেশন ইঞ্জিন, ঘোষণা, রমজান, ব্যবহারকারী, রিপোর্ট |

---

## ২. প্রযুক্তি ও ফোল্ডার কাঠামো

- **ফ্রন্টএন্ড:** React 18, Vite, React Router 6, Tailwind CSS + daisyUI, Swiper, AOS
- **ব্যাকএন্ড:** Supabase (PostgreSQL + Row Level Security, Auth, Edge Functions, Cron), Vercel serverless `/api`
- **নামাজের সময় হিসাব:** `adhan` লাইব্রেরি
- **PWA:** `public/namaz-sw.js`, `public/namaz-manifest.webmanifest`

```
api/                      Vercel serverless API (/api?action=...)
  index.js                এন্ট্রি
  lib/handler.js          public-settings, save-settings, public-auth-config
  lib/supabase.js         site_settings পড়া/লেখা
netlify/functions/api.mjs Netlify-তে চালালে একই handler
shared/siteContent.js     সাইটের ডিফল্ট লেখা + sanitizer (সার্ভার ও ব্রাউজার দুজনেই ব্যবহার করে)
src/
  Pages/                  Home, AboutUs, Contact, AdminSettings, NotFound
  components/             Navbar, Footer, BannerSlider, About, HowItWorks, TestimonialSlider, Faqs
  components/admin/       ContactMessages (যোগাযোগের বার্তার ইনবক্স)
  context/                AuthProvider (Supabase লগইন), BrandingContext (সাইটের লেখা)
  namaz/                  নামাজ পোর্টালের পেজ, অ্যাডমিন, লাইব্রেরি, টেস্ট
  Router/                 রাউট ও পুরোনো ঠিকানার রিডাইরেক্ট
supabase/
  migrations/             ডাটাবেস মাইগ্রেশন (ক্রম অনুযায়ী চালাতে হবে)
  functions/              Edge Functions (নোটিফিকেশন, ইমেইল, এক-ট্যাপ উত্তর)
  tests/                  RLS/ডাটাবেস টেস্ট
  schema.sql              পুরোনো (legacy) site_settings টেবিল; নতুন ইনস্টলে প্রথমে একবার চালান
docs/                     বিস্তারিত গাইড (নামাজ পোর্টাল, SMTP, অ্যাডমিন)
```

---

## ৩. নিজের কম্পিউটারে চালানো

**লাগবে:** Node.js 20+ এবং npm।

```bash
git clone https://github.com/alahsanfoundationbd/alahsanonation.git
cd alahsanonation
npm install
cp .env.example .env.local      # তারপর নিচের মানগুলো বসান
npm run dev                     # http://localhost:5173
```

`.env.local`-এ অন্তত এই দুটো দিন (Supabase → Project Settings → API থেকে):

```
VITE_SUPABASE_URL=https://<project-ref>.supabase.co
VITE_SUPABASE_ANON_KEY=<anon / publishable key>
```

> `npm run dev` শুধু ফ্রন্টএন্ড চালায়। `/api` (অ্যাডমিন থেকে সাইটের লেখা সংরক্ষণ) পরীক্ষা করতে `npx vercel dev` চালান এবং সার্ভারের ভেরিয়েবলগুলোও দিন (নিচের টেবিল)। `/api` না থাকলেও সাইট ডিফল্ট লেখা দিয়ে চলে।

অন্যান্য কমান্ড:

| কমান্ড | কাজ |
|---|---|
| `npm run build` | প্রোডাকশন বিল্ড (`dist/`) |
| `npm run preview` | বিল্ড করা সাইট লোকালি দেখা |
| `npm run lint` | কোড পরীক্ষা (ESLint) |
| `npm test` | ইউনিট টেস্ট (Vitest) |
| `npm run test:db` | ডাটাবেস/RLS টেস্ট (লোকাল PostgreSQL লাগে, নিচে দেখুন) |

### এনভায়রনমেন্ট ভেরিয়েবল

| নাম | কোথায় | দরকার? | কাজ |
|---|---|---|---|
| `VITE_SUPABASE_URL` | Vercel + লোকাল | হ্যাঁ | ব্রাউজারের Supabase ঠিকানা |
| `VITE_SUPABASE_ANON_KEY` | Vercel + লোকাল | হ্যাঁ | ব্রাউজারের পাবলিক কী |
| `VITE_VAPID_PUBLIC_KEY` | Vercel | পুশের জন্য | Web Push পাবলিক কী |
| `SUPABASE_URL` | Vercel | হ্যাঁ | `/api`-এর Supabase ঠিকানা |
| `SUPABASE_ANON_KEY` | Vercel | হ্যাঁ | `/api` |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel | প্রস্তাবিত | `/api` সাইটের লেখা সংরক্ষণ করে। না দিলে লগইন করা অ্যাডমিনের সেশন দিয়ে সংরক্ষণ হয় (ডাটাবেসের নিয়ম মেনে)। **কখনো `VITE_` দিয়ে শুরু করবেন না।** |
| `SUPER_ADMIN_EMAIL` | Vercel | ঐচ্ছিক | এই Gmail সবসময় সাইটের লেখা সংরক্ষণ করতে পারবে |
| `ADMIN_SECRET_KEY` | Vercel | ঐচ্ছিক | শুধু স্ক্রিপ্ট/CI থেকে `/api` ডাকার জন্য |

Edge Functions-এর গোপন মান (Gmail, VAPID, CRON ইত্যাদি) Supabase-এ থাকে; দেখুন [`docs/NAMAZ_PORTAL.md`](docs/NAMAZ_PORTAL.md) ও [`docs/namaz-smtp-setup-bn.md`](docs/namaz-smtp-setup-bn.md)।

---

## ৪. Supabase (ডাটাবেস) সেটআপ

### সহজ উপায় (GitHub Actions, ফোন থেকেও চলে)
1. রিপোজিটরির **Settings → Secrets and variables → Actions**-এ দুটি secret যোগ করুন: `SUPABASE_ACCESS_TOKEN` (supabase.com → Account → Access Tokens) এবং `SUPABASE_PROJECT_REF`।
2. **Actions → “Setup Namaz backend” → Run workflow** চালান। `site_url` হিসেবে `https://alahsanonation-nu.vercel.app` দিন।
   এটি সব মাইগ্রেশন চালায়, প্রয়োজনীয় গোপন মান তৈরি করে, এবং আবার চালালেও ক্ষতি নেই।
3. **Actions → “Deploy Supabase functions”** চালিয়ে Edge Functions ডিপ্লয় করুন।

### হাতে চালাতে চাইলে
1. Supabase-এ নতুন প্রজেক্ট খুলুন।
2. SQL Editor-এ প্রথমে `supabase/schema.sql` (একবার, শুধু নতুন প্রজেক্টে), তারপর `supabase/migrations/` ফোল্ডারের সব ফাইল **নামের ক্রমে** চালান। অথবা Supabase CLI দিয়ে: `supabase link --project-ref <ref>` তারপর `supabase db push`।
3. **Authentication → URL Configuration:**
   - Site URL: `https://alahsanonation-nu.vercel.app`
   - Redirect URLs: `https://alahsanonation-nu.vercel.app/**` এবং লোকালে কাজ করলে `http://localhost:5173/**`
4. **Authentication → Providers → Google** চালু করুন (Google Cloud Console-এ OAuth client তৈরি করে)।

### এই সংস্করণের নতুন মাইগ্রেশন (লাইভ ডাটাবেসে অবশ্যই চালাতে হবে)
| ফাইল | কাজ |
|---|---|
| `20261205000100_contact_messages.sql` | যোগাযোগ ফর্মের বার্তার টেবিল; যে কেউ পাঠাতে পারে, শুধু অ্যাডমিন পড়তে/মুছতে পারে; এক ইমেইল থেকে ঘণ্টায় সর্বোচ্চ ৫টি |
| `20261205000200_two_colour_brand.sql` | ইমেইলের পুরোনো সোনালি রং বদলে গাঢ় নীল |
| `20261205000300_lock_legacy_tables.sql` | **নিরাপত্তা ঠিক করা:** পুরোনো `schema.sql` যে কাউকে `site_settings`, `donations`, `expenses` লিখতে/পড়তে দিত। এখন সাইটের লেখা সবাই পড়তে পারে কিন্তু শুধু অ্যাডমিন লিখতে পারে; donations/expenses পুরো বন্ধ। |

---

## ৫. Vercel-এ ডিপ্লয়

1. Vercel → **Add New Project** → এই GitHub রিপোজিটরি ইমপোর্ট করুন। Framework: **Vite** (সেটিং `vercel.json`-এ আছে)।
2. **Settings → Environment Variables**-এ উপরের টেবিলের ভেরিয়েবলগুলো দিন (Production + Preview)।
3. Deploy। `main` ব্রাঞ্চে push করলে নিজে থেকেই আবার ডিপ্লয় হয়।
4. ডোমেইন বদলালে Supabase-এর Site URL/Redirect URLs, `shared/siteContent.js`-এর `SITE_URL`, এবং GitHub Actions-এর `site_url` একসাথে বদলান।

`vercel.json` সব পেজ `index.html`-এ পাঠায় (React Router), শুধু `/api` সার্ভারে যায়। Netlify-তেও চলে (`netlify.toml`, `public/_redirects`)।

---

## ৬. অ্যাডমিন: কে, কোথায়, কীভাবে

- অ্যাডমিন হলেন ডাটাবেসের **super admin** (Gmail অ্যাকাউন্ট)। কে super admin তা মাইগ্রেশন `20261203001000_namaz_super_admin_only_gmail.sql` ঠিক করে; Vercel-এ `SUPER_ADMIN_EMAIL` দিলে সেই ইমেইলও সাইটের লেখা সংরক্ষণ করতে পারে।
- `/namaz/login`-এ Google দিয়ে লগইন করুন → উপরের ডানে নিজের ছবিতে চাপুন → **সাইট অ্যাডমিন** (`/admin`) বা **নামাজ পোর্টাল অ্যাডমিন** (`/namaz/admin`)।
- `/admin`-এ যেকোনো ট্যাবে পরিবর্তন করে **সংরক্ষণ করুন** চাপুন। সংরক্ষণ সফল হলে সার্ভার যা জমা রেখেছে ঠিক সেটাই ফর্মে ফিরে আসে, আর সব দর্শক সাথে সাথে দেখতে পান। ব্যর্থ হলে আসল কারণ (যেমন সেশন শেষ, অনুমতি নেই, ডাটাবেস কনফিগার নেই) লেখা দেখায়।
- ছবি: লিংক (https://…) দিন অথবা আপলোড করুন। আপলোড করা ছবি ব্রাউজারেই ছোট করা হয় (সর্বোচ্চ ১৬০০px), যাতে সংরক্ষণ দ্রুত হয়। অনেক বড় বা অনেকগুলো ছবি হলে লিংক ব্যবহার করা ভালো।
- “যোগাযোগের বার্তা” ট্যাবে পাঠানো বার্তা দেখুন, পঠিত/অপঠিত করুন, ইমেইলে উত্তর দিন, মুছুন।
- **নামাজ পোর্টাল অ্যাডমিন → সব বার্তা** (`/namaz/admin/messages`): ইঞ্জিন যত বার্তা পাঠায় (ওয়াক্ত শুরু, প্রস্তুতি, আজান, রিমাইন্ডার, জামাত, হাজিরা প্রশ্ন, শেষ ডাক, ছুটে গেলে, দৈনিক নসিহত) সব এক তালিকায়। প্রতিটির লেখা বদলানো, চালু/বন্ধ, মুছে ফেলা যায়; “নতুন বার্তা” দিয়ে নিজের বার্তা যোগ করে কোন ওয়াক্তে, কখন (ওয়াক্ত/আজান/জামাত/ওয়াক্ত শেষ থেকে কত মিনিট, বা প্রতিদিন নির্দিষ্ট সময়ে), কতবার ও কত মিনিট পরপর যাবে ঠিক করা যায়। লেখায় `{ওয়াক্ত}`, `{সময়}`, `{মিনিট}`, `{মসজিদ}` নিজে থেকে বসে। স্বাগত বার্তা, সকালের সময়সূচি ও দোয়া/হাদিস Telegram বট পাতায়, হাজিরার উত্তর হাজিরা পাতায় — তালিকা থেকে সেখানে লিংক আছে।
- **ওয়েব ও Telegram একই রকম:** মূল মস্তিষ্ক চালু থাকলে ওয়েবসাইটে যে বার্তা যে সময়ে যে লেখায় যায়, ওয়েবসাইট অ্যাকাউন্টে যুক্ত Telegram চ্যাটেও ঠিক সেটিই যায় (একই সময়, একই সংখ্যা)। যুক্ত নয় এমন Telegram চ্যাট ঢাকার (বা বটে বাছাই করা জেলার) সময় ধরে একই ধারার বার্তা পায়। ব্যবহারকারী বটের সেটিংসে কোনো নামাজ বন্ধ করলে সেই নামাজের Telegram বার্তা যায় না।
- **হাজিরা:** চারটি উত্তর — জামাতে, একা, এখনো পড়িনি, কাযা — ওয়েব, ইমেইল, ফোন নোটিফিকেশন ও Telegram বাটনে। রিপোর্ট (হাজিরা → রিপোর্ট) Telegram-এর উত্তরও দেখায়। আগের “নামাজ পড়েছি” উত্তরগুলো মুছে যায়নি, রিপোর্টে আলাদা কলামে থাকে।
- **দৈনিক নসিহত:** দিনে ১০টি (সকাল ৬টা থেকে ৯০ মিনিট পরপর, বদলানো যায়), শুধু লাইব্রেরির সূত্রসহ আয়াত/হাদিস থেকে — কোনো লেখা স্বয়ংক্রিয়ভাবে বানানো হয় না। একই দিনে একটি লেখা দুবার যায় না।
- **সার্ভার:** Supabase `pg_cron` প্রতি ১০ মিনিটে সময়সূচি বানায় (`namaz-scheduler`) আর প্রতি ১০ সেকেন্ডে পাঠায় (`namaz-dispatcher-0`)। কারও ফোন বা ব্রাউজার খোলা রাখতে হয় না। সময় Asia/Dhaka; প্রতিটি বার্তার একটি স্থায়ী চাবি (idempotency key) থাকায় একই বার্তা দুবার যায় না।

---

## ৭. টেস্ট

```bash
npm test          # ২৪২টি ইউনিট টেস্ট: নামাজের সময়, জামাত, নোটিফিকেশন, ওয়েব ⇄ Telegram সমতা, হাজিরা, বার্তার তালিকা
npm run lint
npm run build
```

ডাটাবেস টেস্ট (সব মাইগ্রেশন দুইবার চালিয়ে RLS, চার উত্তরের হাজিরা, Telegram হাজিরা ও বার্তার তালিকা যাচাই করে):

```bash
# একটি লোকাল PostgreSQL চালু থাকতে হবে
PGHOST=/tmp PGPORT=5432 PGUSER=postgres npm run test:db
```

---

## ৮. ডিজাইনের নিয়ম

- **পুরো সাইট দুই রঙের:** ব্র্যান্ড নীল (`#4A90E2`, অ্যাডমিন থেকে বদলানো যায়) এবং সাদা। লেখার জন্য ধূসর শেড ব্যবহৃত হয়। সবুজ, টিয়াল, সোনালি, কমলা ইত্যাদি সরানো হয়েছে।
- একমাত্র ব্যতিক্রম: ভুল/বিপদ বোঝাতে লাল (যেমন “মুছুন” সতর্কতা, “নামাজ বাদ গেছে”)।
- Tailwind-এ `primary` রং CSS ভেরিয়েবল `--site-primary-rgb` থেকে আসে, তাই অ্যাডমিন রং বদলালে পুরো সাইটে বদলায়।

---

## ৯. সমস্যা হলে

| লক্ষণ | কারণ ও সমাধান |
|---|---|
| অ্যাডমিনে সংরক্ষণ করলে “লগইন সেশন পাওয়া যায়নি” | `/namaz/login`-এ আবার লগইন করুন |
| “এই অ্যাকাউন্টের অ্যাডমিন অনুমতি নেই” | অ্যাকাউন্টটি super admin নয়; `SUPER_ADMIN_EMAIL` দিন বা ডাটাবেসে রোল দিন |
| “সার্ভারে ডাটাবেস কনফিগার করা নেই” | Vercel-এ `SUPABASE_URL` ও `SUPABASE_SERVICE_ROLE_KEY` (বা `SUPABASE_ANON_KEY`) দিন, তারপর Redeploy |
| Google লগইনের পর ভুল সাইটে চলে যায় | Supabase-এর Redirect URLs-এ লাইভ ঠিকানা যোগ করুন (ধাপ ৪) |
| যোগাযোগ ফর্ম “পাঠানো যায়নি” বলে | `20261205000100_contact_messages.sql` মাইগ্রেশন চালানো হয়নি |
| পুশ নোটিফিকেশন আসে না | `VITE_VAPID_PUBLIC_KEY` ও Supabase-এর VAPID secret মিলিয়ে দেখুন; `docs/NAMAZ_PORTAL.md` |

---

## ১০. আরও ডকুমেন্টেশন

- [`docs/NAMAZ_PORTAL.md`](docs/NAMAZ_PORTAL.md): নামাজ পোর্টালের আর্কিটেকচার, নোটিফিকেশন ইঞ্জিন, Edge Functions, ক্রন
- [`docs/namaz-admin-waqt-bn.md`](docs/namaz-admin-waqt-bn.md): ওয়াক্তভিত্তিক অ্যাডমিন গাইড
- [`docs/namaz-smtp-setup-bn.md`](docs/namaz-smtp-setup-bn.md): Gmail/SMTP দিয়ে ইমেইল পাঠানো
- [`SUPABASE_SETUP.md`](SUPABASE_SETUP.md): সংক্ষিপ্ত Supabase চেকলিস্ট
