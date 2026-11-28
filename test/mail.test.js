import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { addressesIn, fromIsAuthentic, forwarderCandidates, ownerOf, senderCodeIn, gmailForwardingConfirmation, pickOutlookReceipts, outlookMessageText, htmlToText } from "../lib/mail.js";
import { createStore } from "../lib/store.js";
import { listSenders, addSender, senderMap, verifySender, markSeen, seenMessageIds } from "../lib/user-data.js";

const msg = (headers, extra = {}) => ({ id: extra.id || "m1", payload: { headers: Object.entries(headers).map(([name, value]) => ({ name, value })) }, ...extra });
const INBOX = "fridgefit.receipts@gmail.com";

test("addresses are pulled out of headers, lowercased", () => {
  assert.deepEqual(addressesIn('"Ana P" <Ana.P@Gmail.com>, bob@x.org'), ["ana.p@gmail.com", "bob@x.org"]);
});

test("a From address is trusted only when Gmail's DMARC check passed for that domain", () => {
  const good = msg({ From: "Ana <ana@gmail.com>", "Authentication-Results": "mx.google.com; dkim=pass header.i=@gmail.com; spf=pass; dmarc=pass (p=NONE) header.from=gmail.com" });
  const forged = msg({ From: "Ana <ana@gmail.com>", "Authentication-Results": "mx.google.com; spf=fail; dmarc=fail (p=NONE) header.from=gmail.com" });
  const otherDomain = msg({ From: "Ana <ana@gmail.com>", "Authentication-Results": "mx.google.com; dmarc=pass header.from=evil.com" });
  assert.equal(fromIsAuthentic(good), true);
  assert.equal(fromIsAuthentic(forged), false);
  assert.equal(fromIsAuthentic(otherDomain), false);
});

test("forwarders are found whether the email was forwarded by hand or automatically", () => {
  const manual = msg({ From: "ana@gmail.com", To: INBOX });
  const gmailAuto = msg({ From: "Instacart <orders@instacart.com>", "X-Forwarded-For": `ana@gmail.com ${INBOX}` });
  const outlookRedirect = msg({ From: "Walmart <help@walmart.com>", "Resent-From": "ana@outlook.com" });
  assert.ok(forwarderCandidates(manual).includes("ana@gmail.com"));
  assert.ok(forwarderCandidates(gmailAuto).includes("ana@gmail.com"));
  assert.ok(forwarderCandidates(outlookRedirect).includes("ana@outlook.com"));
});

test("an email belongs to the person whose verified address forwarded it, never to an unverified claim", () => {
  const senders = new Map([["ana@gmail.com", { userId: "ana", verified: true }], ["sneaky@gmail.com", { userId: "eve", verified: false }]]);
  assert.equal(ownerOf(msg({ From: "Instacart <orders@instacart.com>", "X-Forwarded-For": `ana@gmail.com ${INBOX}` }), senders, INBOX), "ana");
  assert.equal(ownerOf(msg({ From: "sneaky@gmail.com" }), senders, INBOX), null);
  assert.equal(ownerOf(msg({ From: "stranger@x.com" }), senders, INBOX), null);
  assert.equal(ownerOf(msg({ From: INBOX }), new Map([[INBOX, { userId: "x", verified: true }]]), INBOX), null);
});

test("sender codes and Gmail's forwarding confirmation are read from subjects", () => {
  assert.equal(senderCodeIn(msg({ Subject: "Re: my code is ff-123456 thanks" })), "FF-123456");
  assert.equal(senderCodeIn(msg({ Subject: "Order 1234567" })), null);
  assert.deepEqual(gmailForwardingConfirmation(msg({ From: "Gmail Team <forwarding-noreply@google.com>", Subject: "(#987654321) Gmail Forwarding Confirmation - Receive Mail from ana@gmail.com" })),
    { code: "987654321", forAddress: "ana@gmail.com" });
  assert.equal(gmailForwardingConfirmation(msg({ From: "fake@evil.com", Subject: "(#987654321) Gmail Forwarding Confirmation - Receive Mail from ana@gmail.com" })), null);
});

test("Outlook: only recent grocery receipts are kept, newest first", () => {
  const now = Date.parse("2026-11-28T12:00:00Z");
  const m = (id, days, subject, from) => ({ id, subject, receivedDateTime: new Date(now - days * 864e5).toISOString(), from: { emailAddress: { name: from, address: "x@y.com" } }, bodyPreview: "" });
  const picked = pickOutlookReceipts([
    m("old", 40, "Your Instacart order receipt", "Instacart"),
    m("news", 1, "Your weekly newsletter", "Instacart"),
    m("shoes", 2, "Your order has shipped", "Nike"),
    m("a", 3, "Your Walmart order receipt", "Walmart"),
    m("b", 1, "Whole Foods Market: your order was delivered", "Amazon"),
  ], { now });
  assert.deepEqual(picked.map((x) => x.id), ["b", "a"]);
});

test("Outlook bodies become plain text either way", () => {
  assert.equal(outlookMessageText({ body: { contentType: "text", content: "Milk 1 gal" } }), "Milk 1 gal");
  assert.equal(outlookMessageText({ body: { contentType: "html", content: "<p>Milk</p><p>Eggs&nbsp;12</p>" } }), "Milk\nEggs 12");
  assert.equal(htmlToText("<style>x{}</style><td>A</td><td>B</td>"), "A B");
});

const tmpStore = () => createStore({ env: {}, file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "ff-")), "db.json") });
const ana = { id: "ana-id", email: "Ana@Gmail.com" };
const eve = { id: "eve-id", email: "eve@gmail.com" };

test("the sign-in email is a verified forwarding address automatically; others need a code", async () => {
  const store = tmpStore();
  assert.deepEqual(await listSenders(store, ana), [{ email: "ana@gmail.com", verified: true, code: null }]);
  const added = await addSender(store, ana, { email: "ana.work@outlook.com" }, () => "FF-111111");
  assert.deepEqual(added, { email: "ana.work@outlook.com", verified: false, code: "FF-111111" });
  await verifySender(store, "ana.work@outlook.com");
  assert.equal((await listSenders(store, ana)).find((s) => s.email === "ana.work@outlook.com").verified, true);
});

test("nobody can claim an address that belongs to someone else", async () => {
  const store = tmpStore();
  await listSenders(store, ana);                                      // ana@gmail.com is Ana's
  await assert.rejects(addSender(store, eve, { email: "ana@gmail.com" }, () => "FF-222222"), /another FridgeFit account/);
  const map = await senderMap(store);
  assert.equal(map.get("ana@gmail.com").userId, "ana-id");
});

test("a read message is remembered so it's never added twice", async () => {
  const store = tmpStore();
  await markSeen(store, "ana-id", ["m1", "m2"]);
  await markSeen(store, "ana-id", ["m2"]);
  assert.deepEqual([...(await seenMessageIds(store))].sort(), ["m1", "m2"]);
});
