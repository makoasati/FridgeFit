/*
 * FridgeFit: adding groceries with the real AI
 * --------------------------------------------
 * Three ways in, one review screen:
 *   - Add a receipt: photo or screenshot -> /api/receipt, or pasted text -> /api/receipt-text
 *   - Snap your fridge or pantry -> /api/photo   (AI lists what it sees, marks what it can't tell with "?")
 *   - Connect Gmail              -> /api/gmail/* (read-only; AI reads grocery receipt and order emails)
 * Anything the AI can't identify becomes a question the user answers by tapping a guess, typing, or speaking.
 * With the real AI off, the old simulated flows run instead.
 */

const GMAIL = { configured: false, connected: false, email: "" };

function refreshGmailStatus() {
  if (!location.protocol.startsWith("http")) return Promise.resolve();
  return apiFetch("/api/gmail/status").then((r) => r.json()).then((s) => Object.assign(GMAIL, s)).catch(() => {});
}
refreshGmailStatus();

// The Google sign-in window tells us when it's done
window.addEventListener("message", (e) => {
  if (e.origin !== location.origin || !e.data || e.data.type !== "gmail-connected") return;
  refreshGmailStatus().then(() => {
    log("Setup", `Connected Gmail (${GMAIL.email})`);
    if (state.screen === "email") render();
  });
});

function newScan(source) {
  return { source, stage: "pick", dataUrl: null, image: null, photos: [], error: "", receipt: null, emails: null, items: [], pantry: [], questions: [], text: "" };
}

const SOURCE_LABEL = { receipt: "receipt", photo: "photo", email: "email", paste: "pasted email", forward: "forwarded emails", outlook: "Outlook email" };

/* ---------------------------- entry points ---------------------------- */

function snapReceipt() {
  if (BACKEND.mode !== "real") {
    log("Setup", "Chose: Snap a receipt (sample receipt, simulated)");
    return go("receipt");
  }
  log("Setup", "Chose: Add a receipt, photo or screenshot (real AI)");
  state.scan = newScan("receipt");
  go("receiptPhoto");
}

function snapFridge() {
  if (BACKEND.mode !== "real") {
    log("Setup", "Tapped Snap your fridge (optional, simulated)");
    log("AI", SIM.fridgePhotoResult);
    return toast(SIM.fridgePhotoResult);
  }
  log("Setup", "Chose: Snap your fridge or pantry (real AI)");
  state.scan = newScan("photo");
  go("fridgePhoto");
}

/* Paste a receipt or order email: works for everyone, no Gmail access needed */
function pasteReceipt() {
  log("Setup", "Chose: Add a receipt, pasted text (real AI)");
  state.scan = newScan("paste");
  go("pasteReceipt");
}

screens.pasteReceipt = () => {
  const s = state.scan;
  const reading = s.stage === "reading";
  return `
    ${setupProgress(4)}
    <h2>Paste a receipt</h2>
    <p class="muted">Open an order confirmation, e-receipt or order page (Instacart, Walmart, Whole Foods, Amazon Fresh and more), select all, copy, and paste it here. We'll pick out the perishables.</p>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    <textarea id="pasteBox" class="paste-box" rows="10" placeholder="Paste the email here" ${reading ? "disabled" : ""}
      oninput="state.scan.text = this.value">${escapeHtml(s.text || "")}</textarea>
    <p class="small-text muted">Only the text you paste is read. It isn't stored.</p>
    ${reading
      ? `<div class="loading-card"><div class="spinner"></div><span>Reading your receipt...</span></div>`
      : `<button class="btn primary block" onclick="readPastedReceipt()">Find my groceries</button>`}
    ${reading ? "" : `<button class="link" onclick="snapReceipt()">Use a photo or screenshot instead</button>${backLink()}`}`;
};

async function readPastedReceipt() {
  const s = state.scan;
  s.text = (document.getElementById("pasteBox") || {}).value || s.text || "";
  if (s.text.trim().length < 20) { s.error = "Paste the whole email first. It looks too short to be a receipt."; return render(); }
  Object.assign(s, { stage: "reading", error: "" });
  render();
  try {
    const res = await apiFetch("/api/receipt-text", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: s.text, today: localDate() }) });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { detail: data.detail });
    if (!data.lines.length) throw new Error(`We couldn't find any groceries in that text${data.problem ? `: ${data.problem}` : "."} Try pasting the full email.`);
    s.receipt = { store: data.store, date: data.date, lines: data.lines };
    addReceiptLines(s, data.lines, data.store ? `in your ${data.store} email` : "in the email you pasted", data.date);
    log("AI", `Pasted email (${data.model}): ${data.store || "store unknown"}, ${data.lines.length} lines: ${summarizeLines(data.lines)}`);
    s.text = "";                                   // done with it; don't keep the email around
    s.stage = "review";
    go("scanReview");
  } catch (error) {
    log("AI", `Pasted email failed: ${error.detail || error.message}`);
    Object.assign(s, { stage: "pick", error: error.message });
    render();
  }
}

function connectEmail() {
  if (BACKEND.mode !== "real") {
    log("Setup", "Tapped Connect email or online grocery orders (simulated)");
    log("AI", SIM.connectEmailResult);
    return toast(SIM.connectEmailResult);
  }
  log("Setup", "Chose: Connect Gmail (real AI)");
  state.scan = newScan("email");
  refreshGmailStatus().then(() => go("email"));
}

/* ------------------------------- photos ------------------------------- */

/* Shrink the photo before sending it: about 1568 px on the long side is what the model works with,
   and it keeps uploads small and requests cheap. */
