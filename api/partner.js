// Picky Rewards: restaurant partners scan a diner's one-time Picky code; after N visits the diner gets a reward code.
//
// Public:   GET  /api/partner?list=1                          -> {partners: {placeId: {visits, reward}}}
// Diner:    GET  /api/partner?mine=1                          -> progress + reward codes (signed in)
//           POST {action:"landed", placeId}                   -> the wheel just landed here (only then can a code be made)
//           POST {action:"code", placeId}                     -> a fresh one-time code (or their reward code)
// Partner:  POST {action:"login", key} / {action:"logout"}    -> restaurant staff sign in with their access key
//           GET  /api/partner?portal=1                        -> restaurant name, settings, stats, recent scans
//           POST {action:"scan", code}                        -> counts a visit or redeems a reward
//           POST {action:"settings", visits, reward}          -> how many visits earn what
// Founder:  GET  /api/partner?all=1, POST {action:"add"|"newkey"|"pause", ...}
//
// Restaurants never see who a diner is: only "Picky diner", the visit count and the code.
const crypto = require("crypto");
const { redis } = require("./_redis");
const A = require("./_auth");

const ALPHA = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O or 1/I/L mix-ups
const rand = n => Array.from({ length: n }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join("");
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const cleanCode = s => String(s || "").toUpperCase().replace(/^PICKY:/, "").replace(/[^A-Z0-9]/g, "").replace(/^PK/, "");
const COOKIE = "tr_partner", PDAYS = 30, CODE_DAYS = 3, REWARD_DAYS = 90;
const month = () => A.today().slice(0, 7);
const ip = req => String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "?";
const str = (v, max) => String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, max);
const hashObj = flat => { const o = {}; for (let i = 0; i < (flat || []).length; i += 2) o[flat[i]] = flat[i + 1]; return o; };

async function getPartner(pid) { const raw = await redis("HGET", "partners", pid); return raw ? JSON.parse(raw) : null; }
async function savePartner(p) { await redis("HSET", "partners", p.id, JSON.stringify(p)); }
async function partnerFor(placeId) { const pid = await redis("HGET", "partnerplace", placeId); const p = pid && await getPartner(pid); return p && p.active ? p : null; }

// Staff session (separate from diner accounts)
function readCookie(req) { const m = (req.headers.cookie || "").split(/;\s*/).find(c => c.startsWith(COOKIE + "=")); return m ? decodeURIComponent(m.slice(COOKIE.length + 1)) : ""; }
async function currentPartner(req) {
  const t = readCookie(req); if (!/^[a-f0-9]{64}$/.test(t)) return null;
  const pid = await redis("GET", "psession:" + t); const p = pid && await getPartner(pid);
  return p && p.active ? p : null;
}
const setCookie = (res, v, age) => res.setHeader("Set-Cookie", `${COOKIE}=${v}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${age}`);

// A brand-new access key for a restaurant; only its hash is stored
async function newKey(p) {
  if (p.keyHash) await redis("DEL", "partnerkey:" + p.keyHash);
  const key = `${rand(4)}-${rand(4)}-${rand(4)}`;
  p.keyHash = sha("pk:" + key.replace(/-/g, "")); await redis("SET", "partnerkey:" + p.keyHash, p.id);
  return key;
}

// A one-time code nobody else has (retries on the tiny chance of a clash)
async function issue(kind, uid, placeId, days) {
  for (let i = 0; i < 6; i++) {
    const code = rand(8);
    if (await redis("SET", "pcode:" + code, JSON.stringify({ kind, uid, placeId, at: new Date().toISOString() }), "NX", "EX", days * 86400)) return code;
  }
  throw new Error("Couldn't make a code, try again");
}

