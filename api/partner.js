// Picky Rewards: restaurant partners scan a diner's one-time Picky code. Each counted visit = 1 point.
// Points tiers (Troy 2026-12-23): 3 points = 10% off, 5 = 15% off, 8 = 20% off. Diners can cash in at any
// tier they've reached or keep saving for a bigger one; cashing in spends that tier's points.
//
// Public:   GET  /api/partner?list=1                          -> {partners: {placeId: 1}, hidden: [placeId], tiers}
// Diner:    GET  /api/partner?mine=1                          -> points + any reward code (signed in)
//           POST {action:"landed", placeId}                   -> the wheel just landed here (only then can a visit code be made)
//           POST {action:"code", placeId}                     -> a fresh one-time visit code + points
//           POST {action:"redeem", placeId, off}              -> a one-time reward code for 10, 15 or 20% off
// Partner:  POST {action:"login", key} / {action:"logout"}    -> restaurant staff sign in with their access key
//           GET  /api/partner?portal=1                        -> restaurant name, tiers, stats, recent scans
//           POST {action:"scan", code}                        -> counts a visit or redeems a reward
// Founder:  GET  /api/partner?all=1 (partners + removed restaurants),
//           POST {action:"add"|"newkey"|"pause"|"hide"|"unhide", ...}
//
// Restaurants never see who a diner is: only "Picky diner", the visit count and the code.
const crypto = require("crypto");
const { redis } = require("./_redis");
const A = require("./_auth");

const ALPHA = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // no 0/O or 1/I/L mix-ups
const rand = n => Array.from({ length: n }, () => ALPHA[crypto.randomInt(ALPHA.length)]).join("");
const sha = s => crypto.createHash("sha256").update(s).digest("hex");
const cleanCode = s => String(s || "").toUpperCase().replace(/^PICKY:/, "").replace(/[^A-Z0-9]/g, "").replace(/^PK/, "");
const COOKIE = "tr_partner", PDAYS = 30, CODE_DAYS = 3;
const TIERS = [{ pts: 3, off: 10 }, { pts: 5, off: 15 }, { pts: 8, off: 20 }];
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
async function issue(kind, uid, placeId, days, extra) {
  for (let i = 0; i < 6; i++) {
    const code = rand(8);
    if (await redis("SET", "pcode:" + code, JSON.stringify({ kind, uid, placeId, ...(extra || {}), at: new Date().toISOString() }), "NX", "EX", days * 86400)) return code;
  }
  throw new Error("Couldn't make a code, try again");
}