function resizeImage(file, maxSide = 1568) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn't read that file."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("That file isn't a photo the app can open."));
      img.onload = () => {
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const canvas = document.createElement("canvas");
        canvas.width = Math.round(img.width * scale);
        canvas.height = Math.round(img.height * scale);
        canvas.getContext("2d").drawImage(img, 0, 0, canvas.width, canvas.height);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
        resolve({ dataUrl, mediaType: "image/jpeg", data: dataUrl.split(",")[1], width: canvas.width, height: canvas.height });
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

// Two buttons: one opens the camera on a phone, the other lets you pick existing photos
// (fridge scans take several at once: the door, the drawers, the pantry)
function photoButtons(primary) {
  const fridge = state.scan.source === "photo";
  const more = fridge && state.scan.photos.length > 0;
  if (more && state.scan.photos.length >= MAX_SCAN_PHOTOS) return "";
  return `
    <label class="btn ${primary ? "primary" : "ghost"} block photo-pick">${icon("camera")}${more ? "Take another photo" : "Take a photo"}
      <input type="file" accept="image/*" capture="environment" onchange="pickScanPhoto(this)" hidden>
    </label>
    <label class="btn ghost block photo-pick">${icon("image")}${state.screen === "receiptPhoto" ? "Upload a photo or screenshot" : more ? "Add more photos" : "Upload photos"}
      <input type="file" accept="image/*" ${fridge ? "multiple" : ""} onchange="pickScanPhoto(this)" hidden>
    </label>`;
}

/* Demo visitors (no sign-in) can use our sample receipt or fridge photo instead of their own.
   The real AI still reads it. The sample receipt counts as bought yesterday, so nothing shows as expired. */
const isDemoUser = () => !!(BACKEND.user && BACKEND.user.demo);
const SAMPLE = { receipt: { file: "/samples/receipt.png", label: "Use our sample receipt" }, photo: { file: "/samples/fridge.jpg", label: "Use our sample fridge photo" } };
function sampleButton(source) {
  const sample = SAMPLE[source];
  return sample ? `<div class="notice">Demo: no receipt or fridge handy? Use ours. The AI reads it for real.</div>
    <button class="btn primary block" onclick="useSample('${source}')">${icon("sparkle")}${sample.label}</button>` : "";
}
async function useSample(source) {
  try {
    const blob = await (await fetch(SAMPLE[source].file)).blob();
    const file = new File([blob], SAMPLE[source].file.split("/").pop(), { type: blob.type || "image/jpeg" });
    state.scan.sample = true;
    await pickScanPhoto({ files: [file] });
    log("Setup", `Demo: loaded the sample ${SOURCE_LABEL[source]}`);
  } catch (error) {
    Object.assign(state.scan, { error: "Couldn't load the sample. Please try again." });
    render();
  }
}
function yesterday() {
  const d = new Date(Date.now() - 864e5);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

async function pickScanPhoto(input) {
  const file = input.files && input.files[0];
  if (!file) return;
  if (state.scan.source === "photo") return addFridgePhotos([...input.files], input);
  try {
    const photo = await resizeImage(file);
    Object.assign(state.scan, { stage: "preview", dataUrl: photo.dataUrl, image: { mediaType: photo.mediaType, data: photo.data }, error: "" });
    log("Setup", `Added a ${SOURCE_LABEL[state.scan.source]} photo (${photo.width}×${photo.height}, ${Math.round((photo.data.length * 3) / 4 / 1024)} KB after resizing)`);
  } catch (error) {
    Object.assign(state.scan, { stage: "pick", error: error.message });
  }
  render();
}

/* Fridge scans: up to 6 photos in one go. Each is kept at up to 2400 px so the close-up tiles cut
   from it stay sharp; only the tiles are sent. */
const MAX_SCAN_PHOTOS = 6;
async function addFridgePhotos(files, input) {
  const s = state.scan;
  const room = MAX_SCAN_PHOTOS - s.photos.length;
  const errors = [];
  for (const file of files.slice(0, room)) {
    try {
      const photo = await resizeImage(file, 2400);
      s.photos.push({ dataUrl: photo.dataUrl, width: photo.width, height: photo.height });
      log("Setup", `Added fridge photo ${s.photos.length} (${photo.width}×${photo.height})`);
    } catch (error) { errors.push(error.message); }
  }
  if (input && "value" in input) input.value = "";
  const skipped = files.length > room ? ` You can add up to ${MAX_SCAN_PHOTOS} photos at a time, so ${files.length - room} were left out.` : "";
  syncFirstPhoto(s);
  Object.assign(s, { stage: s.photos.length ? "preview" : "pick", error: ((errors[0] || "") + skipped).trim() });
  render();
}
function syncFirstPhoto(s) {
  s.dataUrl = s.photos[0] ? s.photos[0].dataUrl : null;
  s.image = s.photos[0] ? { mediaType: "image/jpeg", data: s.photos[0].dataUrl.split(",")[1] } : null;
}
function removeScanPhoto(n) {
  const s = state.scan;
  s.photos.splice(n, 1);
  syncFirstPhoto(s);
  if (!s.photos.length) s.stage = "pick";
  render();
}
function photoStrip(s) {
  const reading = s.stage === "reading";
  const many = s.photos.length > 1;
  return `<div class="photo-strip ${many ? "many" : ""} ${reading ? "reading" : ""}">${s.photos.map((p, n) => `
    <div class="photo-preview ${reading ? "reading" : ""}"><img src="${p.dataUrl}" alt="Photo ${n + 1}">
      ${!reading ? `<button class="photo-remove" onclick="removeScanPhoto(${n})" aria-label="Remove photo ${n + 1}">×</button>` : ""}
    </div>`).join("")}
    ${reading ? `<div class="scan-overlay"><div class="spinner"></div>${many ? `Looking at your ${s.photos.length} photos...` : "Looking at your photo..."}<small>About 10 seconds</small></div>` : ""}
  </div>`;
}

function photoScreen({ title, intro, notes, tips, findLabel, readingText, altLink }) {
  const s = state.scan;
  return `
    ${setupProgress(4)}
    <h2>${title}</h2>
    <p class="muted">${intro}</p>
    <div class="expect-card">${notes.map(([icon, head, text]) => `<div class="expect-row"><span class="expect-icon">${window.icon(icon)}</span><div><b>${head}</b><span>${text}</span></div></div>`).join("")}</div>
    <ul class="photo-tips">${tips.map((t) => `<li>${t}</li>`).join("")}</ul>
    ${s.source === "photo" && s.photos.length ? photoStrip(s) : s.dataUrl ? `<div class="photo-preview ${s.stage === "reading" ? "reading" : ""}"><img src="${s.dataUrl}" alt="Your photo">
      ${s.stage === "reading" ? `<div class="scan-overlay"><div class="spinner"></div>${readingText}</div>` : ""}</div>` : ""}
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}<div class="row" style="margin-top:8px"><button class="btn ghost small" onclick="addVia('type')">${icon("pencil", "sm")}Type it in instead</button></div></div>` : ""}
    ${s.stage === "pick" && isDemoUser() ? sampleButton(s.source) : ""}
    ${s.stage === "pick" ? photoButtons(!isDemoUser()) : ""}
    ${s.stage === "preview" ? `<button class="btn primary block" onclick="readScan()">${findLabel}</button>${photoButtons(false)}` : ""}
    ${s.stage !== "reading" ? altLink : ""}`;
}

const backLink = () => state.inventory.length
  ? `<button class="link" onclick="go('perishables')">Back to my perishables</button>`
  : `<button class="link" onclick="go('addGroceries')">Choose another way</button>`;

screens.receiptPhoto = () => photoScreen({
  title: "Add a receipt",
  intro: "Take a photo of a paper receipt, or upload a screenshot of an order email or app (Instacart, Walmart, Amazon Fresh and more). We'll read every line and keep the perishables. If a line is too abbreviated to tell, we'll ask you.",
  notes: [
    ["jar", "Pantry items are saved without an expiry.", "Rice, oil, spices and other shelf-stable food go in your Pantry list, so recipes know you have them."],
    ["hourglass", "Freshness is an estimate.", "We count from the purchase date and show a range, never an exact date."],
  ],
  tips: ["Paper receipt: lay it flat in good light, top to bottom in the frame. A long receipt is fine as one photo.", "Screenshot: include the item list. For a long order, add one screenshot, then \"Add another receipt\" for the rest."],
  findLabel: "Read my receipt",
  readingText: "Reading your receipt...",
  altLink: `<button class="btn ghost block" onclick="pasteReceipt()">${icon("clipboard")}Paste the receipt text instead</button>${backLink()}${BACKEND.mode === "real" ? "" : `<button class="link" onclick="go('receipt')">Try the sample receipt instead</button>`}`,
});

screens.fridgePhoto = () => photoScreen({
  title: "Snap your fridge or pantry",
  intro: "We'll list the perishables we can see and mark anything we can't tell with a ?, so you can tell us what it is.",
  notes: [
    ["camera", "We only see what's in the photos.", `Add up to ${MAX_SCAN_PHOTOS} at once: the shelves, each door, the drawers. Close-ups find more.`],
    ["hourglass", "Freshness from a photo is a rough guess.", "It's always shown as a range, never an exact date."],
  ],
  tips: ["Open the door wide and use good light.", "Get as many shelves in the frame as you can.", "Labels facing you help.", "Food on the counter or still in its packaging works too."],
  findLabel: "Find my food",
  readingText: "Looking at your photo...",
  altLink: backLink(),
});

async function readScan() {
  const s = state.scan;
  if (!s.image) return;
  const endpoint = s.source === "receipt" ? "/api/receipt" : "/api/photo";
  Object.assign(s, { stage: "reading", error: "" });
  render();
  try {
    const started = Date.now();
    const body = s.source === "photo"
      ? { photos: await Promise.all(s.photos.map((p) => cutTiles(p.dataUrl, tilePlan(s.photos.length)).then((tiles) => ({ tiles })))), today: localDate() }
      : { ...s.image, today: localDate() };
    const res = await apiFetch(endpoint, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { detail: data.detail });
    if (s.source === "receipt") {
      if (data.problem && !data.lines.length) throw new Error(`We couldn't read this receipt: ${data.problem}`);
      s.receipt = { store: data.store, date: data.date, lines: data.lines };
      if (s.sample) data.date = s.receipt.date = yesterday();   // the demo receipt was bought "yesterday"
      addReceiptLines(s, data.lines, data.store ? `on your ${data.store} receipt` : "on your receipt", data.date);
      log("AI", `Receipt (${data.model}): ${data.store || "store unknown"}, ${data.lines.length} lines: ${summarizeLines(data.lines)}`);
    } else {
      if (data.photoProblem && !data.items.length) throw new Error(`We couldn't read this photo: ${data.photoProblem} Try another one with good light.`);
      s.items = data.items;
      s.tiles = data.tiles || null;
      // At most 3 questions per photo, fastest-spoiling first (the AI orders them): every question is work for the person
      s.questions = data.unclear.slice(0, MAX_PHOTO_QUESTIONS).map((u, n) => newQuestion(`p${n}`, u.description, u.guesses, { x: u.x, y: u.y, photo: u.photo || 0 }));
      addCloseUps(s);
      const tiles = data.tiles ? `, ${data.tiles.read} of ${data.tiles.total} close-ups read in ${((Date.now() - started) / 1000).toFixed(1)} s` : "";
      log("AI", `Photo (${data.model}${tiles}): found ${data.items.length} item(s): ${data.items.map((i) => `${i.name} (${i.confidence})`).join(", ") || "none"}; ${data.unclear.length} marked "?": ${data.unclear.map((u) => u.description).join("; ") || "none"}`);
    }
    s.stage = "review";
    go("scanReview");
  } catch (error) {
    log("AI", `${SOURCE_LABEL[s.source]} scan failed: ${error.detail || error.message}`);
    Object.assign(s, { stage: "preview", error: error.message });
    render();
  }
}

