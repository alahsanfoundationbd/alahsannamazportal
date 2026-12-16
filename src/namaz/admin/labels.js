// Simple Bangla names for everything the admin panel shows. Codes such as
// "announcement", "iftar", "jamaat_adhan", "bn/en", "push", "in_app" stay in
// the database; the admin only sees these words.
export const SECTION_BN = { fajr: "ফজর", dhuhr: "যোহর", asr: "আসর", maghrib: "মাগরিব", isha: "এশা", jumuah: "জুমা", iftar: "ইফতার" };
export const TAB_BN = { push: "নোটিফিকেশন", email: "জিমেইল" };
export const CHANNEL_BN = { push: "ফোন/ব্রাউজারের নোটিফিকেশন", email: "জিমেইল", in_app: "পোর্টালের ভেতরে", telegram: "Telegram" };
export const CHANNEL_SHORT = { push: "নোটিফিকেশন", email: "জিমেইল", in_app: "পোর্টাল", telegram: "Telegram" };
export const STATUS_BN = { pending: "অপেক্ষমাণ", processing: "পাঠানো হচ্ছে", sent: "পাঠানো", failed: "ব্যর্থ", retry: "আবার চেষ্টা হবে", cancelled: "বাতিল", skipped: "বাদ" };
export const KIND_BN = {
  prayer_reminder: "নামাজের রিমাইন্ডার (পুরনো)", jamaat_reminder: "জামাত রিমাইন্ডার (পুরনো)", nasihat: "নসিহত (পুরনো)", jumuah: "জুমা (পুরনো)",
  sehri: "সাহরি", iftar: "ইফতার (পুরনো)", announcement: "ঘোষণা", test: "টেস্ট", welcome: "স্বাগত ইমেইল", prayed_thanks: "ধন্যবাদ ইমেইল",
  rule_reminder: "ওয়াক্তের মেসেজ", rule_snooze: "পরে মনে করানো", rule_followup: "পড়ে নিব — ফলো-আপ", rule_manual: "হাতে পাঠানো", rule_test: "টেস্ট",
};
export const TEMPLATE_BN = {
  prayer_reminder: "ওয়াক্তের আগে রিমাইন্ডার", prayer_now: "ওয়াক্ত শুরু", jumuah: "জুমার প্রস্তুতি", sehri: "সাহরি", iftar: "ইফতার",
  announcement: "ঘোষণা", test: "টেস্ট", jamaat_reminder: "জামাত রিমাইন্ডার", jamaat_now: "জামাত শুরু", jamaat_adhan: "জামাতের আজান",
  jamaat_prepare: "জামাতের প্রস্তুতি", nasihat: "নসিহত", prayed_thanks: "নামাজ পড়ার ধন্যবাদ", welcome: "স্বাগত",
};
export const LANG_BN = { bn: "বাংলা", en: "ইংরেজি", ar: "আরবি" };
export const ROLE_BN = { super_admin: "সুপার অ্যাডমিন", admin: "অ্যাডমিন (বন্ধ)", user: "ব্যবহারকারী", mosque_manager: "মসজিদ ব্যবস্থাপক (বন্ধ)" };
export const ACTION_BN = {
  prayed: "পড়েছি — ট্র্যাকারে যোগ, বাকি রিমাইন্ডার বন্ধ",
  later: "পড়ে নিব — ফলো-আপ মেসেজ শুরু",
  snooze: "কিছুক্ষণ পরে আবার মনে করাও",
  done: "ইফতার করেছি — আজকের বাকি মেসেজ বন্ধ",
  link: "একটি পেজ খুলবে",
};
export const PLAY_BN = { none: "বাজবে না", first: "প্রথম মেসেজে", at_time: "ঠিক ওয়াক্ত/জামাতের সময়ের মেসেজে", all: "প্রতিটি মেসেজে" };
export const bnNum = (n) => new Intl.NumberFormat("bn-BD").format(n);
