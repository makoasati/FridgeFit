# FridgeFit

Recipes you'll actually want to make from what you already have, starting with what's about to go bad.

FridgeFit started as a prototype for 43120 Building an AI Company at Chicago Booth and is now a live web app. You sign in, add your groceries (receipt photo, fridge photo, pasted receipt email, or Gmail for beta testers), and get three recipes for tonight with a reason for each. You confirm ingredients, cook step by step, and tell it how the meal went the next day. It remembers everything and gets more personal as you cook.

## How it works

| Step | What does it |
|---|---|
| Reading receipts, fridge photos and receipt emails | **AI** (Claude) |
| Standard names for food, allergens, pantry staples | **Code**: `public/lib/food.js`, shared by browser, server and import |
| Freshness ranges | AI estimate from the purchase date, replaced by **USDA FoodKeeper** data once built; rounded down for meat, fish, dairy and eggs |
| Recipes | **TheMealDB** catalog (791 recipes), imported into our database with steps, times, allergens and tags |
| Shortlist for tonight (what's going off, time, skill, taste, ratings, allergies) | **Code**: `lib/rank.js`, about 10–30 ms over the whole catalog |
| Choosing tonight's 3 and writing the reasons | **AI**, from the shortlist; its picks are re-checked in code |
| Search, "Show similar", "Not quite right?" replacements | **Code**, over the whole catalog |
| Ingredient swaps | **AI**, then filtered in code for allergies and dislikes |
| Next-day follow-up, progress, learning | **Code**, from your saved meals and ratings |

Allergies are enforced in code at every step, whatever the AI says. Each person gets a daily number of AI requests (`aiDailyLimit` in `config.json`, default 40).

## What's in the repo

| Path | What it is |
|---|---|
| `public/` | The app: `index.html`, `app.js` (screens and logic), `scan.js` (groceries), `account.js` (sign-in, saving, account screen), `lib/food.js`, `lib/shelf-life.js`, `styles.css`, `privacy.html`, `terms.html`, `manifest.webmanifest`, `sw.js`, `icons/` |
| `server.js` | The backend: sign-in, saved data, recipe ranking, AI calls, Gmail. Runs locally (`npm start`) and on Vercel (`api/index.js`) |
| `ai.js` | Every AI step: prompts, tool schemas, model calls |
| `lib/` | `store.js` (Supabase or a local JSON file), `auth.js` (Supabase sign-in), `user-data.js` (profile, groceries, meals, history, AI limit, deletion), `rank.js` (recipe matching and ranking) |
| `db/migrations/` | The database schema (`npm run migrate`) |
| `scripts/` | `import-mealdb.js` (recipe catalog), `build-foodkeeper.js` (USDA shelf life), `make-icons.js`, `migrate.js` |
| `test/` | `npm test` (accounts, food rules, ranking, shelf life) |
| `docs/` | Assignments, design screens, test cases |

## Going live: one-time setup

Only you can do these, because they need your accounts. Everything else is in the code. All of it is free except Anthropic API usage, which is billed per request. The app runs on its free `vercel.app` address; no domain to buy.

**Pick the address first.** In Vercel → Project → Settings → Domains, you can add a free `something.vercel.app` name if it isn't taken (for example `fridgefit-app.vercel.app`). Below, `YOUR-APP.vercel.app` means that address.

1. **Supabase** ([supabase.com](https://supabase.com), free tier). Create a project (one is enough to launch; a separate test project can come later). Free accounts get 2 free projects, so if yours are taken, sign up with FridgeFit's own Gmail account instead. For each, from Project Settings:
   - **API:** `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_SECRET_KEY`.
   - **Database → Connection string (Session pooler):** `DATABASE_URL`.
   
   Put the dev values in `.env` and the prod values in Vercel. Then run `npm run migrate` once per project, with that project's `DATABASE_URL`.
2. **Auth URLs** in Supabase (Authentication → URL Configuration). Set Site URL to `https://YOUR-APP.vercel.app`, and add these redirect URLs: `https://YOUR-APP.vercel.app/auth/callback`, `https://*-YOUR-VERCEL-TEAM.vercel.app/auth/callback` (previews), and `http://localhost:3000/auth/callback`.
3. **Sign-in email, free, through a Gmail account.** Supabase's built-in email only reaches your own team, so it needs an outside sender. Without a domain, use a Gmail account made just for FridgeFit:
   - Turn on 2-Step Verification on that account, then create an **App password** (Google Account → Security → App passwords).
   - In Supabase → Authentication → SMTP Settings, turn on custom SMTP. Use host `smtp.gmail.com`, port `465`, the Gmail address as username and sender, and the app password. A personal Gmail sends roughly 500 emails a day.
   - In Email Templates → Magic Link, include `{{ .Token }}` so the email shows the 6-digit code as well as the link. The code lets people sign in when they open the email on a different device.
   - Prefer to skip email entirely? "Continue with Google" works on its own.
4. **Google sign-in.** In Google Cloud, create an OAuth client (Web application) with the redirect URI `https://YOUR-PROJECT.supabase.co/auth/v1/callback`. Add it in Supabase → Authentication → Providers → Google. Only basic scopes are used, so no Google review is needed. Without a domain, Google's sign-in screen names the Supabase address instead of "FridgeFit".
5. **Vercel environment variables** (Project → Settings → Environment Variables): `ANTHROPIC_API_KEY`, `SESSION_SECRET` (32+ random characters, required), the Supabase values above, and optionally `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `ADMIN_EMAILS` (your sign-in email) for the Gmail beta. Use the dev project for Preview and the prod project for Production. The old `APP_PASSCODE` is no longer used.
6. **Recipes.** Run `npm run import-recipes` once against each database. It works with TheMealDB's free test key; they ask publicly released apps to become supporters (`MEALDB_API_KEY`), which is optional. `-- --enrich` tidies steps, times and allergens with Claude (a few dollars of API use, once).
7. **Shelf life (optional, recommended).** In a browser, download the English FoodKeeper JSON from [catalog.data.gov/dataset/fsis-foodkeeper-data](https://catalog.data.gov/dataset/fsis-foodkeeper-data) and save it as `data/foodkeeper.json`. USDA blocks scripted downloads. Then run `npm run build-shelf-life` and commit `public/lib/shelf-life.js`.
8. **Spending.** Set a monthly limit in the Anthropic Console.
9. **Legal.** Review and fill in `public/privacy.html` and `public/terms.html`. They're drafts, not legal advice.

### Gmail beta

Reading Gmail uses a "restricted" Google scope. Until Google verifies the app, and an annual third-party security assessment (CASA) is done, it works only for up to 100 test users you add by hand. Google has no API for adding test users, so the app handles everything around that step:

1. Anyone signed in sees **Scan Gmail (beta)** on the groceries screen and requests access with the Gmail address they want scanned.
2. You (an address in `ADMIN_EMAILS`) open your account (👤) → **Gmail beta requests (admin)**. Copy the waiting addresses with one tap and paste them into Google Cloud → Google Auth Platform → Audience → Test users.
3. Tap **Approved** on each. They see **Connect Gmail** the next time they open the app. **Remove** takes it away again; also remove them in Google Cloud to free the spot.

`GMAIL_BETA_EMAILS` still works as a manual override. Testers are signed out of Gmail every 7 days. Everyone else can paste receipt emails or use photos. Add `https://YOUR-APP.vercel.app/auth/google/callback` as a redirect URI on the Gmail OAuth client.

Opening Gmail to everyone needs Google's verification, which requires a domain you own (a `vercel.app` address can't be verified), plus a paid yearly security assessment. So on the free setup, Gmail stays an invite-only beta.

### Forwarding inbox (receipt emails from anyone, free)

People forward grocery receipts to one Gmail account that belongs to FridgeFit, and the app reads only that inbox. It works with any email provider, and Google's 100-tester limit doesn't apply, because the only Gmail account the app connects is your own.

1. Create a free Gmail account for it, for example `fridgefit.receipts@gmail.com`. Set `FORWARD_INBOX_ADDRESS` to it.
2. Add that account as a test user on the Gmail OAuth client.
3. Sign in to FridgeFit as an admin. Open your account (👤) → **Gmail beta requests (admin)** → **Connect inbox**, and sign in as the inbox account.
4. In Google's Testing mode that sign-in lasts about 7 days. The admin page shows when it was connected; reconnect when checks start failing.

**How emails are matched to people.** Each forwarded email goes to whoever forwarded it. Their sign-in email counts automatically. They can add other addresses by sending the inbox an email with a code from that address. Gmail must confirm that email really came from that address (a DMARC pass), so nobody can claim someone else's address.

**Gmail's confirmation code.** When someone sets up automatic forwarding, Gmail sends a confirmation code to the inbox. The app shows it to them ("Get my code").

### Outlook connect (free)

Microsoft lets personal Outlook and Hotmail accounts give read-only mail access without Google-style tester caps or reviews. Users see FridgeFit marked "unverified" on Microsoft's consent screen; some work or school accounts may be blocked by their IT.

1. Go to the [Microsoft Entra admin center](https://entra.microsoft.com) (a free Microsoft account works) → App registrations → New registration.
   - Supported account types: **any organizational directory and personal Microsoft accounts**.
   - Redirect URI (Web): `https://YOUR-APP.vercel.app/auth/outlook/callback`. Add `http://localhost:3000/auth/outlook/callback` too for testing.
2. API permissions → Microsoft Graph → Delegated: `Mail.Read`, `User.Read`, `offline_access`, `openid`, `email`.
3. Certificates & secrets → New client secret. Set `MS_CLIENT_ID` (the Application ID) and `MS_CLIENT_SECRET`. Client secrets expire (up to 2 years); note the date.

The free Vercel plan is for personal, non-commercial use: fine for a class project. A commercial launch would move to a paid plan.

## Run it on a laptop (development)

```bash
npm install
cp .env.example .env     # add at least ANTHROPIC_API_KEY
npm run import-recipes   # downloads the catalog into data/ (not committed)
npm start                # http://localhost:3000
```

Without Supabase keys the app runs in **laptop mode**. There's one person, no sign-in, and data saved to `data/local-db.json`. With Supabase keys it uses real sign-in. `DEV_LOGIN=1` adds a no-email test sign-in at `/auth/dev-login` (never on Vercel).

On a laptop, every AI request is logged in full to `logs/ai-log.jsonl` (readable at http://localhost:3000/log), with photos saved to `logs/images/`. On Vercel, logs keep only metadata: no photos, email text or prompts. Add `?debug=1` to the address to see the on-screen activity log on the live app.

Everything in `config.json` applies on the next request. That includes the model, effort, `aiDailyLimit`, `photoModel`, `swapModel`, `importModel` and `useSimulatedAI`. Opening `public/index.html` directly as a file still runs the original simulated demo.

## Keep keys safe

`.env`, `data/`, `logs/` and `node_modules/` are in `.gitignore`. If a key leaks, delete it in the Anthropic Console, Supabase or Google Cloud and make a new one.
