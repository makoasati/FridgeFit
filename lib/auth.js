// Sign-in through Supabase Auth. Supabase only proves who someone is; after that the app keeps
// its own session in a sealed, HTTP-only cookie (see server.js), so every request doesn't
// need to call Supabase.
//
// Two ways in:
//   - Google: redirect to Supabase, which redirects to Google, then back to /auth/callback?code=...
//   - Email: Supabase emails a link (opens /auth/callback?code=...) and a 6-digit code. The code
//     works even when the email is opened on a different device from the one signing in.
// Both use PKCE: the code verifier is kept in a short-lived cookie in the browser that started.
import crypto from "node:crypto";
import { supabaseKey } from "./store.js";

const b64url = (buf) => Buffer.from(buf).toString("base64url");

export function authConfigured(env = process.env) {
  return !!(env.SUPABASE_URL && (env.SUPABASE_PUBLISHABLE_KEY || supabaseKey(env)));
}

function base(env) {
  return env.SUPABASE_URL.replace(/\/+$/, "") + "/auth/v1";
}

// Auth endpoints take the public (publishable / anon) key. The secret key also works, server-side.
function authHeaders(env, { admin = false } = {}) {
  const key = admin ? supabaseKey(env) : (env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || supabaseKey(env)).trim();
  return { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}), "Content-Type": "application/json" };
}

export function pkcePair() {
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

async function call(url, init, fetchImpl = fetch) {
  const response = await fetchImpl(url, init);
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { message: text }; }
  if (!response.ok) {
    const message = data.msg || data.error_description || data.message || data.error || `HTTP ${response.status}`;
    throw Object.assign(new Error(message), { status: response.status, code: data.error_code || data.code });
  }
  return data;
}

// Plain-language versions of the errors people will actually hit
export function explainAuthError(error) {
  const m = String(error.message || error);
  if (!error.status && /fetch failed|ENOTFOUND|ECONNREFUSED|network/i.test(m)) return "Couldn't reach the sign-in service. Check your connection and try again.";
  if (error.status === 429 || /rate limit/i.test(m)) return "Too many sign-in emails in a short time. Wait a minute and try again.";
  if (/expired|invalid.*(otp|token|code)|otp.*(expired|invalid)/i.test(m)) return "That code has expired or isn't right. Ask for a new one.";
  if (/redirect/i.test(m)) return "Sign-in isn't fully set up yet (the return address isn't allowed in Supabase).";
  if (/provider is not enabled|unsupported provider/i.test(m)) return "Google sign-in isn't turned on yet.";
  if (/email.*(invalid|valid)/i.test(m)) return "That doesn't look like an email address.";
  return `Sign-in failed: ${m}`;
}

// Sign-in providers turned on in Supabase. "azure" is Microsoft (Outlook, Hotmail, Live, work and school).
export const SIGN_IN_PROVIDERS = { google: { scopes: "" }, azure: { scopes: "email" } };

export function providerAuthorizeUrl({ provider, redirectTo, challenge, env = process.env }) {
  const q = new URLSearchParams({ provider, redirect_to: redirectTo, code_challenge: challenge, code_challenge_method: "s256" });
  const scopes = SIGN_IN_PROVIDERS[provider]?.scopes;
  if (scopes) q.set("scopes", scopes);      // Microsoft only returns the email address when asked for it
  return `${base(env)}/authorize?${q}`;
}

export function googleAuthorizeUrl({ redirectTo, challenge, env = process.env }) {
  return providerAuthorizeUrl({ provider: "google", redirectTo, challenge, env });
}

// Which providers are switched on in Supabase (Authentication → Sign In / Providers).
export async function enabledProviders({ env = process.env, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(`${base(env)}/settings`, { headers: authHeaders(env) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const ext = (await res.json()).external || {};
  return Object.keys(SIGN_IN_PROVIDERS).filter((p) => ext[p]);
}

export async function sendEmailSignIn({ email, redirectTo, challenge, env = process.env, fetchImpl }) {
  const q = new URLSearchParams({ redirect_to: redirectTo });
  await call(`${base(env)}/otp?${q}`, {
    method: "POST",
    headers: authHeaders(env),
    body: JSON.stringify({ email, create_user: true, code_challenge: challenge, code_challenge_method: "s256" }),
  }, fetchImpl);
}

// The 6-digit code from the email
export async function verifyEmailCode({ email, token, env = process.env, fetchImpl }) {
  const data = await call(`${base(env)}/verify`, {
    method: "POST",
    headers: authHeaders(env),
    body: JSON.stringify({ type: "email", email, token }),
  }, fetchImpl);
  return userFrom(data);
}

// ?code= from the Google redirect or the email link
export async function exchangeCode({ code, verifier, env = process.env, fetchImpl }) {
  const data = await call(`${base(env)}/token?grant_type=pkce`, {
    method: "POST",
    headers: authHeaders(env),
    body: JSON.stringify({ auth_code: code, code_verifier: verifier }),
  }, fetchImpl);
  return userFrom(data);
}

// Removes the person from Supabase Auth. Every table cascades from auth.users, so their data goes too.
export async function deleteAuthUser({ userId, env = process.env, fetchImpl }) {
  await call(`${base(env)}/admin/users/${encodeURIComponent(userId)}`, { method: "DELETE", headers: authHeaders(env, { admin: true }) }, fetchImpl);
}

function userFrom(data) {
  const user = data.user || {};
  if (!user.id) throw new Error("Supabase didn't return a user.");
  return { id: user.id, email: (user.email || "").toLowerCase(), provider: (user.app_metadata || {}).provider || "email" };
}

// A stable id for the dev-only login and for laptop mode, shaped like a UUID so it fits the same columns
export function localUserId(email) {
  const h = crypto.createHash("sha256").update(`fridgefit-local:${email.toLowerCase()}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