async function progress(uid, placeId, p) {
  const n = +(await redis("HGET", "visits:" + placeId, uid)) || 0;
  return { visits: n, need: p.visits, reward: p.reward };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {}, b = req.body || {};
  try {
    // ---------- public list of partner restaurants ----------
    if (q.list) {
      const all = hashObj(await redis("HGETALL", "partners")), out = {};
      Object.values(all).map(v => JSON.parse(v)).filter(p => p.active).forEach(p => out[p.placeId] = { visits: p.visits, reward: p.reward });
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return res.status(200).json({ partners: out });
    }

    // ---------- restaurant staff ----------
    if (b.action === "login") {
      const rk = "prl:" + sha(ip(req)).slice(0, 16), tries = await redis("INCR", rk);
      if (tries === 1) await redis("EXPIRE", rk, 3600);
      if (tries > 20) return res.status(429).json({ error: "Too many tries. Wait an hour and try again." });
      const key = cleanCode(b.key);
      const pid = key.length === 12 && await redis("GET", "partnerkey:" + sha("pk:" + key));
      const p = pid && await getPartner(pid);
      if (!p || !p.active) { await new Promise(r => setTimeout(r, 500)); return res.status(401).json({ error: "That access key didn't work. Check it with Picky." }); }
      const t = crypto.randomBytes(32).toString("hex");
      await redis("SET", "psession:" + t, p.id, "EX", PDAYS * 86400); setCookie(res, t, PDAYS * 86400);
      return res.status(200).json({ ok: true, name: p.name });
    }
    if (b.action === "logout") {
      const t = readCookie(req); if (/^[a-f0-9]{64}$/.test(t)) await redis("DEL", "psession:" + t);
      setCookie(res, "", 0); return res.status(200).json({ ok: true });
    }
    if (q.portal || b.action === "scan" || b.action === "settings") {
      const p = await currentPartner(req);
      if (!p) return res.status(401).json({ error: "Please sign in" });
      if (q.portal) {
        const [st, log] = await Promise.all([redis("HGETALL", `pstats:${p.id}:${month()}`), redis("LRANGE", "plog:" + p.id, 0, 19)]);
        return res.status(200).json({ name: p.name, address: p.address, visits: p.visits, reward: p.reward, month: hashObj(st), recent: (log || []).map(x => JSON.parse(x)) });
      }
      if (b.action === "settings") {
        const v = Math.round(+b.visits), r = str(b.reward, 60);
        if (!(v >= 2 && v <= 20)) return res.status(400).json({ error: "Pick between 2 and 20 visits." });
        if (r.length < 3) return res.status(400).json({ error: "Say what the reward is, like 15% off or a free drink." });
        p.visits = v; p.reward = r; await savePartner(p);
        return res.status(200).json({ ok: true, visits: v, reward: r });
      }
      // scan
      const fk = `pfail:${p.id}:${new Date().toISOString().slice(0, 13)}`;
      if ((+(await redis("GET", fk)) || 0) > 40) return res.status(429).json({ error: "Too many wrong codes this hour. Try again later." });
      const code = cleanCode(b.code), raw = code.length === 8 && await redis("GET", "pcode:" + code);
      const fail = async msg => { const n = await redis("INCR", fk); if (n === 1) await redis("EXPIRE", fk, 3600); return res.status(200).json({ ok: false, message: msg }); };
      if (!raw) return fail("That code isn't valid. It may be used already or expired. Ask them to tap \"Get my Picky code\" again after their spin.");
      const c = JSON.parse(raw);
      if (c.placeId !== p.placeId) return fail("This code is for a different restaurant.");
      // A visit counts once a day per diner (checked before the code is used up, so they can come back tomorrow)
      const day = A.today(), dk = `pday:${c.uid}:${c.placeId}`;
      if (c.kind !== "reward" && (await redis("GET", dk)) === day) return res.status(200).json({ ok: false, message: "This diner's visit was already counted today. Visits count once a day." });
      if (!(await redis("DEL", "pcode:" + code))) return fail("That code was just used.");
      const log = async (kind, text) => {
        await redis("LPUSH", "plog:" + p.id, JSON.stringify({ at: new Date().toISOString(), kind, text })); await redis("LTRIM", "plog:" + p.id, 0, 49);
        await redis("HINCRBY", `pstats:${p.id}:${month()}`, kind, 1); await redis("HINCRBY", "pstats:" + p.id, kind, 1);
      };
      if (c.kind === "reward") {
        await redis("DEL", `preward:${c.uid}:${c.placeId}`);
        await log("rewards", `Reward given: ${p.reward}`);
        return res.status(200).json({ ok: true, kind: "reward", message: `🎉 Reward code! Give them: ${p.reward}` });
      }
      await redis("SET", dk, day, "EX", 2 * 86400);
      let n = await redis("HINCRBY", "visits:" + c.placeId, c.uid, 1);
      if (n >= p.visits) {
        // Earned it: their next code for this restaurant is the reward
        await redis("HSET", "visits:" + c.placeId, c.uid, 0);
        const rc = await issue("reward", c.uid, c.placeId, REWARD_DAYS);
        await redis("SET", `preward:${c.uid}:${c.placeId}`, rc, "EX", REWARD_DAYS * 86400);
        await log("visits", `Visit ${p.visits} of ${p.visits}, reward unlocked`);
        return res.status(200).json({ ok: true, kind: "visit", visits: p.visits, need: p.visits, unlocked: true,
          message: `✅ Visit ${p.visits} of ${p.visits}. They just earned ${p.reward}! It shows on their phone for their next visit.` });
      }
      await log("visits", `Visit ${n} of ${p.visits}`);
      return res.status(200).json({ ok: true, kind: "visit", visits: n, need: p.visits, message: `✅ Visit ${n} of ${p.visits} counted.` });
    }

    // ---------- founder ----------
    if (q.all || ["add", "newkey", "pause"].includes(b.action)) {
      if (!(await A.isAdmin(req))) return res.status(401).json({ error: "Founder only" });
      if (q.all) {
        const all = Object.values(hashObj(await redis("HGETALL", "partners"))).map(v => JSON.parse(v));
        const rows = await Promise.all(all.map(async p => ({ id: p.id, name: p.name, city: p.city, address: p.address, placeId: p.placeId, visits: p.visits, reward: p.reward, active: p.active, at: p.at,
          month: hashObj(await redis("HGETALL", `pstats:${p.id}:${month()}`)), total: hashObj(await redis("HGETALL", "pstats:" + p.id)) })));
        return res.status(200).json({ rows: rows.sort((a, b) => (b.at || "").localeCompare(a.at || "")) });
      }
      if (b.action === "add") {
        const placeId = str(b.placeId, 80);
        if (!/^[a-z0-9-]{1,80}$/.test(placeId)) return res.status(400).json({ error: "Pick a restaurant from the list." });
        if (await redis("HGET", "partnerplace", placeId)) return res.status(409).json({ error: "That restaurant is already a partner." });
        const v = Math.round(+b.visits) || 7;
        const p = { id: "p" + rand(10).toLowerCase(), placeId, name: str(b.name, 100), address: str(b.address, 160), city: str(b.city, 40),
          visits: Math.min(20, Math.max(2, v)), reward: str(b.reward, 60) || "A free meal", active: true, at: new Date().toISOString() };
        const key = await newKey(p); await savePartner(p); await redis("HSET", "partnerplace", placeId, p.id);
        return res.status(200).json({ ok: true, id: p.id, key });
      }
      const p = await getPartner(str(b.id, 40)); if (!p) return res.status(404).json({ error: "No such partner" });
      if (b.action === "newkey") { const key = await newKey(p); await savePartner(p); return res.status(200).json({ ok: true, key }); }
      p.active = !!b.active; await savePartner(p);  // pausing never deletes anything
      return res.status(200).json({ ok: true, active: p.active });
    }

    // ---------- diners (Picky account needed) ----------
    const me = await A.currentUser(req);
    if (!me) return res.status(401).json({ error: "Sign in to use Picky Rewards" });
    if (q.mine) {
      const all = Object.values(hashObj(await redis("HGETALL", "partners"))).map(v => JSON.parse(v)).filter(p => p.active);
      const rows = (await Promise.all(all.map(async p => ({ placeId: p.placeId, name: p.name, address: p.address, city: p.city,
        ...(await progress(me.uid, p.placeId, p)), rewardCode: await redis("GET", `preward:${me.uid}:${p.placeId}`) || null }))))
        .filter(r => r.visits || r.rewardCode);
      return res.status(200).json({ rows });
    }
    const placeId = str(b.placeId, 80);
    if (b.action === "landed") {
      if (!/^[a-z0-9-]{1,80}$/.test(placeId)) return res.status(400).json({ error: "Bad place" });
      await redis("SET", "plast:" + me.uid, placeId, "EX", CODE_DAYS * 86400);
      // Landing here again means a brand-new code: the old unused one stops working
      const old = await redis("GET", `pcur:${me.uid}:${placeId}`);
      if (old) { await redis("DEL", "pcode:" + old); await redis("DEL", `pcur:${me.uid}:${placeId}`); }
      return res.status(200).json({ ok: true });
    }
    if (b.action === "code") {
      const p = await partnerFor(placeId);
      if (!p) return res.status(404).json({ error: "This restaurant isn't a Picky Rewards partner yet." });
      const reward = await redis("GET", `preward:${me.uid}:${placeId}`);
      if (reward && await redis("GET", "pcode:" + reward)) return res.status(200).json({ kind: "reward", code: reward, name: p.name, reward: p.reward, ...(await progress(me.uid, placeId, p)) });
      // Visit codes only for the place the wheel last landed on: spin again to get a new one
      if ((await redis("GET", "plast:" + me.uid)) !== placeId) return res.status(403).json({ error: "Spin the wheel and land on this restaurant to get a code." });
      const old = await redis("GET", `pcur:${me.uid}:${placeId}`);
      if (old && await redis("GET", "pcode:" + old)) return res.status(200).json({ kind: "visit", code: old, name: p.name, days: CODE_DAYS, ...(await progress(me.uid, placeId, p)) });
      const code = await issue("visit", me.uid, placeId, CODE_DAYS);
      await redis("SET", `pcur:${me.uid}:${placeId}`, code, "EX", CODE_DAYS * 86400);
      return res.status(200).json({ kind: "visit", code, name: p.name, days: CODE_DAYS, ...(await progress(me.uid, placeId, p)) });
    }
    res.status(400).json({ error: "Unknown request" });
  } catch (e) {
    res.status(500).json({ error: "Something went wrong" });
  }
};