function summarizeLines(lines) {
  const count = (k) => lines.filter((l) => l.kind === k).length;
  return `${count("perishable")} perishable, ${count("pantry")} pantry, ${count("nonfood")} not food, ${count("unclear")} unclear`;
}

// Receipt and email lines: perishables become items, unclear lines become questions
function addReceiptLines(s, lines, where, purchaseDate) {
  lines.forEach((line) => {
    if (line.kind === "perishable") s.items.push({ ...line, purchaseDate });
    // Shelf-stable food is kept too (no expiry), so recipes know the person has it
    if (line.kind === "pantry") s.pantry.push({ ...line, purchaseDate });
    if (line.kind === "unclear") s.questions.push(newQuestion(`q${s.questions.length}`, `"${line.raw}" ${where}`, line.guesses, { guess: { ...line, purchaseDate } }));
  });
}

/* ------------------------------- Gmail ------------------------------- */

screens.email = () => {
  const s = state.scan;
  const g = GMAIL;
  let body;
  if (!g.configured) {
    body = `
      <div class="notice warn">Gmail isn't set up on this laptop yet. It needs a Google sign-in key in the <code>.env</code> file. The README explains how, under "Connect Gmail".</div>
      <button class="btn primary block" onclick="snapReceipt()">${icon("receipt")}Snap a receipt instead</button>`;
  } else if (!g.connected) {
    body = `
      <div class="expect-card">
        <div class="expect-row"><span class="expect-icon">${icon("lock")}</span><div><b>Read-only.</b><span>FridgeFit can read your email but can't send, delete or change anything. You can disconnect any time.</span></div></div>
        <div class="expect-row"><span class="expect-icon">${icon("receipt")}</span><div><b>Only grocery receipts and orders.</b><span>We search the last 3 weeks for receipts and orders from grocery stores and delivery apps, and read only those.</span></div></div>
        <div class="expect-row"><span class="expect-icon">${icon("sparkle")}</span><div><b>Read by AI, then forgotten.</b><span>Matching emails are sent to our AI provider (Anthropic) to pick out the food. We don't store the email text, use it for ads, sell it, or use it to train AI models.</span></div></div>
      </div>
      <p class="small-text muted">FridgeFit's use of information received from Google APIs will adhere to the Google API Services User Data Policy, including the Limited Use requirements. <a href="/privacy.html" target="_blank" rel="noopener">Privacy policy</a></p>
      <button class="btn primary block" onclick="connectGmail()">Connect Gmail</button>`;
  } else {
    body = `
      <div class="notice ok">Connected as ${escapeHtml(g.email)}</div>
      ${s.stage === "reading"
        ? `<div class="loading-card"><div class="spinner"></div><span>Looking for grocery receipts and reading them...</span></div>`
        : `<button class="btn primary block" onclick="scanGmail()">Find my grocery receipts</button>`}
      <button class="link" onclick="disconnectGmail()">Disconnect Gmail</button>`;
  }
  return `
    ${setupProgress(4)}
    <h2>Connect Gmail</h2>
    <p class="muted">We'll find recent grocery receipts and online orders, and add the perishables to your list.</p>
    ${s.error ? `<div class="notice warn">${escapeHtml(s.error)}</div>` : ""}
    ${body}
    ${s.stage !== "reading" ? backLink() : ""}`;
};

function connectGmail() {
  const popup = window.open("/auth/google", "gmail-sign-in", "width=520,height=700");
  if (!popup) toast("Allow pop-ups for this page so the Google sign-in window can open.");
  log("Setup", "Opened Google sign-in for Gmail");
}

async function disconnectGmail() {
  await apiFetch("/api/gmail/disconnect", { method: "POST" }).catch(() => {});
  await refreshGmailStatus();
  log("Setup", "Disconnected Gmail");
  render();
}

async function scanGmail() {
  const s = state.scan;
  Object.assign(s, { stage: "reading", error: "" });
  render();
  try {
    const res = await apiFetch("/api/gmail/scan", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ today: localDate() }) });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { detail: data.detail });
    const useful = data.emails.filter((e) => e.lines && e.lines.length);
    log("AI", `Gmail: ${data.emails.length} matching email(s), ${useful.length} with grocery items`);
    if (!useful.length) {
      const why = data.emails.length ? "The emails we found didn't list any groceries." : "We didn't find grocery receipts or orders from the last 3 weeks.";
      return Object.assign(s, { stage: "pick", error: `${why} Try a receipt photo instead.` }) && render();
    }
    s.emails = data.emails;
    useful.forEach((e) => addReceiptLines(s, e.lines, `in your ${e.store || "grocery"} email`, e.purchaseDate || e.date));
    s.stage = "review";
    go("scanReview");
  } catch (error) {
    log("AI", `Gmail scan failed: ${error.message}`);
    Object.assign(s, { stage: "pick", error: error.message });
    render();
  }
}

/* -------------------------- questions (? items) -------------------------- */

const capitalize = (t) => String(t).charAt(0).toUpperCase() + String(t).slice(1);

function newQuestion(id, detail, guesses, extra = {}) {
  return { id, detail: capitalize(detail), guesses: (guesses || []).map(capitalize), draft: "", when: "soon", status: "open", answer: "", x: null, y: null, ...extra };
}

const findQuestion = (id) => state.scan && state.scan.questions.find((q) => q.id === id);

/* Close-ups: a square cut from the fridge photo around each "?" (the AI gives the spot as x/y
   percentages), with the same ? pin drawn on it, so people can see what's being asked about without
   scrolling back up. The AI's spot is approximate, so the crop is wide enough to show the shelf around
   it. Kept on the item once the person says what it is (a ~6 KB JPEG); the full photo is never saved. */
const CLOSE_UP_PX = 220;

/* A copy of a close-up with a labeled grid (A1, B1... ) for the AI to say where each thing is.
   Models name a labeled cell much more reliably than they guess x/y coordinates. It's only for
   saying where, so it's sent smaller and at lower quality than the clean close-up. */
