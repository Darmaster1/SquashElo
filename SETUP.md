   # Tacticore — Free-Tier Cloud, PWA & Razorpay Setup Guide

Everything runs on **$0/month free tiers** (no credit card required for Supabase, Netlify/Cloudflare Pages, or WhatsApp sharing).

   Match History lets admins edit regular matches, recalculating the affected ratings, and inspect each player's ELO math with **Calc**. Tournament results stay managed by their tournament brackets.

   Each group can track Squash, Badminton, Pickleball, Padel, Tennis, Racquetball, and Table Tennis with independent singles/doubles ratings, scoring profiles, and editable K factors.

Even before setting up Supabase or Razorpay, opening `index.html` over a local server works immediately in **Local Mode** (`localStorage` + compressed `#d=` share links).

---

## 1. Create Your Free Supabase Backend (2–3 minutes)
1. Go to [https://supabase.com](https://supabase.com) and sign in with GitHub (Free Plan: 500 MB DB, 50K MAU, Realtime, Edge Functions).
2. Click **New Project**, choose a region near your users (e.g. `ap-south-1` Mumbai), and create it.
3. Apply [`supabase/schema.sql`](supabase/schema.sql) in the **SQL Editor**, or from the repository root run `npx --yes supabase@latest db query --remote=<project-ref> --file supabase/schema.sql --yes` with the Supabase CLI authenticated. Confirm the project ref before running.
4. Open **Authentication → Sign In / Providers** and enable **Anonymous Sign-Ins**. The app creates a persistent anonymous Supabase account in each browser; RLS grants access only to groups that account joins.
5. Open **Project Settings → API** and copy:
   - **Project URL** (`https://xxxx.supabase.co`)
   - **anon public key**
6. Paste both into [`config.js`](config.js):
   ```js
   window.SQUASH_CONFIG = {
     SUPABASE_URL: 'https://YOUR-PROJECT.supabase.co',
     SUPABASE_ANON_KEY: 'YOUR-ANON-KEY',
     RAZORPAY_KEY_ID: 'rzp_test_XXXXXXXX', // from Step 2
     DEFAULT_CURRENCY: 'INR',
     PROVISIONAL_MATCHES: 5,
     DEFAULT_UPI_ID: ''
   };
   ```
   Generated group codes use a 10-character random suffix and grant access to that group. Treat them like invite credentials and share them only with intended participants. View-only mode restricts the interface but is not a separate database permission.
   *(Note: Supabase Free Tier pauses a project after 7 days of zero requests; clicking Restore in the dashboard wakes it up immediately, or active weekly groups keep it awake automatically.)*

   If you already have a database, re-run the schema after updating the app. It adds the `players.goals` JSONB column without changing existing player data. The welcome screen's **Cloud setup** check verifies anonymous sign-in and database access; anonymous sign-ins must remain enabled for group creation.

---

## 2. Set Up Razorpay Payments (Free Test Mode / ₹0 Monthly)
1. Create a free account at [https://razorpay.com](https://razorpay.com) and switch to **Test Mode** in the top bar (works immediately without waiting for KYC).
2. Go to **Account & Settings → API Keys → Generate Test Key** and copy:
   - `Key Id` (`rzp_test_...`) → paste into `RAZORPAY_KEY_ID` in [`config.js`](config.js).
   - `Key Secret` → **never put this in `config.js`**.
3. Deploy the two Edge Functions using the free Supabase CLI:
   ```bash
   npx supabase login
   npx supabase link --project-ref YOUR_PROJECT_REF
   npx supabase secrets set RAZORPAY_KEY_ID=rzp_test_... RAZORPAY_KEY_SECRET=your_secret
   npx supabase functions deploy create-razorpay-order --no-verify-jwt
   npx supabase functions deploy verify-razorpay-payment --no-verify-jwt
   ```
4. Once your pilot clubs decide what to charge for (Tournament Entry Fees, Coaching Batch Fees, or Club Pro Upgrade), switch to **Live Mode** after KYC and update `RAZORPAY_KEY_ID` + secrets.
   *(For 0%-fee pilot fee collection before KYC, group admins can also enter a UPI ID inside **⚙️ Settings** to show a direct `upi://pay` button.)*

---

## 3. Deploy Free & Install as a PWA
1. Deploy this entire folder to **Netlify** (drag-and-drop or Git), **Cloudflare Pages**, or **Vercel** — all provide free HTTPS (required for Service Workers & PWA install).
2. Open the deployed URL on Android Chrome or iOS Safari:
   - **Android Chrome:** Tap the **"Install App"** banner or menu → **Add to Home screen**.
   - **iOS Safari:** Tap **Share** → **Add to Home Screen**.

## 4. Prepare an Android App for Google Play

The website is a PWA; Google Play needs an Android package. A **Trusted Web Activity (TWA)** wraps the hosted PWA and verifies ownership of its domain with Digital Asset Links. The Android package ID selected for Tacticore is `com.tacticore.app`.

1. Deploy and test the PWA at `https://tacticore-racket.netlify.app/`. Its manifest must be publicly reachable at `https://tacticore-racket.netlify.app/manifest.json`.
2. On a build machine, install Node.js 18+ and Android build tools with a supported JDK (17+). This project currently contains no Android project, and Java 8 alone is not sufficient for the Android build.
3. Generate the Android TWA project from the hosted manifest:
   ```powershell
   npx --yes @bubblewrap/cli init --manifest=https://tacticore-racket.netlify.app/manifest.json --directory=play-store
   ```
   Confirm the app name **Tacticore**, package ID `com.tacticore.app`, start URL, scope, and theme during setup. Ensure the generated Android project targets **API 36 or later** before building.
4. Build and test the signed Android App Bundle:
   ```powershell
   Push-Location play-store
   npx --yes @bubblewrap/cli build
   Pop-Location
   ```
   The generated `.aab` is the Play Console upload artifact. Keep the signing keystore and passwords private, back them up securely, and never commit them.
5. After configuring Play App Signing, get the **app-signing** SHA-256 certificate fingerprint from Play Console and publish the resulting Digital Asset Links JSON at `https://tacticore-racket.netlify.app/.well-known/assetlinks.json`. Use the app-signing fingerprint (not just the upload-key fingerprint), then verify the TWA opens without browser chrome.
6. Complete the Play Console listing and policy declarations before release: provide a privacy-policy URL and support contact, accurate Data safety and content-rating answers, store graphics/screenshots, and any required app-access instructions. Review Play payments rules for the club-fee and tournament-payment features before enabling them in a Play build.
7. New personal Play developer accounts created after 2023-11-13 must complete the required closed test (at least 12 opted-in testers continuously for 14 days) before requesting production access.

References: [Bubblewrap TWA setup](https://github.com/GoogleChromeLabs/bubblewrap/tree/main/packages/cli), [Play target API requirements](https://developer.android.com/google/play/requirements/target-sdk), and [closed-testing requirements](https://support.google.com/googleplay/android-developer/answer/14151465).
