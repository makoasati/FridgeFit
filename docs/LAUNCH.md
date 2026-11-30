# Launch plan: 3 days, $0

Everything here is free except Anthropic API usage, which is billed per request (set a monthly limit). The app runs on a free `vercel.app` address. Gmail users bring receipts in by forwarding; Outlook and Hotmail users can connect directly; up to 100 people you approve can connect Gmail directly. No paid Google plan or review.

"You" steps need your accounts. "Claude" steps can be done in a Claude Code session once your keys are in place. Never paste keys into a chat: put them in `.env` (laptop) or Vercel → Settings → Environment Variables.

Check progress at any point with `npm run check-setup`. It says what's missing and how to fix it, without printing secrets.

## Day 1: accounts and data

| # | Who | Step | Done when |
|---|---|---|---|
| 0 | You | Create the FridgeFit Gmail account first (for example `fridgefit.app@gmail.com`). It's used three times: as the owner of FridgeFit's Supabase account, as the sender of sign-in emails (step 5), and as the receipts inbox (Day 2). One account keeps FridgeFit separate from your personal ones. | You can sign in to it |
| 1 | You | Sign up at supabase.com **with the FridgeFit Gmail** (a new Supabase account, so your 2 personal free projects aren't affected) and create one project, `fridgefit`. Copy `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY` and the Session pooler `DATABASE_URL` into `C:Usersasatiridgefit.env`. One project serves both the preview and the live site for launch; a separate test project can come later. | `npm run check-setup` gets past "Supabase rejected" |
| 2 | Claude | `npm run migrate`, then `npm run import-recipes` (add `-- --enrich` to tidy steps and times with Claude, a few dollars once). | check-setup: tables there, 791 recipes |
| 3 | You | Supabase → Authentication → URL Configuration: Site URL `https://fridgefit-app.vercel.app`. Redirect URLs: that address + `/auth/callback`, `https://*-makoasati-6974s-projects.vercel.app/auth/callback`, `http://localhost:3000/auth/callback`. | |
| 4 | You | Google Cloud: a **separate project just for sign-in** (`FridgeFit Sign-in`), so it can be published to everyone while the Gmail project (step 9) stays in Testing. Google Auth Platform → Get started (External) → Clients → Web application with redirect URI `https://YOUR-PROJECT.supabase.co/auth/v1/callback`. Audience → **Publish app** (sign-in uses only basic scopes, so no review). Put the client in Supabase → Authentication → Providers → Google. | check-setup: "Google sign-in is on" |
| 5 | You | Sign-in emails: make a Gmail account for FridgeFit (you can use the same one as the receipts inbox in Day 2), turn on 2-Step Verification, create an App password, and enter it in Supabase → Authentication → SMTP Settings (`smtp.gmail.com`, port 465). In Email Templates → Magic Link, add `{{ .Token }}`. | A sign-in email arrives with a 6-digit code |
| 6 | You | Vercel → Settings → Environment Variables, for **Production and Preview** (same Supabase project for both): the Supabase values, `ANTHROPIC_API_KEY`, `SESSION_SECRET` (copy to Preview too), `ADMIN_EMAILS` = the email you sign in with. Remove `APP_PASSCODE`. | |
| 7 | Claude | Redeploy the preview, sign in on it, and run the full journey with a real receipt photo. | Groceries, recipes, cook, rate all work on the preview |

## Day 2: email sources

| # | Who | Step | Done when |
|---|---|---|---|
| 8 | You | Outlook: [Microsoft Entra admin center](https://entra.microsoft.com) → App registrations → New. Choose any organizational directory **and personal Microsoft accounts**. Web redirect URI `https://fridgefit-app.vercel.app/auth/outlook/callback` (+ the localhost one). Add API permissions (Microsoft Graph, Delegated): Mail.Read, User.Read, offline_access, openid, email. Create a client secret. Put `MS_CLIENT_ID` and `MS_CLIENT_SECRET` in Vercel. | check-setup: Outlook keys look right |
| 9 | You | Gmail and the forwarding inbox: Google Auth Platform → Clients → Web application with redirect URI `https://fridgefit-app.vercel.app/auth/google/callback` (+ preview/localhost). Enable the Gmail API. Under Audience, keep **Testing** and add the FridgeFit Gmail account as a test user. Put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `FORWARD_INBOX_ADDRESS` in Vercel. | |
| 10 | You | Sign in to the preview as admin → 👤 → Gmail beta requests (admin) → **Connect inbox**, as the FridgeFit Gmail account. | check-setup: "Inbox connected" |
| 10b | You | Next-day reminder emails: Vercel → Settings → Environment Variables, Production: `CRON_SECRET` (any long random text; Vercel's daily cron sends it) and `APP_URL` = `https://fridgefit-app.vercel.app` (the links in the email). Connect (or reconnect) the inbox after this change so Google asks for the extra **send email** permission. Admin page → Next-day reminder emails → Check who's due. | Admin page says "Sent once a day" |
| 11 | Claude | Test all three: forward a real receipt from your Gmail and check it arrives; connect a personal Outlook account and scan; request Gmail beta access from a second account, approve it, connect. | Each ends on the review screen with the right groceries |

## Day 3: polish and ship

| # | Who | Step | Done when |
|---|---|---|---|
| 12 | You | Fill the `[BRACKETS]` in `public/privacy.html` and `public/terms.html` (name, contact email, state, dates, the inbox address) and read them. | |
| 13 | You (optional) | Download the USDA FoodKeeper JSON in a browser into `data/foodkeeper.json`. | |
| 14 | Claude | `npm run build-shelf-life` (if 13 is done), final check-setup against production values, run `docs/test-cases.md`. | All green |
| 15 | You | Set a monthly spend limit in the Anthropic Console. Merge PR #1 → Vercel deploys production. | Live |
| 16 | Claude | Smoke test the live site: sign up as a new person, add groceries, cook, delete the account. | |

## After launch: things that need attention

- **Receipts inbox sign-in**: lasts about 7 days in Google's Testing mode. Reconnect from the admin page when check-setup or the admin page says so.
- **Reminder emails** stop when the inbox sign-in expires (same 7 days). To stop the weekly expiry, set the Google project's Audience to **In production** without verification: Google shows an "unverified app" warning once when you connect, which is fine because only you connect the inbox.
- **Evaluation**: `npm run eval` reads the test receipts and fridge photo with the real AI and writes `docs/eval/results.md` (about $0.30 a run).
- **Gmail beta**: approve requests on the admin page (copy addresses into Google Cloud's test users first). Cap: 100.
- **Microsoft client secret**: expires (up to 2 years). Note the date.
- **Vercel free plan**: personal, non-commercial use. Moving to a commercial launch means a paid plan.
