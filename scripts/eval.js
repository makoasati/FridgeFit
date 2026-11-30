// Evaluation: how well the AI reads receipts, order emails and fridge photos, how long it takes and
// what it costs, against the targets in Assignment #3. Ground truth is in docs/eval/cases.json.
//
//   node --env-file=.env scripts/eval.js                 every case once (6 AI calls, about $0.30)
//   node --env-file=.env scripts/eval.js --runs 3        each case 3 times, to see how steady it is
//   node --env-file=.env scripts/eval.js --only receipts receipts | pasted | photos
//   node --env-file=.env scripts/eval.js --effort low    try another effort (or --model claude-sonnet-5-5)
//
// Writes docs/eval/results.md (the table for the demo slides) and prints the same summary.
// This calls the real AI with your ANTHROPIC_API_KEY, so each run costs a little.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readReceipt, detectPhotoItems } from "../ai.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const flag = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback; };
const runs = Math.max(1, Number(flag("runs", 1)) || 1);
const only = flag("only", null);

const config = JSON.parse(fs.readFileSync(path.join(root, "config.json"), "utf8"));
if (flag("model")) config.model = config.photoModel = flag("model");
if (flag("effort")) config.photoEffort = config.receiptEffort = config.effort = flag("effort");
const effortLabel = () => `receipts ${config.receiptEffort || config.photoEffort || config.effort || "low"}, photos ${config.photoEffort || config.effort || "low"}`;
const cases = JSON.parse(fs.readFileSync(path.join(root, "docs/eval/cases.json"), "utf8"));

// Assignment #3 targets
const TARGETS = { lineRecall: 0.95, seconds: 10, dollars: 0.05, kindAccuracy: 0.9, photoRecall: 0.8 };

// US dollars per million tokens (platform.claude.com pricing). Thinking counts as output.
const PRICES = {
  "claude-opus-5-5": { in: 4, out: 20, cacheRead: 0.2, cacheWrite: 5 },
  "claude-sonnet-5-5": { in: 2, out: 10, cacheRead: 0.2, cacheWrite: 2.5 },
  "claude-haiku-5-5": { in: 0.1, out: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },   // prompts up to 100K tokens
};
function dollars(model, usage = {}) {
  const key = Object.keys(PRICES).find((k) => String(model || "").startsWith(k));
  const p = PRICES[key];
  if (!p) return null;
  return ((usage.input_tokens || 0) * p.in + (usage.output_tokens || 0) * p.out +
    (usage.cache_read_input_tokens || 0) * p.cacheRead + (usage.cache_creation_input_tokens || 0) * p.cacheWrite) / 1e6;
}

const MEDIA = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" };
function image(file) {
  const full = path.join(root, file);
  return { mediaType: MEDIA[path.extname(file).toLowerCase()], data: fs.readFileSync(full).toString("base64") };
}

const re = (s) => new RegExp(s, "i");
const textOf = (line) => `${line.name || ""} | ${line.raw || ""} | ${(line.guesses || []).join(" ")}`;

// Each expected item takes the first unused AI line that matches it. Lines left over that match an
// expected item are repeats (a receipt with 4 peanut butter lines); the rest are extras.
function scoreLines(expected, lines, ignore = []) {
  const used = new Set();
  const rows = expected.map((item) => {
    const i = lines.findIndex((l, n) => !used.has(n) && re(item.find).test(textOf(l)));
    if (i < 0) return { ...item, found: false };
    used.add(i);
    return { ...item, found: true, got: lines[i], kindOk: item.kinds.includes(lines[i].kind) };
  });
  const leftover = lines.filter((_, n) => !used.has(n));
  const repeats = leftover.filter((l) => expected.some((e) => re(e.find).test(textOf(l))));
  const extras = leftover.filter((l) => !repeats.includes(l) && !ignore.some((w) => re(w).test(textOf(l))));
  const found = rows.filter((r) => r.found);
  return {
    rows,
    recall: found.length / expected.length,
    kindAccuracy: found.length ? found.filter((r) => r.kindOk).length / found.length : 0,
    extras,
    repeats: repeats.length,
  };
}

async function timed(fn) {
  const started = Date.now();
  try {
    const result = await fn();
    return { result, seconds: (Date.now() - started) / 1000 };
  } catch (error) {
    return { error: error.message, seconds: (Date.now() - started) / 1000, result: error.result };
  }
}

const results = [];
const today = new Date().toLocaleDateString("en-CA");

