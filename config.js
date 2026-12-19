// Squash ELO — Free-Tier Configuration
// ---------------------------------------------------------------------------
// 1. Leave SUPABASE_URL / SUPABASE_ANON_KEY empty to run in Local Mode
//    (everything still works offline in localStorage + compressed links).
// 2. Paste your free Supabase Project URL & Anon Key (from Settings -> API)
//    to enable cloud persistence, short group URLs, and real-time sync.
// 3. Paste your Razorpay Key ID (rzp_test_... for free sandbox testing,
//    or rzp_live_... for real UPI/card payments). Keep RAZORPAY_KEY_SECRET
//    ONLY in Supabase Edge Function secrets, NEVER in this file.
// ---------------------------------------------------------------------------
window.SQUASH_CONFIG = {
  SUPABASE_URL: 'https://npclfgdezvqznzymmoqa.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_LKzqReB6Cn4FMd6SLNdXvw_jNYqnL1o',
  RAZORPAY_KEY_ID: '',
  DEFAULT_CURRENCY: 'INR',
  PROVISIONAL_MATCHES: 5,
  // Optional: set a default UPI ID if you also want 0%-fee direct UPI fallback
  DEFAULT_UPI_ID: ''
};
