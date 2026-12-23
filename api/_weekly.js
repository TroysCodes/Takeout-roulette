// The weekly Picky email: who gets it, what it says, and sending it through Resend.
// Not a route (starts with _), so it doesn't count toward Vercel's 12-route limit.
const crypto = require("crypto");
const { redis } = require("./_redis");

const SITE = "https://www.pickyeats.ca";
const FROM = "Picky <hello@pickyeats.ca>";
const { NAMES: CITIES, isCity } = require("./_cities");
const RESEND = () => process.env.RESEND_API_BASE || "https://api.resend.com";

// Toronto-time pieces of a date (the email goes out Friday afternoon Toronto time)
function torontoNow(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hour12: false, weekday: "short" })
    .formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: +p.hour % 24, weekday: p.weekday };
}
// Week label like 2026-W49, used so each week's email only goes out once
function weekKey(d = new Date()) {
  const t = new Date(torontoNow(d).date + "T12:00:00Z");
  const day = (t.getUTCDay() + 6) % 7; t.setUTCDate(t.getUTCDate() - day + 3);
  const y = t.getUTCFullYear(), first = new Date(Date.UTC(y, 0, 4));
  const w = 1 + Math.round(((t - first) / 86400000 - 3 + ((first.getUTCDay() + 6) % 7)) / 7);
  return `${y}-W${String(w).padStart(2, "0")}`;
}

// Unsubscribe links are signed so nobody can unsubscribe someone else.
// The secret lives in Redis (made once), so no extra Vercel setting is needed.
async function secret() {
  let s = await redis("GET", "weekly:secret");
  if (!s) { await redis("SET", "weekly:secret", crypto.randomBytes(32).toString("hex"), "NX"); s = await redis("GET", "weekly:secret"); }
  return s;
}
const sign = (s, email) => crypto.createHmac("sha256", s).update("unsub:" + email).digest("hex").slice(0, 32);
async function tokenOk(email, t) {
  const want = sign(await secret(), email);
  return typeof t === "string" && t.length === want.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(want));
}
const unsubUrl = (s, email) => `${SITE}/api/signup?unsub=${encodeURIComponent(email)}&t=${sign(s, email)}`;

