// POST /api/signup {email, consent, city?} — saves an email from the Spin pop-up. Anyone can add; nobody can read here.
// GET or POST /api/signup?unsub=<email>&t=<signed token> — the weekly email's one-tap unsubscribe link.
const { redis } = require("./_redis");
const { CONSENT_TEXT } = require("./_auth");
const W = require("./_weekly");
const ok = v => typeof v === "string" && v.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v);

const page = (title, msg) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><meta name="robots" content="noindex">
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;padding:24px 16px;background:#FFF8F1;color:#2A1A14;font:17px/1.5 Arial,sans-serif;text-align:center}
.c{max-width:420px;background:#fff;border-radius:24px;padding:32px 24px;box-shadow:0 20px 50px -24px rgba(70,30,12,.35)}h1{font-size:24px;margin:0 0 8px}p{color:#7A665C;margin:0 0 20px}
a{display:inline-block;background:#22D16B;color:#04331A;font-weight:800;text-decoration:none;padding:13px 24px;border-radius:999px}</style></head>
<body><div class="c"><h1>${title}</h1><p>${msg}</p><a href="${W.SITE}">Back to Picky 🎡</a></div></body></html>`;

async function unsubscribe(req, res) {
  const email = String(req.query.unsub || "").trim().toLowerCase();
  const good = ok(email) && await W.tokenOk(email, String(req.query.t || "")).catch(() => false);
  res.setHeader("Cache-Control", "no-store");
  if (!good) { res.statusCode = 400; res.setHeader("Content-Type", "text/html; charset=utf-8"); return res.end(page("That link didn't work", "This unsubscribe link looks broken. Try the link in your latest Picky email again.")); }
  await redis("HSET", "unsub", email, new Date().toISOString());
  res.statusCode = 200; res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.end(page("You're unsubscribed", "You won't get the weekly Picky email anymore. Your account and lists are untouched."));
}

module.exports = async (req, res) => {
  if (req.query && req.query.unsub) {
    try { return await unsubscribe(req, res); } catch (e) { return res.status(500).json({ error: "Could not unsubscribe, try again" }); }
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  const email = String((req.body && req.body.email) || "").trim().toLowerCase();
  if (!ok(email)) return res.status(400).json({ error: "Invalid email" });
  if (req.body.consent !== true) return res.status(400).json({ error: "Consent needed" });
  try {
    // HSETNX keeps the first sign-up date if the same email comes back
    const at = new Date().toISOString();
    await redis("HSETNX", "signups", email, at);
    // Proof of consent for the weekly email (kept apart from the sign-up list)
    await redis("HSETNX", "consent", email, JSON.stringify({ at, via: "spin pop-up", text: CONSENT_TEXT }));
    await redis("HDEL", "unsub", email); // they just agreed again, so they're back on the weekly email
    // Which city's picks to send (only set if we don't know it yet, so nobody can change someone else's)
    if (W.isCity(req.body.city)) await redis("HSETNX", "emailcity", email, req.body.city);
    res.status(200).json({ ok: true });
  } catch (e) {
    res.status(500).json({ error: "Could not save" });
  }
};
