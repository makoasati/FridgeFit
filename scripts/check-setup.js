// Checks that every account and key FridgeFit needs is in place and working. Never prints a secret.
//   npm run check-setup                     uses .env
//   npm run check-setup -- --env prod.env   uses another file (for example one made with `vercel env pull prod.env`)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const envFile = args.includes("--env") ? path.resolve(args[args.indexOf("--env") + 1]) : path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);
else console.log(`(No ${path.basename(envFile)} found; checking the current environment.)`);
const E = process.env;

let problems = 0;
let warnings = 0;
const ok = (msg) => console.log(`  ✓ ${msg}`);
const bad = (msg, fix) => { problems++; console.log(`  ✗ ${msg}${fix ? `\n      → ${fix}` : ""}`); };
const warn = (msg, fix) => { warnings++; console.log(`  ! ${msg}${fix ? `\n      → ${fix}` : ""}`); };
const has = (k) => !!String(E[k] || "").trim();
const sbKey = () => (E.SUPABASE_SECRET_KEY || E.SUPABASE_SERVICE_ROLE_KEY || "").trim();
const sbHeaders = () => ({ apikey: sbKey(), ...(sbKey().startsWith("eyJ") ? { Authorization: `Bearer ${sbKey()}` } : {}) });

async function section(title, fn) {
  console.log(`\n${title}`);
  try { await fn(); } catch (error) { bad(`Check failed: ${error.message}`); }
}

await section("AI (Anthropic)", async () => {
  if (!has("ANTHROPIC_API_KEY")) return bad("ANTHROPIC_API_KEY is missing", "console.anthropic.com → API keys");
  const r = await fetch("https://api.anthropic.com/v1/models?limit=1", { headers: { "x-api-key": E.ANTHROPIC_API_KEY, "anthropic-version": "2023-06-01" } });
  if (r.ok) ok("API key works");
  else bad(`API key rejected (HTTP ${r.status})`, "Make a new key in the Anthropic Console and paste the whole thing");
  const config = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
  ok(`Model: ${config.model}, daily limit per person: ${config.aiDailyLimit}`);
});

await section("Sessions", async () => {
  if (String(E.SESSION_SECRET || "").length >= 32) ok("SESSION_SECRET is set (32+ characters)");
  else bad("SESSION_SECRET is missing or too short (the hosted app refuses to sign anyone in without it)", "node -e \"console.log(require('crypto').randomBytes(32).toString('hex'))\"");
});

await section("Accounts and database (Supabase)", async () => {
  if (!has("SUPABASE_URL") || !sbKey()) return bad("SUPABASE_URL and SUPABASE_SECRET_KEY are needed", "Supabase → Project Settings → API");
  const base = E.SUPABASE_URL.replace(/\/+$/, "");
  const tables = { profiles: "001", inventory_items: "001", meals: "001", recipes: "001", gmail_access: "002", receipt_senders: "003", app_settings: "003" };
  let missing = [];
  for (const [t, mig] of Object.entries(tables)) {
    const r = await fetch(`${base}/rest/v1/${t}?select=*&limit=1`, { headers: sbHeaders() });
    if (r.status === 401 || r.status === 403) return bad("Supabase rejected the secret key", "Copy the secret (service role) key, not the publishable one");
    if (!r.ok) missing.push(`${t} (migration ${mig})`);
  }
  if (missing.length) bad(`Missing tables: ${missing.join(", ")}`, "Set DATABASE_URL and run: npm run migrate");
  else ok("Database tables are all there");
  const count = await fetch(`${base}/rest/v1/recipes?select=id&limit=1`, { headers: { ...sbHeaders(), Prefer: "count=exact" } });
  const total = Number((count.headers.get("content-range") || "").split("/")[1]) || 0;
  if (total >= 500) ok(`Recipe catalog: ${total} recipes`);
  else bad(`Recipe catalog has ${total} recipes`, "Run: npm run import-recipes   (with this project's keys in .env)");
  const pub = (E.SUPABASE_PUBLISHABLE_KEY || E.SUPABASE_ANON_KEY || "").trim();
  if (!pub) return warn("SUPABASE_PUBLISHABLE_KEY is missing (the secret key is used for sign-in instead)", "Supabase → Project Settings → API → publishable key");
  const settings = await (await fetch(`${base}/auth/v1/settings`, { headers: { apikey: pub } })).json().catch(() => ({}));
  if (settings.external?.google) ok("Google sign-in is on");
  else warn("Google sign-in is off", "Supabase → Authentication → Providers → Google (README step 4)");
  if (settings.external?.email) ok("Email sign-in is on");
  if (settings.mailer_autoconfirm === false || settings.external?.email) {
    console.log("    (Check Authentication → SMTP Settings uses your Gmail sender, and the Magic Link template includes {{ .Token }}. This can't be checked from here.)");
  }
});

await section("Gmail beta and forwarding inbox (Google)", async () => {
  if (!has("GOOGLE_CLIENT_ID") || !has("GOOGLE_CLIENT_SECRET")) return warn("No Google client keys: Gmail beta and the forwarding inbox are off", "Google Cloud → Google Auth Platform → Clients (README)");
  ok("Google client keys are set");
  if (has("ADMIN_EMAILS")) ok(`Admin: ${E.ADMIN_EMAILS.split(/[\s,;]+/).filter(Boolean).length} address(es) in ADMIN_EMAILS`);
  else bad("ADMIN_EMAILS is empty: nobody can see the admin page to approve Gmail testers or connect the inbox", "Set it to the email you sign in to FridgeFit with");
  if (!has("FORWARD_INBOX_ADDRESS")) return warn("FORWARD_INBOX_ADDRESS is empty: the forwarding inbox is off", "Create a Gmail account for FridgeFit and set it here");
  ok(`Forwarding inbox address: ${E.FORWARD_INBOX_ADDRESS}`);
  if (has("SUPABASE_URL") && sbKey()) {
    const r = await fetch(`${E.SUPABASE_URL.replace(/\/+$/, "")}/rest/v1/app_settings?key=eq.forward_inbox_token&select=updated_at`, { headers: sbHeaders() });
    const rows = r.ok ? await r.json() : [];
    if (rows.length) {
      const days = Math.floor((Date.now() - Date.parse(rows[0].updated_at)) / 864e5);
      (days >= 6 ? warn : ok)(`Inbox connected (sign-in last refreshed ${days} day${days === 1 ? "" : "s"} ago)`, days >= 6 ? "Testing-mode sign-ins last about 7 days: reconnect from the admin page" : undefined);
    } else warn("Inbox not connected yet", "Sign in as an admin → account (👤) → Gmail beta requests → Connect inbox");
  }
});

await section("Outlook connect (Microsoft)", async () => {
  if (!has("MS_CLIENT_ID") || !has("MS_CLIENT_SECRET")) return warn("No Microsoft keys: Connect Outlook is off", "Microsoft Entra admin center → App registrations (README)");
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(E.MS_CLIENT_ID.trim())) ok("MS_CLIENT_ID looks right");
  else bad("MS_CLIENT_ID should be the Application (client) ID, a GUID like 1234abcd-…", "Entra → App registrations → your app → Overview");
  ok("MS_CLIENT_SECRET is set (secrets expire; note the date in Entra)");
});

console.log(`\n${problems ? `✗ ${problems} problem(s) to fix` : "✓ Everything required is in place"}${warnings ? `, ${warnings} optional item(s) off` : ""}.`);
process.exitCode = problems ? 1 : 0;
