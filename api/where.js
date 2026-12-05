// Rough location from Vercel's IP lookup, used only to suggest the closest Picky city.
// Nothing is stored. Returns {lat, lng, city, region, country} (any of them may be null).
module.exports = (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  const h = k => { const v = req.headers[k]; return v ? decodeURIComponent(String(v)) : null; };
  const num = v => (v != null && isFinite(+v) ? +v : null);
  res.status(200).json({lat: num(h("x-vercel-ip-latitude")), lng: num(h("x-vercel-ip-longitude")),
    city: h("x-vercel-ip-city"), region: h("x-vercel-ip-country-region"), country: h("x-vercel-ip-country")});
};
