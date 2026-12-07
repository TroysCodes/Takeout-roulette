// Spin with friends (Troy 2026-12-04). One person starts a group with 5 to 8 places and shares the link.
// Everyone taps Yes or Nope on the same places; the first place every member said Yes to is the match.
// If everyone finishes with no place they all liked, the place with the most Yes votes wins.
//
// POST /api/group {action: "create", places: [placeId...], city?, name?}   -> {code, member}
// POST /api/group {action: "join", code, name?}                      -> {member}
// POST /api/group {action: "vote", code, member, placeId, yes}       -> group state
// GET  /api/group?code=ABC123[&member=...]                           -> group state
// Groups live 24 hours in Redis: group:<code> (JSON), group:<code>:m (hash member -> name), group:<code>:v (hash member|place -> 1/0).
const crypto = require("crypto");
const { redis } = require("./_redis");
const { today } = require("./_auth");

const TTL = 86400, MAX_MEMBERS = 12;
const CODE_RE = /^[A-HJ-NP-Z2-9]{6}$/, ID_RE = /^[A-Za-z0-9_-]{1,64}$/, MEMBER_RE = /^[a-f0-9]{16}$/;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const newCode = () => Array.from(crypto.randomBytes(6), b => ALPHA[b % ALPHA.length]).join("");
const newMember = () => crypto.randomBytes(8).toString("hex");
const cleanName = v => String(v == null ? "" : v).replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, 24);
const pairs = arr => { const o = Object.create(null); for (let i = 0; i < (arr || []).length; i += 2) o[arr[i]] = arr[i + 1]; return o; };

async function state(code, member) {
  const raw = await redis("GET", "group:" + code);
  if (!raw) return null;
  const g = JSON.parse(raw);
  const members = pairs(await redis("HGETALL", `group:${code}:m`));
  const votes = pairs(await redis("HGETALL", `group:${code}:v`));
  const ids = Object.keys(members), n = ids.length;
  const yes = {}, done = {};
  for (const [k, v] of Object.entries(votes)) {
    const [m, pid] = k.split("|");
    if (!(m in members) || !g.places.includes(pid)) continue;
    done[m] = (done[m] || 0) + 1;
    if (v === "1") yes[pid] = (yes[pid] || 0) + 1;
  }
  const finished = ids.filter(m => (done[m] || 0) >= g.places.length).length;
  let match = g.match || null, how = g.how || null;
  if (!match && n >= 2) {
    // first place (in the order everyone sees them) that every member said Yes to
    const all = g.places.find(pid => yes[pid] === n);
    if (all) { match = all; how = "everyone"; }
    else if (finished === n) {
      const best = g.places.filter(pid => yes[pid]).sort((a, b) => yes[b] - yes[a] || g.places.indexOf(a) - g.places.indexOf(b))[0];
      if (best) { match = best; how = "most"; }
    }
    if (match) { g.match = match; g.how = how; const ttl = Math.max(60, Number(await redis("TTL", "group:" + code)) || TTL); await redis("SET", "group:" + code, JSON.stringify(g), "EX", ttl); }
  }
  const isIn = !!member && Object.prototype.hasOwnProperty.call(members, member);
  const mine = isIn ? g.places.filter(pid => votes[`${member}|${pid}`] !== undefined) : [];
  return {
    code, places: g.places, city: g.city || null, members: n, names: Object.values(members).filter(Boolean).slice(0, MAX_MEMBERS),
    finished, match, how, yes: match ? yes[match] || 0 : undefined, voted: mine, joined: isIn,
  };
}

module.exports = async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    if (req.method === "GET") {
      const q = req.query || {}, code = String(q.code || "").toUpperCase();
      if (!CODE_RE.test(code)) return res.status(400).json({ error: "That group link doesn't look right." });
      const s = await state(code, MEMBER_RE.test(String(q.member || "")) ? String(q.member) : "");
      return s ? res.status(200).json(s) : res.status(404).json({ error: "This group has ended or doesn't exist. Start a new one!" });
    }
    if (req.method !== "POST") return res.status(405).json({ error: "GET or POST only" });
    const b = req.body || {};

    if (b.action === "create") {
      const places = [...new Set((Array.isArray(b.places) ? b.places : []).map(String))].filter(p => ID_RE.test(p)).slice(0, 8);
      if (places.length < 2) return res.status(400).json({ error: "Pick at least 2 places to vote on." });
      // 20 new groups a day per connection keeps the database tidy
      const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim() || "?";
      const rk = "grouprate:" + today() + ":" + crypto.createHash("sha256").update(ip).digest("hex").slice(0, 16);
      const n = Number(await redis("INCR", rk)); if (n === 1) await redis("EXPIRE", rk, 90000);
      if (n > 20) return res.status(429).json({ error: "That's a lot of groups today. Try again tomorrow!" });
      let code = "";
      for (let i = 0; i < 5 && !code; i++) { const c = newCode(); if (await redis("SET", "group:" + c, JSON.stringify({ places, city: require("./_cities").isCity(b.city) ? b.city : undefined, at: new Date().toISOString() }), "NX", "EX", TTL)) code = c; }
      if (!code) return res.status(500).json({ error: "Couldn't start a group. Try again." });
      const member = newMember();
      await redis("HSET", `group:${code}:m`, member, cleanName(b.name));
      await redis("EXPIRE", `group:${code}:m`, TTL); await redis("EXPIRE", `group:${code}:v`, TTL);
      return res.status(200).json({ code, member });
    }

    const code = String(b.code || "").toUpperCase();
    if (!CODE_RE.test(code)) return res.status(400).json({ error: "That group link doesn't look right." });
    const raw = await redis("GET", "group:" + code);
    if (!raw) return res.status(404).json({ error: "This group has ended or doesn't exist. Start a new one!" });

    if (b.action === "join") {
      const count = Number(await redis("HLEN", `group:${code}:m`)) || 0;
      if (count >= MAX_MEMBERS) return res.status(403).json({ error: "This group is full." });
      const member = newMember();
      await redis("HSET", `group:${code}:m`, member, cleanName(b.name));
      await redis("EXPIRE", `group:${code}:m`, TTL);
      return res.status(200).json({ member });
    }

    if (b.action === "vote") {
      const member = String(b.member || ""), pid = String(b.placeId || "");
      if (!MEMBER_RE.test(member) || !ID_RE.test(pid)) return res.status(400).json({ error: "Bad vote" });
      if ((await redis("HEXISTS", `group:${code}:m`, member)) !== 1) return res.status(403).json({ error: "Join the group first." });
      if (!JSON.parse(raw).places.includes(pid)) return res.status(400).json({ error: "That place isn't in this group." });
      await redis("HSET", `group:${code}:v`, `${member}|${pid}`, b.yes ? "1" : "0");
      await redis("EXPIRE", `group:${code}:v`, TTL);
      return res.status(200).json(await state(code, member));
    }
    return res.status(400).json({ error: "Unknown action" });
  } catch (e) {
    res.status(500).json({ error: "Something went wrong. Try again." });
  }
};