const hashObj = flat => { const o = {}; for (let i = 0; i < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };

// Everyone who agreed to the weekly email, minus anyone who unsubscribed
async function recipients() {
  const [consent, unsub, cities] = await Promise.all(["consent", "unsub", "emailcity"].map(k => redis("HGETALL", k)));
  const out = hashObj(unsub), city = hashObj(cities);
  return Object.keys(hashObj(consent)).filter(e => !out[e]).map(email => ({ email, city: isCity(city[email]) ? city[email] : "hamilton" }));
}

// Small seeded shuffle so each city gets a different set of picks every week
function shuffle(arr, seed) {
  let h = 2166136261; for (const c of seed) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  const rand = () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296;
  const a = arr.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a;
}

// Content for one city: 3 local picks plus the most loved spot this week (or a hidden gem)
function cityContent(city, places, reviews, week) {
  const here = places.filter(p => (p.city || "hamilton") === city && (p.rating || 0) >= 4.0);
  const byId = Object.fromEntries(here.map(p => [p.id, p]));
  const since = Date.now() - 7 * 86400000, loves = {};
  reviews.forEach(r => { if (r.verdict === "loved" && byId[r.placeId] && Date.parse(r.at) >= since) loves[r.placeId] = (loves[r.placeId] || 0) + 1; });
  const top = Object.entries(loves).sort((a, b) => b[1] - a[1])[0];
  let star = top ? { place: byId[top[0]], label: "😍 Most loved this week", note: `${top[1]} Picky diner${top[1] === 1 ? "" : "s"} loved it this week.` } : null;
  if (!star) {
    let pool = here.filter(p => p.rating >= 4.6 && p.reviews >= 40 && p.reviews <= 800);
    if (!pool.length) pool = here.filter(p => p.rating >= 4.5 && p.reviews >= 40);
    const gems = shuffle(pool, week + city + "gem");
    if (gems[0]) star = { place: gems[0], label: "💎 Hidden gem of the week", note: `Rated ${gems[0].rating} on Google by locals.` };
  }
  const seen = new Set(star ? [star.place.id] : []), cuisines = new Set(), picks = []; let fancy = false;
  for (const p of shuffle(here.filter(p => p.rating >= 4.4 && (p.reviews || 0) >= 80), week + city)) {
    const c = String(p.cuisine || "").split(",")[0].trim();
    if (seen.has(p.id) || cuisines.has(c) || (p.price >= 3 && fancy)) continue; // at most one pricey spot
    picks.push(p); seen.add(p.id); cuisines.add(c); if (p.price >= 3) fancy = true;
    if (picks.length === 3) break;
  }
  return { picks, star };
}

const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const mapUrl = p => "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(`${p.name} ${p.address || ""}`);
const price = p => p.price ? "$".repeat(p.price) : "";
const street = p => String(p.address || "").split(",")[0];

function card(p, label, note) {
  const meta = [p.cuisine, price(p), p.rating ? `⭐ ${p.rating}` : ""].filter(Boolean).join(" · ");
  return `<tr><td style="padding:0 0 12px">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFFFFF;border-radius:18px;border:1px solid #F1E4D8"><tr><td style="padding:16px 18px">
    ${label ? `<div style="font:700 12px/1.4 Arial,sans-serif;color:#F4643F;text-transform:uppercase;letter-spacing:.04em;margin:0 0 4px">${esc(label)}</div>` : ""}
    <div style="font:800 19px/1.25 Arial,sans-serif;color:#2A1A14">${esc(p.name)}</div>
    <div style="font:14px/1.5 Arial,sans-serif;color:#7A665C;margin-top:2px">${esc(meta)}</div>
    <div style="font:14px/1.5 Arial,sans-serif;color:#7A665C">${esc(street(p))}</div>
    ${note ? `<div style="font:14px/1.5 Arial,sans-serif;color:#2A1A14;margin-top:6px">${esc(note)}</div>` : ""}
    <div style="margin-top:10px"><a href="${esc(mapUrl(p))}" style="font:700 14px Arial,sans-serif;color:#1C7FC0;text-decoration:none">Open in Maps →</a></div>
  </td></tr></table></td></tr>`;
}

// -> {subject, html, text} for one person
function buildEmail({ city, content, unsub, preview }) {
  const name = CITIES[city] || "Hamilton", { picks, star } = content;
  const subject = `${preview ? "[Preview] " : ""}🎡 This week's Picky picks in ${name}`;
  const spin = `${SITE}/?utm_source=weekly&utm_medium=email`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(subject)}</title></head>
<body style="margin:0;padding:0;background:#FFF8F1">
<div style="display:none;max-height:0;overflow:hidden">3 local spots worth a try this weekend, picked for ${esc(name)}.</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FFF8F1"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px">
  <tr><td align="center" style="padding:4px 0 14px"><a href="${spin}"><img src="${SITE}/icons/picky-wordmark.png" width="150" alt="Picky" style="display:block;border:0;width:150px;height:auto"></a></td></tr>
  <tr><td style="padding:0 4px 16px;font:16px/1.55 Arial,sans-serif;color:#2A1A14">
    <div style="font:800 24px/1.2 Arial,sans-serif;margin:0 0 6px">Can't decide what to eat this weekend?</div>
    Here are this week's local picks in <b>${esc(name)}</b>. All independent spots rated 4.0 or higher, no chains.
  </td></tr>
  ${star ? card(star.place, star.label, star.note) : ""}
  <tr><td style="padding:6px 4px 10px;font:800 18px/1.3 Arial,sans-serif;color:#2A1A14">🍽️ 3 picks for this week</td></tr>
  ${picks.map(p => card(p)).join("")}
  <tr><td align="center" style="padding:14px 0 8px">
    <a href="${spin}" style="display:inline-block;background:#22D16B;color:#04331A;font:800 18px Arial,sans-serif;text-decoration:none;padding:15px 30px;border-radius:999px">Still stuck? Spin the wheel 🎡</a>
  </td></tr>
  <tr><td align="center" style="padding:22px 8px 0;font:12px/1.6 Arial,sans-serif;color:#7A665C">
    You're getting this because you signed up on pickyeats.ca and agreed to one email a week.<br>
    <a href="${esc(unsub)}" style="color:#7A665C">Unsubscribe</a> · <a href="${SITE}/privacy" style="color:#7A665C">Privacy</a>
  </td></tr>
</table></td></tr></table></body></html>`;
  const line = p => `- ${p.name} (${[p.cuisine, price(p), p.rating ? p.rating + " stars" : ""].filter(Boolean).join(", ")}), ${street(p)}\n  ${mapUrl(p)}`;
  const text = `Can't decide what to eat this weekend?\nHere are this week's local picks in ${name}.\n\n`
    + (star ? `${star.label.replace(/^\S+\s/, "")}:\n${line(star.place)}\n${star.note}\n\n` : "")
    + `3 picks for this week:\n${picks.map(line).join("\n")}\n\nStill stuck? Spin the wheel: ${spin}\n\nUnsubscribe: ${unsub}\n`;
  return { subject, html, text };
}

// Places for just the cities we need (one small file per city) plus every diner rating
async function loadData(origin, cities) {
  const [lists, flat, hid] = await Promise.all([
    Promise.all(cities.map(c => fetch(`${origin}/places/${c}.json`).then(r => r.ok ? r.json() : []).catch(() => []))),
    redis("HGETALL", "reviews"),
    redis("HGETALL", "hiddenplaces"),  // restaurants the founder removed from the app
  ]);
  const hidden = new Set((hid || []).filter((_, i) => i % 2 === 0));
  const reviews = [];
  for (let i = 1; i < (flat || []).length; i += 2) { try { reviews.push(JSON.parse(flat[i])); } catch {} }
  return { places: lists.flatMap((l, i) => l.filter(p => !hidden.has(p.id)).map(p => ({ ...p, city: p.city || cities[i] }))), reviews };
}

function mailFor(email, city, contents, s, preview) {
  const unsub = unsubUrl(s, email), m = buildEmail({ city, content: contents[city], unsub, preview });
  return { from: FROM, to: [email], subject: m.subject, html: m.html, text: m.text,
    headers: { "List-Unsubscribe": `<${unsub}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } };
}