function gridCopy(source, maxSide = 800) {
  const scale = Math.min(1, maxSide / Math.max(source.width, source.height));
  const w = Math.round(source.width * scale), h = Math.round(source.height * scale);
  const cols = w >= h ? 6 : 4, rows = Math.max(3, Math.round((cols * h) / w));
  const canvas = document.createElement("canvas");
  canvas.width = w; canvas.height = h;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(source, 0, 0, w, h);
  const cw = w / cols, ch = h / rows;
  ctx.lineWidth = Math.max(1.5, w / 600);
  ctx.strokeStyle = "rgba(0,0,0,.55)";
  for (let i = 1; i < cols; i++) { ctx.beginPath(); ctx.moveTo(i * cw, 0); ctx.lineTo(i * cw, h); ctx.stroke(); }
  for (let j = 1; j < rows; j++) { ctx.beginPath(); ctx.moveTo(0, j * ch); ctx.lineTo(w, j * ch); ctx.stroke(); }
  const size = Math.round(Math.min(cw, ch) * 0.2);
  ctx.font = `bold ${size}px sans-serif`;
  ctx.textBaseline = "top";
  for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
    const label = String.fromCharCode(65 + i) + (j + 1);
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = "rgba(0,0,0,.7)"; ctx.fillRect(i * cw + 2, j * ch + 2, tw + size * 0.5, size * 1.2);
    ctx.fillStyle = "#fff"; ctx.fillText(label, i * cw + 2 + size * 0.25, j * ch + 2 + size * 0.1);
  }
  const url = canvas.toDataURL("image/jpeg", 0.6);
  return { mediaType: "image/jpeg", data: url.split(",")[1], cols, rows };
}

/* How many close-ups per photo, so a scan is about 8 AI calls in total, all sent at once
   (the same rule as tilePlan in lib/photo-merge.js on the server). */
function tilePlan(photoCount) {
  return photoCount <= 1 ? 6 : photoCount === 2 ? 4 : photoCount <= 4 ? 2 : 1;
}

/* Cut a photo into overlapping close-ups. The AI reads each one on its own, in parallel: on one wide
   shot it lists the obvious things and stops; on close-ups it also finds the small things on door shelves.
   Each tile says where it sits on the photo (box, in percent) so the server can put positions back. */
const TILE_OVERLAP = 0.12;
async function cutTiles(dataUrl, count) {
  const img = await new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error("Couldn't open that photo."));
    im.src = dataUrl;
  });
  const W = img.naturalWidth, H = img.naturalHeight, portrait = H >= W;
  const [cols, rows] = count >= 6 ? (portrait ? [2, 3] : [3, 2]) : count >= 4 ? [2, 2] : count >= 2 ? (portrait ? [1, 2] : [2, 1]) : [1, 1];
  const maxSide = cols * rows === 1 ? 1400 : 1100;
  const tiles = [];
  for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) {
    const x0 = Math.max(0, (i - TILE_OVERLAP) / cols), x1 = Math.min(1, (i + 1 + TILE_OVERLAP) / cols);
    const y0 = Math.max(0, (j - TILE_OVERLAP) / rows), y1 = Math.min(1, (j + 1 + TILE_OVERLAP) / rows);
    const sw = (x1 - x0) * W, sh = (y1 - y0) * H;
    const scale = Math.min(1.5, maxSide / Math.max(sw, sh));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(sw * scale); canvas.height = Math.round(sh * scale);
    canvas.getContext("2d").drawImage(img, x0 * W, y0 * H, sw, sh, 0, 0, canvas.width, canvas.height);
    const url = canvas.toDataURL("image/jpeg", 0.85);
    tiles.push({ mediaType: "image/jpeg", data: url.split(",")[1], grid: gridCopy(canvas), box: { x: x0 * 100, y: y0 * 100, w: (x1 - x0) * 100, h: (y1 - y0) * 100 } });
  }
  return tiles;
}
const MAX_PHOTO_QUESTIONS = 3;
function cropCloseUp(img, x, y, pin = true) {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
  const w = img.naturalWidth, h = img.naturalHeight;
  const side = Math.round(Math.min(w, h) * 0.38);
  const cx = Math.min(Math.max((x / 100) * w - side / 2, 0), w - side);
  const cy = Math.min(Math.max((y / 100) * h - side / 2, 0), h - side);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CLOSE_UP_PX;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, cx, cy, side, side, 0, 0, CLOSE_UP_PX, CLOSE_UP_PX);
  if (!pin) return canvas.toDataURL("image/jpeg", 0.8);
  // The ? pin, where it sits on the big photo
  const px = (((x / 100) * w - cx) / side) * CLOSE_UP_PX, py = (((y / 100) * h - cy) / side) * CLOSE_UP_PX;
  ctx.beginPath(); ctx.arc(px, py, 15, 0, Math.PI * 2);
  ctx.fillStyle = "#A2681C"; ctx.fill(); ctx.lineWidth = 2.5; ctx.strokeStyle = "#fff"; ctx.stroke();
  ctx.fillStyle = "#fff"; ctx.font = "bold 18px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle"; ctx.fillText("?", px, py + 1);
  return canvas.toDataURL("image/jpeg", 0.8);
}
function addCloseUps(s) {
  const sources = s.photos.length ? s.photos.map((p) => p.dataUrl) : s.dataUrl ? [s.dataUrl] : [];
  sources.forEach((url, n) => {
    const img = new Image();
    img.onload = () => {
      for (const q of s.questions.filter((q) => (q.photo || 0) === n)) {
        try { q.thumb = cropCloseUp(img, q.x, q.y) || undefined; } catch {}
      }
      for (const it of s.items.filter((it) => (it.photo || 0) === n)) {   // identified items: the same view, without the ? pin
        try { it.thumb = cropCloseUp(img, it.x, it.y, false) || undefined; } catch {}
      }
      if (state.scan === s) render();
    };
    img.src = url;
  });
}
const isCloseUp = (t) => typeof t === "string" && t.startsWith("data:image/jpeg;base64,");
const closeUpImg = (t, cls = "close-up") => (isCloseUp(t) ? `<img class="${cls}" src="${t}" alt="Close-up from your photo">` : "");

function questionCard(q, number) {
  const badge = number ? `<span class="q-badge">? ${number}</span>` : "";
  if (q.status === "answered") {
    return `<div class="q-done">${number ? `<span class="q-badge done">${icon("check", "sm")} ${number}</span>` : icon("check", "sm")} ${closeUpImg(q.thumb, "close-up mini")}${escapeHtml(q.detail)}: <b>${escapeHtml(q.answer)}</b>, ${ADD_WHEN[q.when].label.toLowerCase()} <button class="link" onclick="reopenQuestion('${q.id}')">Change</button></div>`;
  }
  if (q.status === "skipped") {
    return `<div class="q-done muted">${number ? `<span class="q-badge done">${number}</span>` : ""} ${closeUpImg(q.thumb, "close-up mini")}${escapeHtml(q.detail)}: skipped <button class="link" onclick="reopenQuestion('${q.id}')">Change</button></div>`;
  }
  return `
    <div class="question-card ask" id="q-${q.id}">
      <div class="q-title">${badge} What is this?</div>
      <div class="q-head">${closeUpImg(q.thumb)}<p class="q-text">${escapeHtml(q.detail)}</p></div>
      ${q.guesses.length ? `<div class="chips">${q.guesses.map((g, i) => chip(g, q.draft === g, `pickGuess('${q.id}', ${i})`)).join("")}</div>` : ""}
      <div class="answer-row">
        <input id="qa-${q.id}" value="${escapeHtml(q.draft)}" placeholder="Type or say what it is" oninput="draftAnswer('${q.id}', this.value)">
        <button class="mic ${state.listening === q.id ? "on" : ""}" onclick="listen('${q.id}')" title="Say what it is" aria-label="Say what it is">${icon("mic")}</button>
      </div>
      ${state.listening === q.id ? `<p class="small-text listening">Listening... say what it is.</p>` : ""}
      <span class="small-text muted">When does it need using?</span>
      <div class="chips">${Object.keys(ADD_WHEN).map((k) => chip(ADD_WHEN[k].label, q.when === k, `pickQuestionWhen('${q.id}', '${k}')`)).join("")}</div>
      <div class="row">
        <button class="btn primary small" onclick="answerQuestion('${q.id}')">Save</button>
        <button class="btn ghost small" onclick="skipQuestion('${q.id}')">Not food / skip</button>
      </div>
    </div>`;
}

function draftAnswer(id, value) {
  const q = findQuestion(id);
  if (q) q.draft = value;
}

function pickGuess(id, index) {
  const q = findQuestion(id);
  q.draft = q.guesses[index];
  render();
}