async function progress(uid, placeId) {
  const points = Math.max(0, +(await redis("HGET", "visits:" + placeId, uid)) || 0);
  const rc = await redis("GET", `preward:${uid}:${placeId}`), raw = rc && await redis("GET", "pcode:" + rc);
  const reward = raw ? { code: rc, off: JSON.parse(raw).off } : null;
  return { points, tiers: TIERS, reward };
}
const hidePlaces = async () => Object.keys(hashObj(await redis("HGETALL", "hiddenplaces")));

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const q = req.query || {}, b = req.body || {};
  try {
    // ---------- public list of partner restaurants ----------
    if (q.list) {
      const all = hashObj(await redis("HGETALL", "partners")), out = {};
      Object.values(all).map(v => JSON.parse(v)).filter(p => p.active).forEach(p => out[p.placeId] = 1);
      res.setHeader("Cache-Control", "public, s-maxage=60, stale-while-revalidate=300");
      return res.status(200).json({ partners: out, hidden: await hidePlaces(), tiers: TIERS });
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
    if (q.portal || b.action === "scan") {
      const p = await currentPartner(req);
      if (!p) return res.status(401).json({ error: "Please sign in" });
      if (q.portal) {
        const [st, log] = await Promise.all([redis("HGETALL", `pstats:${p.id}:${month()}`), redis("LRANGE", "plog:" + p.id, 0, 19)]);
        return res.status(200).json({ name: p.name, address: p.address, tiers: TIERS, month: hashObj(st), recent: (log || []).map(x => JSON.parse(x)) });
      }
      // scan
      const fk = `pfail:${p.id}:${new Date().toISOString().slice(0, 13)}`;
      if ((+(await redis("GET", fk)) || 0) > 40) return res.status(429).json({ error: "Too many wrong codes this hour. Try again later." });
      const code = cleanCode(b.code), raw = code.length === 8 && await redis("GET", "pcode:" + code);
      const fail = async msg => { const n = await redis("INCR", fk); if (n === 1) await redis("EXPIRE", fk, 3600); return res.status(200).json({ ok: false, message: msg }); };
      if (!raw) return fail("That code isn't valid. It may be used already or expired. Ask them to make a new one in Picky.");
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
        const t = TIERS.find(x => x.off === c.off), have = +(await redis("HGET", "visits:" + c.placeId, c.uid)) || 0;
        if (!t || have < t.pts) return fail("This diner doesn't have enough points for that reward anymore.");
        await redis("HINCRBY", "visits:" + c.placeId, c.uid, -t.pts);
        await log("rewards", `${t.off}% off given (${t.pts} points)`);
        return res.status(200).json({ ok: true, kind: "reward", off: t.off, message: `🎉 Give them ${t.off}% off this order.` });
      }
      await redis("SET", dk, day, "EX", 2 * 86400);
      const n = await redis("HINCRBY", "visits:" + c.placeId, c.uid, 1);
      const best = TIERS.filter(t => n >= t.pts).pop();
      await log("visits", `Visit counted, diner has ${n} point${n === 1 ? "" : "s"}`);
      return res.status(200).json({ ok: true, kind: "visit", points: n, unlocked: !!best,
        message: `✅ Visit counted. They have ${n} point${n === 1 ? "" : "s"}` + (best ? ` and can use up to ${best.off}% off.` : ".") });
    }

    // ---------- founder ----------
    if (q.all || ["add", "newkey", "pause", "hide", "unhide"].includes(b.action)) {
      if (!(await A.isAdmin(req))) return res.status(401).json({ error: "Founder only" });
      if (q.all) {
        const all = Object.values(hashObj(await redis("HGETALL", "partners"))).map(v => JSON.parse(v));
        const rows = await Promise.all(all.map(async p => ({ id: p.id, name: p.name, city: p.city, address: p.address, placeId: p.placeId, active: p.active, at: p.at,
          month: hashObj(await redis("HGETALL", `pstats:${p.id}:${month()}`)), total: hashObj(await redis("HGETALL", "pstats:" + p.id)) })));
        const hidden = Object.entries(hashObj(await redis("HGETALL", "hiddenplaces"))).map(([placeId, v]) => ({ placeId, ...JSON.parse(v) }));
        return res.status(200).json({ rows: rows.sort((a, b) => (b.at || "").localeCompare(a.at || "")), hidden, tiers: TIERS });
      }
      // Remove a restaurant from the app (wheel, Explore, emails, groups). Reversible: nothing is deleted.
      if (b.action === "hide" || b.action === "unhide") {
        const placeId = str(b.placeId, 80);
        if (!/^[a-z0-9-]{1,80}$/.test(placeId)) return res.status(400).json({ error: "Bad restaurant" });
        if (b.action === "hide") await redis("HSET", "hiddenplaces", placeId, JSON.stringify({ name: str(b.name, 100), city: str(b.city, 40), at: new Date().toISOString() }));
        else await redis("HDEL", "hiddenplaces", placeId);
        return res.status(200).json({ ok: true });
      }
      if (b.action === "add") {
        const placeId = str(b.placeId, 80);
        if (!/^[a-z0-9-]{1,80}$/.test(placeId)) return res.status(400).json({ error: "Pick a restaurant from the list." });
        if (await redis("HGET", "partnerplace", placeId)) return res.status(409).json({ error: "That restaurant is already a partner." });
        const p = { id: "p" + rand(10).toLowerCase(), placeId, name: str(b.name, 100), address: str(b.address, 160), city: str(b.city, 40),
          active: true, at: new Date().toISOString() };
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
        ...(await progress(me.uid, p.placeId)) }))))
        .filter(r => r.points || r.reward);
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
      // Visit codes only for the place the wheel last landed on: spin again to get a new one
      if ((await redis("GET", "plast:" + me.uid)) !== placeId) return res.status(403).json({ error: "Spin the wheel and land on this restaurant to get a code." });
      const old = await redis("GET", `pcur:${me.uid}:${placeId}`);
      if (old && await redis("GET", "pcode:" + old)) return res.status(200).json({ kind: "visit", code: old, name: p.name, days: CODE_DAYS, ...(await progress(me.uid, placeId)) });
      const code = await issue("visit", me.uid, placeId, CODE_DAYS);
      await redis("SET", `pcur:${me.uid}:${placeId}`, code, "EX", CODE_DAYS * 86400);
      return res.status(200).json({ kind: "visit", code, name: p.name, days: CODE_DAYS, ...(await progress(me.uid, placeId)) });
    }
    if (b.action === "redeem") {
      const p = await partnerFor(placeId);
      if (!p) return res.status(404).json({ error: "This restaurant isn't a Picky Rewards partner." });
      const t = TIERS.find(x => x.off === +b.off), have = +(await redis("HGET", "visits:" + placeId, me.uid)) || 0;
      if (!t) return res.status(400).json({ error: "Pick 10, 15 or 20% off." });
      if (have < t.pts) return res.status(400).json({ error: `You need ${t.pts} points for ${t.off}% off. You have ${have}.` });
      // One reward code at a time: picking a different tier replaces the old code
      const old = await redis("GET", `preward:${me.uid}:${placeId}`); if (old) await redis("DEL", "pcode:" + old);
      const code = await issue("reward", me.uid, placeId, CODE_DAYS, { off: t.off });
      await redis("SET", `preward:${me.uid}:${placeId}`, code, "EX", CODE_DAYS * 86400);
      return res.status(200).json({ kind: "reward", code, off: t.off, name: p.name, days: CODE_DAYS, ...(await progress(me.uid, placeId)) });
    }
    res.status(400).json({ error: "Unknown request" });
  } catch (e) {
    res.status(500).json({ error: "Something went wrong" });
  }
};
