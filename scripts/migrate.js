// Applies db/migrations/*.sql in order, once each, to the database in DATABASE_URL.
// Usage: npm run migrate          (reads DATABASE_URL from .env)
// In Supabase: Project Settings → Database → Connection string (URI). Use the "Session pooler" one.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const envFile = path.join(root, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL isn't set. Add it to .env (Supabase → Project Settings → Database → Connection string).");
  process.exit(1);
}

const dir = path.join(root, "db", "migrations");
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const client = new pg.Client({ connectionString: url, ssl: { rejectUnauthorized: false } });

try {
  await client.connect();
  await client.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
  const done = new Set((await client.query("select name from schema_migrations")).rows.map((r) => r.name));
  let applied = 0;
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = fs.readFileSync(path.join(dir, file), "utf8");
    process.stdout.write(`Applying ${file} ... `);
    await client.query("begin");
    try {
      await client.query(sql);
      await client.query("insert into schema_migrations (name) values ($1)", [file]);
      await client.query("commit");
      console.log("done");
      applied++;
    } catch (error) {
      await client.query("rollback");
      console.log("failed");
      throw error;
    }
  }
  console.log(applied ? `${applied} migration(s) applied.` : "Database is up to date.");
} catch (error) {
  console.error(`Migration error: ${error.message}`);
  if (/password authentication failed/.test(error.message)) console.error("Check DATABASE_URL: replace [YOUR-PASSWORD] including the brackets, and percent-encode symbols in the password (or reset it to letters and numbers).");
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