async function resend(path, body) {
  if (!process.env.RESEND_API_KEY) throw new Error("RESEND_API_KEY is not set in Vercel");
  const r = await fetch(RESEND() + path, { method: "POST", headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY, "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const out = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(out.message || out.error || `Resend ${r.status}`);
  return out;
}

// One preview, to the founder only
async function sendPreview(origin, to, city) {
  const { places, reviews } = await loadData(origin, [city]), week = weekKey(), s = await secret();
  const contents = { [city]: cityContent(city, places, reviews, week) };
  return resend("/emails", mailFor(to, city, contents, s, true));
}

// The real weekly send, 100 emails per Resend batch call
async function sendWeekly(origin) {
  const list = await recipients(), week = weekKey(), s = await secret();
  const need = [...new Set(list.map(r => r.city))];
  const { places, reviews } = await loadData(origin, need);
  const contents = Object.fromEntries(need.map(c => [c, cityContent(c, places, reviews, week)]));
  let sent = 0; const errors = [];
  for (let i = 0; i < list.length; i += 100) {
    const batch = list.slice(i, i + 100).map(r => mailFor(r.email, r.city, contents, s, false));
    try { await resend("/emails/batch", batch); sent += batch.length; } catch (e) { errors.push(e.message); }
  }
  return { week, sent, total: list.length, errors };
}

module.exports = { CITIES, isCity, SITE, torontoNow, weekKey, recipients, tokenOk, sendPreview, sendWeekly, cityContent, buildEmail };