function pickQuestionWhen(id, when) {
  const q = findQuestion(id);
  q.when = when;
  render();
}

function answerQuestion(id) {
  const q = findQuestion(id);
  const input = document.getElementById(`qa-${id}`);
  const answer = ((input && input.value) || q.draft).trim();
  if (!answer) return toast("Tap a guess, type it, or tap the microphone and say it.");
  Object.assign(q, { status: "answered", answer: capitalize(answer), draft: answer });
  log("Feedback", `Answered "${q.detail}": ${answer} (needs using ${ADD_WHEN[q.when].label.toLowerCase()})`);
  render();
}

function skipQuestion(id) {
  const q = findQuestion(id);
  q.status = "skipped";
  log("Feedback", `Skipped "${q.detail}" (not food, or not sure)`);
  render();
}

function reopenQuestion(id) {
  findQuestion(id).status = "open";
  render();
}

function focusQuestion(id) {
  const el = document.getElementById(`q-${id}`);
  if (!el) return;
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  const input = document.getElementById(`qa-${id}`);
  if (input) setTimeout(() => input.focus(), 300);
}

/* Voice answers use the browser's built-in speech recognition (Chrome, Edge and Safari) */
let recognizer = null;
function listen(id) {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return toast("This browser can't do voice input. Try Chrome, Edge or Safari, or type it.");
  if (recognizer) { recognizer.stop(); return; }
  const q = findQuestion(id);
  const input = document.getElementById(`qa-${id}`);
  if (input) q.draft = input.value;
  recognizer = new Recognition();
  recognizer.lang = navigator.language || "en-US";
  recognizer.interimResults = false;
  recognizer.maxAlternatives = 1;
  recognizer.onresult = (e) => {
    const text = e.results[0][0].transcript.trim();
    q.draft = text.charAt(0).toUpperCase() + text.slice(1);
    log("Feedback", `Voice answer for "${q.detail}": "${text}"`);
  };
  recognizer.onerror = (e) => {
    toast(e.error === "not-allowed" || e.error === "service-not-allowed"
      ? "Allow microphone access to answer by voice."
      : "Didn't catch that. Try again, or type it.");
  };
  recognizer.onend = () => { recognizer = null; state.listening = null; render(); };
  state.listening = id;
  render();
  recognizer.start();
}

/* ------------------------------ review screen ------------------------------ */

function photoWithMarkers(s) {
  const marked = s.questions.filter((q) => q.x !== null);
  const sources = s.photos.length ? s.photos.map((p) => p.dataUrl) : [s.dataUrl];
  return sources.map((url, n) => {
    const pins = marked.map((q, i) => (q.photo || 0) !== n ? "" : `
      <button class="q-marker ${q.status !== "open" ? "done" : ""}" style="left:${q.x}%;top:${q.y}%" onclick="focusQuestion('${q.id}')" aria-label="Question ${i + 1}">
        ${q.status === "answered" ? "✓" : "?"}<small>${i + 1}</small>
      </button>`).join("");
    return `<div class="photo-preview marked"><img src="${url}" alt="${sources.length > 1 ? `Photo ${n + 1}` : "Your photo"}">${pins}</div>`;
  }).join("");
}

function receiptView(r) {
  const note = (l) => ({
    perishable: `<span class="rnote ok">${escapeHtml(l.name)}</span>`,
    pantry: `<span class="rnote pantry">Pantry, saved (no expiry)</span>`,
    nonfood: `<span class="rnote pantry">Not food</span>`,
    unclear: `<span class="rnote unclear">? Asking you below</span>`,
  }[l.kind] || "");
  return `
    <div class="receipt">
      <div class="receipt-head"><b>${escapeHtml(r.store || "Receipt")}</b><span>${escapeHtml(r.date || "")}</span></div>
      ${r.lines.map((l) => `<div class="rline ${l.kind === "unclear" ? "flag" : ""}"><span>${escapeHtml(l.raw)}</span>${note(l)}</div>`).join("")}
    </div>`;
}

function emailView(emails) {
  return emails.map((e) => {
    const perishable = (e.lines || []).filter((l) => l.kind === "perishable").length;
    const unclear = (e.lines || []).filter((l) => l.kind === "unclear").length;
    const status = e.error ? `Couldn't read it: ${escapeHtml(e.error)}`
      : !(e.lines || []).length ? "No groceries in this one"
      : `${perishable} perishable${perishable === 1 ? "" : "s"}${unclear ? `, ${unclear} to check` : ""}`;
    return `<div class="email-row"><b>${escapeHtml(e.store || e.from.replace(/<.*>/, "").trim() || "Email")}</b>
      <small>${escapeHtml(e.subject)} · ${escapeHtml(e.purchaseDate || e.date.slice(0, 16))}</small><span>${status}</span></div>`;
  }).join("");
}

function receiptDateNote(s) {
  if ((s.source !== "receipt" && s.source !== "paste") || !s.receipt || !s.receipt.date) return "";
  const age = daysSince(s.receipt.date);
  if (age <= 14) return "";
  const past = s.items.filter((i) => freshnessFor({ ...i, purchaseDate: s.receipt.date }).pastLife).length;
  return `<div class="notice warn">This receipt is from ${escapeHtml(shortDate(s.receipt.date))}, and freshness is counted from that date.${past ? ` ${past} of ${s.items.length} item${s.items.length === 1 ? " is" : "s are"} past ${past === 1 ? "its" : "their"} usual fridge life. Remove ${past === 1 ? "it" : "them"} on the next screen if ${past === 1 ? "it's" : "they're"} gone.` : ""}</div>`;
}

screens.scanReview = () => {
  const s = state.scan;
  const marked = s.questions.filter((q) => q.x !== null);
  const open = s.questions.filter((q) => q.status === "open").length;
  const top = s.source === "photo" ? photoWithMarkers(s) : s.source === "receipt" || s.source === "paste" ? receiptView(s.receipt) : emailView(s.emails);
  const askLine = !s.questions.length ? ""
    : open ? ` ${open} thing${open === 1 ? "" : "s"} we couldn't identify ${open === 1 ? "is" : "are"} ${s.source === "photo" ? "marked ? on the photo" : "listed below"}. Tell us what ${open === 1 ? "it is" : "they are"}, or skip.`
    : " Thanks, that's everything we asked about.";
  return `
    ${setupProgress(4)}
    <h2>Here's what we found</h2>
    <p class="muted">${s.items.length} perishable${s.items.length === 1 ? "" : "s"} from your ${SOURCE_LABEL[s.source]}${(s.photos || []).length > 1 ? "s" : ""}${(s.pantry || []).length ? `, plus ${s.pantry.length} pantry item${s.pantry.length === 1 ? "" : "s"} saved without an expiry` : ""}.${askLine}</p>
    ${receiptDateNote(s)}
    ${s.tiles && s.tiles.read < s.tiles.total ? `<div class="notice">We ran short of time on ${s.tiles.total - s.tiles.read} of the ${s.tiles.total} close-ups, so a few things may be missing. You can add them on the next screen, or start again.</div>` : ""}
    ${top}
    ${s.items.length ? `<div class="found-list">${s.items.map((i) => `<span class="found-chip">${escapeHtml(i.name)}${i.confidence !== "high" ? ` <small>${i.confidence === "low" ? "please check" : "double-check"}</small>` : ""}</span>`).join("")}</div>` : ""}
    ${s.questions.map((q) => questionCard(q, marked.indexOf(q) + 1)).join("")}
    <button class="btn primary block" onclick="commitScan()">Continue to my perishables</button>
    <button class="link" onclick="${{ receipt: "snapReceipt()", photo: "snapFridge()", paste: "pasteReceipt()", forward: "openForward()", outlook: "openOutlook()" }[s.source] || "connectEmail()"}">Start this one again</button>`;
};

/* --------------------- freshness labels, icons, wording --------------------- */

