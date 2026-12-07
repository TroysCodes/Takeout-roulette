// Splits public/places.json into one file per city (public/places/<city>.json) and writes public/cities.json.
// Run after changing places: node tools/split-places.js   (cities.json keeps each city's name/province/centre)
const fs = require("fs"), path = require("path");
const pub = path.join(__dirname, "..", "public");
const all = JSON.parse(fs.readFileSync(path.join(pub, "places.json"), "utf8"));
const cities = JSON.parse(fs.readFileSync(path.join(pub, "cities.json"), "utf8"));
fs.mkdirSync(path.join(pub, "places"), { recursive: true });
for (const c of cities) {
  const rows = all.filter(p => (p.city || "hamilton") === c.key);
  fs.writeFileSync(path.join(pub, "places", c.key + ".json"), JSON.stringify(rows));
  c.n = rows.length;
}
const missing = [...new Set(all.map(p => p.city || "hamilton"))].filter(k => !cities.some(c => c.key === k));
if (missing.length) throw new Error("Cities missing from cities.json: " + missing.join(", "));
fs.writeFileSync(path.join(pub, "cities.json"), JSON.stringify(cities.filter(c => c.n > 0), null, 0).replace(/\},\{/g, "},\n{"));
console.log(cities.map(c => `${c.name} ${c.n}`).join(", "));
