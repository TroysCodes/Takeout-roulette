// GET /api/signups — founder only: a founder session, or the ADMIN_PASSWORD as a Bearer token.
// Weekly email (founder only): GET ?weekly=status, POST ?weekly=preview {city}, POST ?weekly=on|off.
// GET ?weekly=cron is Vercel's Friday schedule. Troy turned weekly emails on 2026-12-06; it skips only if switched off ("0").
const { redis } = require("./_redis");
const { isAdmin, currentUser } = require("./_auth");
const W = require("./_weekly");

const origin = req => {
  const host = String(req.headers["x-forwarded-host"] || req.headers.host || "");
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http://" + host : W.SITE;
};

// Vercel cron: Fridays. Sends at most once a week, unless the founder has switched it off.
async function cron(req, res) {
  const want = process.env.CRON_SECRET;
  if (want && (req.headers.authorization || "") !== "Bearer " + want) return res.status(401).json({ error: "Not allowed" });
  if ((await redis("GET", "weekly:enabled")) === "0") return res.status(200).json({ skipped: "Weekly email is off" });
  const now = W.torontoNow();
  if (now.weekday !== "Fri" || now.hour < 15) return res.status(200).json({ skipped: "Only sends Friday afternoon" });
  const week = W.weekKey();
  if (!(await redis("SET", "weekly:sent:" + week, new Date().toISOString(), "NX", "EX", 30 * 86400))) return res.status(200).json({ skipped: "Already sent this week" });
  const out = await W.sendWeekly(origin(req));
  await redis("SET", "weekly:last", JSON.stringify({ ...out, at: new Date().toISOString() }));
  res.status(200).json(out);
}

async function weekly(req, res, action) {
  if (action === "status") {
    const [enabled, last, list] = await Promise.all([redis("GET", "weekly:enabled"), redis("GET", "weekly:last"), W.recipients()]);
    const byCity = {}; list.forEach(r => byCity[r.city] = (byCity[r.city] || 0) + 1);
    return res.status(200).json({ enabled: enabled !== "0", last: last ? JSON.parse(last) : null, recipients: list.length, byCity, keySet: !!process.env.RESEND_API_KEY, sentThisWeek: !!(await redis("GET", "weekly:sent:" + W.weekKey())) });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
  if (action === "on" || action === "off") {
    await redis("SET", "weekly:enabled", action === "on" ? "1" : "0");
    return res.status(200).json({ ok: true, enabled: action === "on" });
  }
  if (action === "preview") {
    // The preview only ever goes to the founder's own email
    const me = await currentUser(req).catch(() => null);
    const to = me && me.founder ? me.email : String(process.env.FOUNDER_EMAIL || "").trim().toLowerCase();
    if (!to) return res.status(400).json({ error: "Sign in with your founder account to get a preview" });
    const city = W.isCity((req.body || {}).city) ? req.body.city : "hamilton";
    const out = await W.sendPreview(origin(req), to, city);
    return res.status(200).json({ ok: true, to, city, id: out.id });
  }
  res.status(400).json({ error: "Unknown action" });
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const action = String((req.query || {}).weekly || "");
  if (action === "cron") { try { return await cron(req, res); } catch (e) { return res.status(500).json({ error: e.message }); } }
  if (!(await isAdmin(req))) {
    await new Promise(r => setTimeout(r, 600));
    return res.status(401).json({ error: process.env.ADMIN_PASSWORD || process.env.FOUNDER_EMAIL ? "Wrong password" : "Set FOUNDER_EMAIL in Vercel first" });
  }
  try {
    if (action) return await weekly(req, res, action);
    const flat = (await redis("HGETALL", "signups")) || [];
    const rows = [];
    for (let i = 0; i < flat.length; i += 2) rows.push({ email: flat[i], at: flat[i + 1] });
    rows.sort((a, b) => (b.at || "").localeCompare(a.at || ""));
    res.status(200).json({ rows });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
};