// Whole days since a purchase date (0 if unknown or in the future)
// A purchase date as a local calendar day. "2026-11-16" means that day where the user is, not in UTC.
function parseDay(dateText) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateText || "").trim());
  const d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(Date.parse(dateText || ""));
  return isNaN(d) ? null : d;
}

// Whole calendar days since a purchase date, by the device's clock (0 if unknown or in the future)
function daysSince(dateText) {
  const d = parseDay(dateText);
  if (!d) return 0;
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const days = Math.round((today - day) / 86400000);
  return days > 0 ? days : 0;
}

function shortDate(dateText) {
  const d = parseDay(dateText);
  if (!d) return "";
  return daysSince(dateText) > 300
    ? d.toLocaleDateString("en-US", { month: "short", year: "numeric" })
    : d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

/* Days left -> the label and urgency the app shows. For receipts and emails, days left is the food's
   usual fridge life minus the days since purchase, so an old receipt shows old food as past its life. */
function freshnessFor(item) {
  let min, max, bought = "";
  if (Number.isFinite(item.daysLeftMin)) {
    min = item.daysLeftMin;
    max = item.daysLeftMax;
  } else {
    const age = daysSince(item.purchaseDate);
    min = (item.fridgeLifeMin || 0) - age;
    max = (item.fridgeLifeMax || 0) - age;
    if (item.purchaseDate && shortDate(item.purchaseDate)) bought = ` (bought ${shortDate(item.purchaseDate)})`;
  }
  max = Math.max(max, min);
  if (max <= 0) return { freshness: `Past its usual fridge life${bought}`, urgency: "urgent", pastLife: true };
  const range = min <= 0 || min === max ? `${max} day${max === 1 ? "" : "s"}` : `${min} to ${max} days`;
  const urgency = max <= 2 ? "urgent" : max <= 4 ? "soon" : max <= 10 ? "week" : "long";
  return { freshness: `Estimated: use within ${range}`, urgency, pastLife: false };
}

const FOOD_ICONS = [
  [/tomato/i, "🍅"], [/grape/i, "🍇"], [/straw/i, "🍓"], [/blueberr|berr/i, "🫐"], [/cherr/i, "🍒"],
  [/apple/i, "🍎"], [/pear/i, "🍐"], [/peach|nectarine/i, "🍑"], [/banana/i, "🍌"], [/lemon|lime/i, "🍋"], [/orange|clementine|mandarin/i, "🍊"],
  [/watermelon/i, "🍉"], [/melon|cantaloupe/i, "🍈"], [/kiwi/i, "🥝"], [/mango/i, "🥭"], [/pineapple/i, "🍍"], [/avocado/i, "🥑"],
  [/pea|peas|snow pea|snap pea|edamame|green bean/i, "🫛"], [/broccoli/i, "🥦"], [/carrot/i, "🥕"], [/corn/i, "🌽"], [/cucumber|zucchini/i, "🥒"],
  [/pepper/i, "🫑"], [/potato/i, "🥔"], [/onion|shallot|leek/i, "🧅"], [/garlic/i, "🧄"], [/mushroom/i, "🍄"], [/eggplant/i, "🍆"],
  [/spinach|lettuce|kale|greens|chard|arugula|cabbage|herb|cilantro|parsley|basil/i, "🥬"],
  [/egg/i, "🥚"], [/cheese|feta|mozzarella|cheddar|parmesan/i, "🧀"], [/yog|skyr/i, "🥣"], [/butter/i, "🧈"], [/milk|cream/i, "🥛"],
  [/chicken|turkey/i, "🍗"], [/bacon/i, "🥓"], [/beef|steak|pork|lamb|sausage|ham|meat/i, "🥩"], [/shrimp|prawn/i, "🍤"], [/fish|salmon|tuna|cod/i, "🐟"],
  [/bread|bagel|tortilla|bun|roll/i, "🍞"], [/tofu/i, "🧊"], [/leftover|takeout/i, "🥡"],
];
function foodIcon(name, category) {
  const hit = FOOD_ICONS.find(([re]) => re.test(name || ""));
  return hit ? hit[1] : { Produce: "🥬", Meat: "🍗", Dairy: "🧀", Other: "🍱" }[category] || "🍱";
}

/* Only flag items worth a second look; a confident match just says where it came from */
const SURE = { high: "", medium: "Double-check this one", low: "Please check what this is" };

/* Turn what the AI found into inventory items. Items that match a food the recipes know
   (spinach, tomatoes, chicken, feta, yogurt, eggs) get that id, so recipes can use them. */
function scanItemsToInventory(items, source) {
  const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const used = new Set();
  return items.map((it, n) => {
    const known = it.matchesKnownItem && it.matchesKnownItem !== "none" ? SIM.perishables.find((p) => p.id === it.matchesKnownItem) : null;
    let id = known ? known.id : `item-${slug(it.name) || "food"}`;
    if (used.has(id)) id = `${id}-${n}`;
    used.add(id);
    const category = ["Produce", "Meat", "Dairy"].includes(it.category) ? it.category : "Other";
    const basis = freshnessBasis(it);
    const fresh = freshnessFor({ fridgeLifeMin: basis.minDays, fridgeLifeMax: basis.maxDays, purchaseDate: basis.purchasedOn });
    return {
      id,
      name: it.name,
      ...basis,                                   // purchase date + fridge-life range: freshness is recomputed from these
      canonical: FFFood.standardName(it.name),   // what recipes match on ("Chicken thighs" → "chicken")
      emoji: foodIcon(it.name, category),
      qty: it.amount || "some",
      category,
      freshness: fresh.freshness,
      urgency: fresh.urgency,
      pastLife: fresh.pastLife,
      confidence: [`From your ${SOURCE_LABEL[source]}`, SURE[it.confidence] ?? SURE.medium].filter(Boolean).join(" · "),
      highRisk: known ? known.highRisk : category === "Meat" || category === "Dairy" || FFFood.isHighRisk(it.name),
      status: "detected",
      source,
      ...(isCloseUp(it.thumb) ? { thumb: it.thumb } : {}),
    };
  });
}

/* Shelf-stable food from a receipt (rice, canned tomatoes, minced onion...). Saved as a "Pantry" item with
   no expiry, so recipes can see the person has it. It never shows up in "use soon" or freshness checks. */
function pantryToInventory(lines, source) {
  const slug = (t) => String(t).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  const seen = new Set();
  const out = [];
  for (const l of lines || []) {
    const name = String(l.name || l.raw || "").trim();
    const id = `pantry-${slug(name)}`;
    if (!name || id === "pantry-" || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      name,
      canonical: FFFood.standardName(name),
      emoji: foodIcon(name, "Other"),
      qty: l.amount || "some",
      category: "Pantry",
      pantryItem: true,
      purchasedOn: /^\d{4}-\d{2}-\d{2}$/.test(String(l.purchaseDate || "")) ? l.purchaseDate : localDate(),
      minDays: null,
      maxDays: null,
      freshness: "Pantry item, no expiry tracked",
      urgency: "long",
      pastLife: false,
      confidence: `From your ${SOURCE_LABEL[source]}`,
      highRisk: false,
      status: "detected",
      source,
    });
  }
  return out;
}

/* ---- Frozen food and dates the person set themselves ---- */

const FROZEN_DAYS = 90;   // "about 3 months": a cautious figure for anything put in the freezer

function addDaysTo(dateText, days) {
  const d = parseDay(dateText) || new Date();
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}

// Whole days from today until a date (negative if it has passed)
function daysUntil(dateText) {
  const d = parseDay(dateText);
  if (!d) return null;
  const now = new Date();
  return Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
}

const urgencyFor = (daysLeft) => (daysLeft <= 2 ? "urgent" : daysLeft <= 4 ? "soon" : daysLeft <= 10 ? "week" : "long");

// The use-by date to show in the edit form: the one the person set, or purchase date + the estimate
function useByDate(item) {
  if (item.useBy) return item.useBy;
  return item.purchasedOn && Number.isFinite(item.maxDays) ? addDaysTo(item.purchasedOn, item.maxDays) : "";
}