async function runReceipt(c, kind) {
  for (let r = 0; r < runs; r++) {
    const source = kind === "pasted"
      ? { text: c.text, from: c.from, subject: c.subject, date: c.date, today }
      : { image: image(c.file), today };
    process.stdout.write(`  ${c.id}${runs > 1 ? ` (run ${r + 1})` : ""} ... `);
    const t = await timed(() => readReceipt(source, config));
    const cost = dollars(t.result?.model || config.model, t.result?.usage);
    if (t.error) { console.log(`error: ${t.error}`); results.push({ id: c.id, kind, error: t.error, seconds: t.seconds, cost }); continue; }
    const s = scoreLines(c.items, t.result.lines, c.ignore);
    const storeOk = c.store ? re(c.store).test(t.result.store) : null;
    const dateOk = c.date ? t.result.date.includes(c.date) : null;
    console.log(`${(s.recall * 100).toFixed(0)}% of lines, ${t.seconds.toFixed(1)}s, $${cost?.toFixed(3) ?? "?"}`);
    results.push({ id: c.id, kind, seconds: t.seconds, cost, ...s, storeOk, dateOk, model: t.result.model, usage: t.result.usage });
  }
}

async function runPhoto(c) {
  for (let r = 0; r < runs; r++) {
    process.stdout.write(`  ${c.id}${runs > 1 ? ` (run ${r + 1})` : ""} ... `);
    const t = await timed(() => detectPhotoItems(image(c.file), config));
    const cost = dollars(t.result?.model || config.model, t.result?.usage);
    if (t.error) { console.log(`error: ${t.error}`); results.push({ id: c.id, kind: "photo", error: t.error, seconds: t.seconds, cost }); continue; }
    const listed = [...t.result.items.map((i) => ({ name: i.name })), ...t.result.unclear.map((u) => ({ name: u.description, guesses: u.guesses }))];
    const found = c.mustFind.map((m) => ({ ...m, found: listed.some((l) => re(m.find).test(textOf(l))) }));
    const wrong = c.mustNotList.filter((m) => t.result.items.some((i) => re(m.find).test(i.name || "")));
    const recall = found.filter((f) => f.found).length / found.length;
    console.log(`${(recall * 100).toFixed(0)}% found, ${wrong.length} wrong, ${t.seconds.toFixed(1)}s, $${cost?.toFixed(3) ?? "?"}`);
    results.push({ id: c.id, kind: "photo", seconds: t.seconds, cost, recall, found, wrong, listed: listed.map((l) => l.name), unclear: t.result.unclear.length, model: t.result.model });
  }
}

console.log(`FridgeFit eval: ${config.photoModel || config.model}, effort ${effortLabel()}, ${runs} run${runs > 1 ? "s" : ""} per case\n`);
if (!process.env.ANTHROPIC_API_KEY) { console.error("ANTHROPIC_API_KEY isn't set. Run with: node --env-file=.env scripts/eval.js"); process.exit(1); }
if (!only || only === "receipts") { console.log("Receipt photos"); for (const c of cases.receipts) await runReceipt(c, "receipt"); }
if (!only || only === "pasted") { console.log("Pasted order email"); for (const c of cases.pasted) await runReceipt(c, "pasted"); }
if (!only || only === "photos") { console.log("Fridge photos"); for (const c of cases.photos) await runPhoto(c); }

/* ------------------------------ summary ------------------------------ */

fs.mkdirSync(path.join(root, "docs/eval"), { recursive: true });
fs.writeFileSync(path.join(root, "docs/eval/last-run.json"), JSON.stringify({ config: { model: config.photoModel || config.model, effort: effortLabel() }, results }, null, 1));

const ok = results.filter((r) => !r.error);
const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const pct = (x) => (x == null ? "n/a" : `${Math.round(x * 100)}%`);
const sec = (x) => (x == null ? "n/a" : `${x.toFixed(1)} s`);
const usd = (x) => (x == null ? "n/a" : `$${x.toFixed(3)}`);
const pass = (good) => (good == null ? "" : good ? "met" : "missed");
const receiptRuns = ok.filter((r) => r.kind !== "photo");
const photoRuns = ok.filter((r) => r.kind === "photo");
const allLines = receiptRuns.reduce((n, r) => n + r.rows.length, 0);
const foundLines = receiptRuns.reduce((n, r) => n + r.rows.filter((x) => x.found).length, 0);
const kindRight = receiptRuns.reduce((n, r) => n + r.rows.filter((x) => x.kindOk).length, 0);
const lineRecall = allLines ? foundLines / allLines : null;
const kindAccuracy = foundLines ? kindRight / foundLines : null;
const scanSeconds = mean(ok.map((r) => r.seconds));
const slowest = ok.length ? Math.max(...ok.map((r) => r.seconds)) : null;
const scanCost = mean(ok.map((r) => r.cost).filter((x) => x != null));
const photoRecall = mean(photoRuns.map((r) => r.recall));

