// GET /api/reviews — public: every diner's rating (no ids), for the cards and the owner's Reviews tab.
const { redis } = require("./_redis");

// GET /api/reviews?founderTried=1 -> {places: {placeId: verdict|null}} — the restaurants the founder has tried,
// shown to everyone on Explore (moved here from /api/founder-tried to stay under Vercel's 12-route limit).
async function founderTried(req, res) {
  res.setHeader("Cache-Control", "public, max-age=60");
  try {
    const uid = await redis("GET", "founder:uid");
    const raw = uid && (await redis("GET", "userdata:" + uid));
    const places = {};
    if (raw) {
      const items = (JSON.parse(raw).items || []).filter(i => i.placeId);
      items.filter(i => i.list === "tried").forEach(i => { places[i.placeId] = "nope"; });
      items.filter(i => i.list === "been").sort((a, b) => (a.visitedAt || "").localeCompare(b.visitedAt || ""))
        .forEach(i => { if (i.verdict || !(i.placeId in places)) places[i.placeId] = i.verdict || places[i.placeId] || null; });
    } else {
      require("./_founder_tried").forEach(([id]) => { places[id] = null; });
    }
    res.status(200).json({ places });
  } catch (e) {
    res.status(200).json({ places: {} });
  }
}

module.exports = async (req, res) => {
  if (req.query && req.query.founderTried) return founderTried(req, res);
  try {
    const flat = (await redis("HGETALL", "reviews")) || [];
    const rows = [];
    for (let i = 1; i < flat.length; i += 2) { try { rows.push(JSON.parse(flat[i])); } catch {} }
    res.setHeader("Cache-Control", "public, s-maxage=15, stale-while-revalidate=60");
    res.status(200).json({ rows });
  } catch (e) {
    res.status(200).json({ rows: [] });
  }
};