function frozenFreshness(item) {
  const left = FROZEN_DAYS - daysSince(item.frozenOn);
  if (left <= 0) return { freshness: "Frozen over 3 months, quality may drop. Use it soon", urgency: "soon", pastLife: false };
  const span = left >= 45 ? `about ${Math.round(left / 30)} months` : `${left} day${left === 1 ? "" : "s"}`;
  return { freshness: `Frozen · best within ${span}`, urgency: left <= 14 ? "week" : "long", pastLife: false };
}

// Keeps the saved day range in step with a date the person picked (the server learns from these)
function applyUseBy(item, useBy) {
  const bought = item.purchasedOn || localDate();
  const days = Math.max(0, Math.round((parseDay(useBy) - parseDay(bought)) / 86400000));
  Object.assign(item, { useBy, dateEdited: true, minDays: days, maxDays: days, freshnessSource: "you" });
}

/* What freshness is computed from, saved with each item so the label is right on every visit:
   the purchase date and the food's fridge life in days from that date.
   - Receipts and emails give a purchase date and the AI's usual fridge life.
   - Photos give days left from today, so today counts as the purchase date.
   - When the USDA FoodKeeper table is loaded (window.FFShelfLife), it replaces the AI's estimate.
   High-risk foods (meat, fish, dairy, eggs) never get a longer range than the AI or the table gives. */
function freshnessBasis(it) {
  const dayOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ""));
  const photo = Number.isFinite(it.daysLeftMin);
  const purchasedOn = !photo && dayOk(it.purchaseDate) ? it.purchaseDate : localDate();
  let minDays = photo ? it.daysLeftMin : it.fridgeLifeMin;
  let maxDays = photo ? it.daysLeftMax : it.fridgeLifeMax;
  let freshnessSource = "ai";
  const usda = typeof FFShelfLife !== "undefined" && FFShelfLife.lookupShelfLife ? FFShelfLife.lookupShelfLife(it.name) : null;
  if (usda && Number.isFinite(usda.fridgeMaxDays)) {
    const high = usda.highRisk || FFFood.isHighRisk(it.name);
    const uMin = usda.fridgeMinDays ?? usda.fridgeMaxDays;
    const uMax = high ? uMin : usda.fridgeMaxDays;           // round down for high-risk food
    if (photo) { minDays = Math.min(minDays ?? uMin, uMin); maxDays = Math.min(maxDays ?? uMax, uMax); }
    else { minDays = uMin; maxDays = uMax; }
    freshnessSource = "usda";
  }
  // What this person's own food did before (went bad sooner, or always lasted longer)
  const learned = FFFood.adjustShelfLife({ minDays, maxDays, name: it.canonical || it.name, highRisk: FFFood.isHighRisk(it.name) }, (state.learned || {}).shelfLife);
  if (learned.learned) { minDays = learned.minDays; maxDays = learned.maxDays; freshnessSource += "+learned"; }
  minDays = Number.isFinite(minDays) ? Math.max(0, Math.round(minDays)) : null;
  maxDays = Number.isFinite(maxDays) ? Math.max(minDays || 0, Math.round(maxDays)) : null;
  return { purchasedOn, minDays, maxDays, freshnessSource };
}

/* Recompute an item's freshness label and urgency for today from what was saved. Items the person
   timed themselves ("In a few days") keep their own wording until a day has passed. */
function refreshFreshness(item) {
  if (!item || item.pantryItem) return item;
  if (item.frozen && item.frozenOn) return Object.assign(item, frozenFreshness(item));
  if (item.dateEdited && parseDay(item.useBy)) {
    const left = daysUntil(item.useBy);
    return Object.assign(item, left < 0
      ? { freshness: `Past your use-by date (${shortDate(item.useBy)})`, urgency: "urgent", pastLife: true }
      : { freshness: `Your date: use by ${shortDate(item.useBy)}`, urgency: urgencyFor(left), pastLife: false });
  }
  if (!item.purchasedOn || !Number.isFinite(item.maxDays)) return item;
  const fresh = freshnessFor({ fridgeLifeMin: item.minDays ?? item.maxDays, fridgeLifeMax: item.maxDays, purchaseDate: item.purchasedOn });
  if (item.source === "user" && daysSince(item.purchasedOn) === 0) return item;
  Object.assign(item, { freshness: item.source === "user" ? fresh.freshness.replace("Estimated:", "Your estimate:") : fresh.freshness, urgency: fresh.urgency, pastLife: fresh.pastLife });
  return item;
}

/* Add new items to the list. If an item is already there, keep what's there and count it. */
function mergeInventory(found) {
  let added = 0;
  let already = 0;
  for (const item of found) {
    const existing = state.inventory.find((i) => i.id === item.id || i.name.toLowerCase() === item.name.toLowerCase());
    if (existing) {
      if (existing.status === "detected" && existing.source !== item.source) existing.confidence = `Found in more than one place`;
      already++;
    } else {
      state.inventory.push(Object.assign(item, { addedOn: item.addedOn || localDate() }));
      added++;
    }
  }
  return { added, already };
}

function commitScan() {
  const s = state.scan;
  const found = scanItemsToInventory(s.items, s.source);
  const answered = s.questions.filter((q) => q.status === "answered")
    .map((q) => Object.assign(makeUserItem(q.answer, (q.guess && q.guess.amount) || "some", q.when, "You told us what this is"), isCloseUp(q.thumb) ? { thumb: q.thumb } : {}));
  const pantry = pantryToInventory(s.pantry, s.source);
  // A fridge photo marks what it saw today, so food from earlier that no photo showed can be checked
  if (s.source === "photo") markSeen([...found, ...answered]);
  const { added, already } = mergeInventory([...found, ...answered, ...pantry]);
  const unanswered = s.questions.filter((q) => q.status === "open").length;
  log("Inventory", `Saved ${SOURCE_LABEL[s.source]} scan: ${added} added, ${already} already on the list, ${answered.length} from your answers${unanswered ? `, ${unanswered} question(s) left unanswered` : ""}`);
  state.scanSummary = { source: s.source, found: s.items.length, pantry: pantry.length, added, already, answered: answered.length, unanswered };
  const prev = state.sourcesDone[s.source] || { items: 0, scans: 0 };
  const items = prev.items + added;
  const scans = prev.scans + 1;
  const what = { receipt: `receipt${scans === 1 ? "" : "s"}`, photo: `photo${scans === 1 ? "" : "s"}`, email: `Gmail scan${scans === 1 ? "" : "s"}`, paste: `pasted email${scans === 1 ? "" : "s"}`, forward: `forwarded email check${scans === 1 ? "" : "s"}`, outlook: `Outlook scan${scans === 1 ? "" : "s"}` }[s.source];
  state.sourcesDone[s.source] = { items, scans, note: `${items} item${items === 1 ? "" : "s"} from ${scans} ${what}. Tap to add more.` };
  state.scan = newScan(null);
  if (s.source === "photo") {
    state.photosToday = (state.photosToday || 0) + 1;
    return go("photoMore");
  }
  go("addGroceries");
}

/* Fridge photos: one main shot, then an optional extra for drawers or the door, as many as people want.
   "Snap to refresh" runs once they say that's everything, so a drawer photo doesn't flag what the
   main photo already showed. Food added today is never flagged (a receipt and a photo the same day). */
function markSeen(seenItems) {
  const today = localDate();
  const seen = seenItems.flatMap((i) => [i.canonical, i.name].filter(Boolean));
  for (const i of state.inventory) {
    if (seen.some((n) => FFFood.sameFood(n, i.canonical || i.name) || FFFood.sameFood(n, i.name))) i.seenOn = today;
  }
}
function notInPhotos() {
  const today = localDate();
  return state.inventory.filter((i) => inventoryItem(i.id) && !i.pantryItem && !i.frozen && i.addedOn !== today && i.seenOn !== today);
}