const md = [];
md.push(`# FridgeFit evaluation`, "");
md.push(`Run ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC with \`${config.photoModel || config.model}\`, effort ${effortLabel()}, ${runs} run${runs > 1 ? "s" : ""} per case. Ground truth: \`docs/eval/cases.json\`. Re-run with \`node --env-file=.env scripts/eval.js\`.`, "");
md.push(`| Measure | Result | Target (Assignment #3) | |`, `|---|---|---|---|`);
md.push(`| Receipt lines read (${foundLines} of ${allLines}) | ${pct(lineRecall)} | 95% | ${pass(lineRecall == null ? null : lineRecall >= TARGETS.lineRecall)} |`);
md.push(`| Sorted right (perishable / pantry / not food) | ${pct(kindAccuracy)} | 90% | ${pass(kindAccuracy == null ? null : kindAccuracy >= TARGETS.kindAccuracy)} |`);
md.push(`| Fridge photo: key items found | ${pct(photoRecall)} | 80% | ${pass(photoRecall == null ? null : photoRecall >= TARGETS.photoRecall)} |`);
md.push(`| Seconds per scan (average / slowest) | ${sec(scanSeconds)} / ${sec(slowest)} | under 10 s | ${pass(scanSeconds == null ? null : scanSeconds < TARGETS.seconds)} |`);
md.push(`| Cost per scan (average) | ${usd(scanCost)} | under $0.05 | ${pass(scanCost == null ? null : scanCost < TARGETS.dollars)} |`);
md.push(`| Failed calls | ${results.length - ok.length} of ${results.length} | 0 | ${pass(results.length === ok.length)} |`, "");

md.push(`## Each case`, "", `| Case | Lines read | Sorted right | Extras | Store / date | Time | Cost |`, `|---|---|---|---|---|---|---|`);
for (const r of results) {
  if (r.error) { md.push(`| ${r.id} | error: ${r.error} | | | | ${sec(r.seconds)} | ${usd(r.cost)} |`); continue; }
  if (r.kind === "photo") { md.push(`| ${r.id} (photo) | ${pct(r.recall)} of key items | | ${r.wrong.length} wrong | | ${sec(r.seconds)} | ${usd(r.cost)} |`); continue; }
  const sd = [r.storeOk, r.dateOk].map((x) => (x == null ? "n/a" : x ? "yes" : "no")).join(" / ");
  md.push(`| ${r.id} | ${pct(r.recall)} | ${pct(r.kindAccuracy)} | ${r.extras.length} | ${sd} | ${sec(r.seconds)} | ${usd(r.cost)} |`);
}
md.push("");

const misses = [];
for (const r of ok) {
  if (r.kind === "photo") {
    for (const f of r.found.filter((x) => !x.found)) misses.push(`- ${r.id}: missed ${f.label}`);
    for (const w of r.wrong) misses.push(`- ${r.id}: listed ${w.label}`);
    continue;
  }
  for (const x of r.rows.filter((x) => !x.found)) misses.push(`- ${r.id}: missed ${x.label}`);
  for (const x of r.rows.filter((x) => x.found && !x.kindOk)) misses.push(`- ${r.id}: ${x.label} sorted as ${x.got.kind} (expected ${x.kinds.join(" or ")})`);
  for (const l of r.extras) misses.push(`- ${r.id}: extra line "${l.raw || l.name}" (${l.kind})`);
}
md.push(`## What went wrong`, "", ...(misses.length ? misses : ["Nothing: every expected line was read and sorted right."]), "");
md.push(`Cost uses list prices per million tokens (${Object.entries(PRICES).map(([k, p]) => `${k} $${p.in} in / $${p.out} out`).join("; ")}), thinking counted as output. Time is the whole AI call from this laptop, not including the upload from a phone.`);

fs.mkdirSync(path.join(root, "docs/eval"), { recursive: true });
fs.writeFileSync(path.join(root, "docs/eval/results.md"), md.join("\n") + "\n");
console.log("\n" + md.slice(0, 12).join("\n"));
console.log(`\nFull report: docs/eval/results.md`);
