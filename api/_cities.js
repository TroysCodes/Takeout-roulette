// Every Picky city (key, name, province, centre). The list lives in public/cities.json so the site and the API share it.
const LIST = require("../public/cities.json");
const NAMES = Object.fromEntries(LIST.map(c => [c.key, c.name]));
const isCity = k => typeof k === "string" && Object.prototype.hasOwnProperty.call(NAMES, k);
module.exports = { LIST, NAMES, isCity };