screens.photoMore = () => {
  const s = state.scanSummary || {};
  const n = state.photosToday || 1;
  return `
    <div class="empty-state">
      <div class="icon-hero">${icon("camera")}</div>
      <h2>Got it${s.found ? `: ${s.found} item${s.found === 1 ? "" : "s"} from that photo` : ""}</h2>
      <p class="muted">Anything in the drawers or the door? Add a photo of those too, so we don't miss them.</p>
    </div>
    <button class="btn ghost block" onclick="anotherPhoto()">${icon("camera")}${n === 1 ? "Add a drawer or door photo" : "Add another photo"}</button>
    <button class="btn primary block" onclick="donePhotos()">That's everything</button>`;
};
function anotherPhoto() {
  log("Setup", `Fridge photos: adding photo ${(state.photosToday || 1) + 1} (drawers or door)`);
  state.scan = newScan("photo");
  go("fridgePhoto");
}
function donePhotos() {
  const notSeen = notInPhotos();
  log("Setup", `Fridge photos: done after ${state.photosToday || 1} photo(s)`);
  state.photosToday = 0;
  if (notSeen.length) {
    state.refreshCheck = { ids: notSeen.map((i) => i.id), keep: {} };
    log("Inventory", `Fridge photo refresh: ${notSeen.length} item(s) from before weren't in any photo: ${notSeen.map((i) => i.name).join(", ")}`);
    return go("refreshCheck");
  }
  go("addGroceries");
}

screens.refreshCheck = () => {
  const r = state.refreshCheck;
  if (!r) return screens.addGroceries();
  const items = r.ids.map((id) => state.inventory.find((i) => i.id === id)).filter(Boolean);
  return `
    <h2>Anything gone?</h2>
    <p class="muted">These were on your list but we didn't see them in your photos. We'll remove them unless you tap <b>Still have it</b> (for example, if it's in a drawer or the door).</p>
    ${items.map((i) => `
      <div class="item-row gone-row">
        <span class="item-emoji">${i.emoji || ""}</span>
        <div class="item-main"><div class="item-name">${escapeHtml(i.name)}</div><div class="small-text muted">${escapeHtml(i.freshness || "")}</div></div>
        <div class="chips">
          ${chip("Gone", !r.keep[i.id], `state.refreshCheck.keep['${i.id}'] = false; render()`)}
          ${chip("Still have it", !!r.keep[i.id], `state.refreshCheck.keep['${i.id}'] = true; render()`)}
        </div>
      </div>`).join("")}
    <button class="btn primary block" onclick="saveRefreshCheck()">Update my kitchen</button>
    <button class="link" onclick="state.refreshCheck.ids.forEach((id) => { state.refreshCheck.keep[id] = true; }); render()">I still have all of these</button>`;
};
function saveRefreshCheck() {
  const r = state.refreshCheck;
  const gone = [], kept = [];
  for (const id of r.ids) {
    const item = state.inventory.find((i) => i.id === id);
    if (!item) continue;
    if (r.keep[id]) { Object.assign(item, { status: "confirmed", keptOn: localDate() }); kept.push(item.name); }
    else { Object.assign(item, { status: "missing", goneReason: "not in photos" }); gone.push(item.name); }
  }
  log("Inventory", `Fridge photo refresh saved: removed ${gone.length ? gone.join(", ") : "nothing"}${kept.length ? `; kept ${kept.join(", ")}` : ""}`);
  if (state.scanSummary) state.scanSummary.removed = gone.length;
  state.refreshCheck = null;
  go("addGroceries");
}

/* Shown at the top of the groceries hub after a scan */
function photoSummary() {
  const s = state.scanSummary;
  if (!s) return "";
    const parts = [`Your ${SOURCE_LABEL[s.source]} had ${s.found} perishable${s.found === 1 ? "" : "s"}`];
  if (s.pantry) parts.push(`${s.pantry} pantry item${s.pantry === 1 ? "" : "s"} (no expiry)`);
  if (s.answered) parts.push(`plus ${s.answered} you told us about`);
  const tail = [s.added && `${s.added} added to your list`, s.already && `${s.already} already on your list`, s.removed && `${s.removed} removed (not in your photos)`].filter(Boolean).join(", ");
  const left = s.unanswered ? ` ${s.unanswered} question${s.unanswered === 1 ? " was" : "s were"} skipped. You can add ${s.unanswered === 1 ? "it" : "them"} by hand when you review your list.` : "";
  return `<div class="notice">${parts.join(", ")}${tail ? `: ${tail}` : ""}.${left}</div>`;
}

/* ------------------------- Gmail beta: asking for access ------------------------- */
/* Gmail reading is limited by Google to 100 testers the app's owner adds by hand (there's no API for it).
   People who aren't approved yet can ask from here; the owner approves them on the admin page. */

function gmailRequestCard() {
  if (!GMAIL.configured) return "";
  const r = GMAIL.request;
  if (r && r.status === "declined") return "";
  const requested = r && r.status === "requested";
  return `
  <button class="option-card ${requested ? "is-done" : ""}" onclick="${requested ? "toast('Your request is in. Gmail appears here once it is approved.')" : "go('gmailRequest')"}">
    <span class="option-icon">${icon("mail")}</span>
    <span><b>${requested ? "Gmail access requested" : "Scan Gmail (beta)"}</b>
      <small>${requested ? `For ${escapeHtml(r.gmailAddress)}. Until then, forward receipts instead.` : "The goal: FridgeFit reads your grocery receipts and order emails in Gmail and updates your kitchen on its own. Google limits this to a small beta for now."}</small></span>
    <span class="badge light">${requested ? "Pending" : "Beta"}</span>
  </button>`;
}

screens.gmailRequest = () => {
  const s = state.gmailRequest || {};
  const email = BACKEND.user && /@(gmail|googlemail)\.com$/i.test(BACKEND.user.email) ? BACKEND.user.email : "";
  return `
    <h2>Join the Gmail beta</h2>
    <p class="muted">FridgeFit can read grocery receipts and orders straight from Gmail. Google limits this to a small group of testers while the app waits for Google's review, so we turn it on for people one by one.</p>
    <div class="expect-card">
      <div class="expect-row"><span class="expect-icon">${icon("lock")}</span><div><b>Read-only.</b><span>We can't send, delete or change anything. You can disconnect any time.</span></div></div>
      <div class="expect-row"><span class="expect-icon">${icon("receipt")}</span><div><b>Only grocery receipts.</b><span>We search the last 3 weeks for grocery receipts and orders, and read only those.</span></div></div>
    </div>
    <label class="field-label" for="gmailAddress">Which Gmail address should we scan?</label>
    <input id="gmailAddress" class="text-input" type="email" inputmode="email" autocomplete="email" placeholder="you@gmail.com" value="${escapeHtml(s.address || email)}">
    ${s.error ? `<p class="error-text">${escapeHtml(s.error)}</p>` : ""}
    <button class="btn primary block" onclick="sendGmailRequest()" ${s.busy ? "disabled" : ""}>${s.busy ? "Sending..." : "Request access"}</button>
    <p class="small-text muted">It usually takes a day or two. Until then, paste receipt emails or snap a receipt.</p>
    ${typeof FORWARD !== "undefined" && FORWARD.available ? `
      <div class="note-card" style="flex-direction:column"><span><b>Don't want to wait?</b> Set Gmail to forward your grocery receipts to FridgeFit automatically. It takes 2 minutes and needs no approval.</span>
        <button class="btn ghost block" onclick="openForward(true)">Forward from Gmail instead</button></div>` : ""}
    <button class="link" onclick="go('addGroceries')">Back</button>`;
};

async function sendGmailRequest() {
  const address = (document.getElementById("gmailAddress") || {}).value.trim();
  state.gmailRequest = { address, busy: true, error: "" };
  render();
  try {
    const res = await apiFetch("/api/gmail/request", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ gmailAddress: address }) });
    const data = await res.json();
    if (!res.ok) throw Object.assign(new Error(data.error || `HTTP ${res.status}`), { detail: data.detail });
    log("Setup", `Requested Gmail beta access for ${address}`);
    state.gmailRequest = null;
    await refreshGmailStatus();
    go("addGroceries");
    toast("Request sent. Gmail will appear here once it's approved.");
  } catch (error) {
    state.gmailRequest = { address, busy: false, error: error.message };
    render();
  }
}
