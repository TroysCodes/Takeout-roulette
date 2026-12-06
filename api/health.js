// GET /api/health — setup check. Says which settings are present and whether the database answers.
// Never shows values, only names and yes/no.
const { redis, URL_KEY, TOKEN_KEY } = require("./_redis");

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  // ?where=1: rough location from Vercel's IP lookup, only to suggest the closest Picky city. Nothing is stored.
  // (Lives here because the Hobby plan allows at most 12 API routes.)
  if (req.query && req.query.where) {
    const h = k => { const v = req.headers[k]; return v ? decodeURIComponent(String(v)) : null; };
    const num = v => (v != null && isFinite(+v) ? +v : null);
    return res.status(200).json({lat: num(h("x-vercel-ip-latitude")), lng: num(h("x-vercel-ip-longitude")),
      city: h("x-vercel-ip-city"), region: h("x-vercel-ip-country-region"), country: h("x-vercel-ip-country")});
  }
  // ?resend=1: asks Resend whether pickyeats.ca is verified (domain name + status only, never the key)
  if (req.query && req.query.resend) {
    if (!process.env.RESEND_API_KEY) return res.status(200).json({ resendKeySet: false });
    try {
      const r = await fetch("https://api.resend.com/domains", { headers: { Authorization: "Bearer " + process.env.RESEND_API_KEY } });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return res.status(200).json({ resendKeySet: true, canListDomains: false, note: String(j.message || j.name || r.status).slice(0, 160) });
      return res.status(200).json({ resendKeySet: true, domains: (j.data || []).map(d => ({ name: d.name, status: d.status, region: d.region })) });
    } catch (e) { return res.status(200).json({ resendKeySet: true, error: String(e.message).slice(0, 120) }); }
  }
  let database = "not connected";
  if (URL_KEY && TOKEN_KEY) {
    try { database = (await redis("PING")) === "PONG" ? "working" : "odd reply"; }
    catch (e) { database = "connected but failing: " + String(e.message).slice(0, 120); }
  }
  // ?deep=1 runs every step an account sign-up uses, on throwaway test keys, and says which one fails
  let accountSteps;
  if (req.query && req.query.deep && database === "working") {
    const A = require("./_auth"), k = "healthcheck:" + Date.now();
    accountSteps = {};
    const step = async (name, fn) => { try { await fn(); accountSteps[name] = "ok"; } catch (e) { accountSteps[name] = "FAILED: " + String(e.message).slice(0, 120); } };
    await step("password hashing", async () => { const r = A.hashPassword("test-password"); if (!A.checkPassword("test-password", r)) throw new Error("mismatch"); });
    await step("counter", async () => { await redis("INCR", k + ":n"); await redis("EXPIRE", k + ":n", 60); });
    await step("save account", async () => { await redis("HSETNX", k + ":h", "a", "1"); await redis("HGET", k + ":h", "a"); });
    await step("session", async () => { await redis("SET", k + ":s", "x", "EX", 60); await redis("GET", k + ":s"); });
    await step("clean up", async () => { await redis("DEL", k + ":n"); await redis("DEL", k + ":h"); await redis("DEL", k + ":s"); });
  }
  const names = Object.keys(process.env).filter(k => /REDIS|KV_|UPSTASH/.test(k)).sort();
  res.status(200).json({
    database,
    databaseSettings: { url: URL_KEY || null, token: TOKEN_KEY || null },
    otherDatabaseSettingsFound: names,
    founderEmailSet: !!process.env.FOUNDER_EMAIL,
    adminPasswordSet: !!process.env.ADMIN_PASSWORD,
    resendKeySet: !!process.env.RESEND_API_KEY,
    accountSteps,
  });
};
