// Accounts on the website: sign up / sign in with email + password, lists saved to the account,
// spins counted on the server, and the founder (FOUNDER_EMAIL in Vercel) gets the owner tools.
// Uses the hooks the app exposes on window.__TR.
(() => {
const T = window.__TR; if (!T) return;
const $ = s => document.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const A = { user: null, mode: "login", saveTimer: null };
const api = (path, opts = {}) => fetch(path, {credentials: "same-origin", headers: {"Content-Type": "application/json"}, ...opts})
  .then(async r => ({ok: r.ok, status: r.status, body: await r.json().catch(() => ({}))}));

/* ---------- Sign-in dialog (reuses the email pop-up's look) ---------- */
document.head.insertAdjacentHTML("beforeend", `<style>
.pw-wrap{position:relative;display:flex;flex-direction:column}
.pw-wrap input{padding-left:64px;padding-right:64px}
.pw-eye{position:absolute;right:8px;top:calc(50% + 2px);transform:translateY(-50%);font:700 14px Figtree,system-ui,sans-serif;border:0;border-radius:999px;padding:7px 12px;background:var(--surface,#fff);color:var(--fg);box-shadow:0 0 0 1.5px var(--line);cursor:pointer}
.gate .agree{display:flex;gap:10px;align-items:flex-start;text-align:left;font-size:14px;line-height:1.4;color:var(--fg);cursor:pointer;margin:2px 4px}
.gate .agree[hidden]{display:none}
.gate .agree input{appearance:auto;-webkit-appearance:checkbox;width:20px;height:20px;flex:none;margin:1px 0 0;padding:0;box-shadow:none;accent-color:var(--chili);border-radius:4px}
.gate .agree a{color:inherit;font-weight:700}
.pw-eye:focus-visible{outline:2px solid var(--chili);outline-offset:2px}
.fb-foot{text-align:center;padding:8px 16px 40px}.fb-foot a{display:inline-block;font-weight:700;font-size:15px;color:var(--fg);background:var(--surface);box-shadow:var(--shadow-sm),inset 0 0 0 1.5px var(--line);border-radius:999px;padding:10px 18px;text-decoration:none}
</style>`);
// "Give feedback" at the bottom of every page
(document.querySelector("main") || document.body).insertAdjacentHTML("afterend", `<footer class="fb-foot"><a href="/feedback">💬 Give feedback</a></footer>`);
document.body.insertAdjacentHTML("beforeend", `
<dialog class="gate" id="acct" aria-labelledby="acctH">
  <form id="acctForm" novalidate>
    <div class="gate-wheel" aria-hidden="true">👤</div>
    <h2 id="acctH">Sign in</h2>
    <p id="acctSub">Your lists, visits and ratings follow you to any device.</p>
    <input id="acctEmail" type="email" inputmode="email" autocomplete="email" placeholder="you@example.com" aria-label="Email" required>
    <div class="pw-wrap">
      <input id="acctPw" type="password" autocomplete="current-password" placeholder="Password (8+ long)" aria-label="Password" required minlength="8">
      <button type="button" class="pw-eye" id="acctEye" aria-label="Show password" aria-pressed="false">Show</button>
    </div>
    <label class="agree" id="acctAgreeRow" hidden><input type="checkbox" id="acctAgree"><span>I agree with all of the <a href="/privacy" target="_blank">privacy policy</a> and consent to an email once a week.</span></label>
    <p class="gate-err" id="acctErr" role="alert" hidden></p>
    <button class="btn go-green gate-go" type="submit" id="acctGo">Sign in</button>
    <button class="gate-later" type="button" id="acctSwap">New here? Create an account</button>
    <button class="gate-later" type="button" id="acctClose">Not now</button>
  </form>
</dialog>`);
// Signed out: 1 spin a day; pressing Spin after it offers an account for 3
T.SPINS.upsell = () => openAcct("signup", "Sign up for unlimited spins. Your lists, visits and ratings come with you too.", "You're too picky! 😜");
T.NEED_ACCT.prompt = why => openAcct("signup", why + " You also get unlimited spins.", "Make your own lists 📝");
document.getElementById("listsSignup")?.addEventListener("click", () => openAcct("signup", "Save Favorites, places to try and everywhere you've been. You also get unlimited spins.", "Make your own lists 📝"));
document.getElementById("listsLogin")?.addEventListener("click", () => openAcct("login"));
function openAcct(mode, sub, head){
  A.mode = mode || "login"; paintAcct(); if (head) $("#acctH").textContent = head; $("#acctSub").textContent = sub || "Your lists, visits and ratings follow you to any device."; showPw(false); $("#acctErr").hidden = true;
  const d = $("#acct"); if (d.showModal){ if (!d.open) d.showModal(); } else d.setAttribute("open", "");
  setTimeout(() => $("#acctEmail").focus(), 50);
}
function closeAcct(){ const d = $("#acct"); if (d.close && d.open) d.close(); else d.removeAttribute("open"); }
function paintAcct(){
  const up = A.mode === "signup";
  $("#acctH").textContent = up ? "Create your account" : "Sign in";
  $("#acctGo").textContent = up ? "Create account 🎉" : "Sign in";
  $("#acctSwap").textContent = up ? "Already have an account? Sign in" : "New here? Create an account";
  $("#acctPw").autocomplete = up ? "new-password" : "current-password";
  $("#acctAgreeRow").hidden = !up;
}
$("#acctSwap").addEventListener("click", () => { A.mode = A.mode === "signup" ? "login" : "signup"; paintAcct(); $("#acctErr").hidden = true; });
$("#acctClose").addEventListener("click", closeAcct);
// Ticking the consent box clears the "please tick" message
[["#acctAgree", "#acctErr"], ["#gateAgree", "#gateErr"]].forEach(([box, msg]) => $(box)?.addEventListener("change", () => { if ($(box).checked) $(msg).hidden = true; }));
function showPw(on){ $("#acctPw").type = on ? "text" : "password"; $("#acctEye").textContent = on ? "Hide" : "Show"; $("#acctEye").setAttribute("aria-pressed", String(on)); $("#acctEye").setAttribute("aria-label", on ? "Hide password" : "Show password"); }
$("#acctEye").addEventListener("click", () => { showPw($("#acctPw").type === "password"); $("#acctPw").focus(); });
$("#acctForm").addEventListener("submit", async e => {
  e.preventDefault();
  const email = $("#acctEmail").value.trim(), password = $("#acctPw").value;
  const err = m => { $("#acctErr").textContent = m; $("#acctErr").hidden = false; };
  if (password.length < 8) return err("Passwords need at least 8 characters.");
  if (A.mode === "signup" && !$("#acctAgree").checked) return err("Please tick the box to agree first.");
  $("#acctGo").disabled = true;
  const r = await api("/api/auth", {method: "POST", body: JSON.stringify({action: A.mode, email, password, consent: A.mode === "signup" && $("#acctAgree").checked})}).catch(() => null);
  $("#acctGo").disabled = false;
  if (!r || !r.ok) return err((r && r.body.error) || "Couldn't reach the server. Try again.");
  $("#acctPw").value = ""; showPw(false); closeAcct();
  await signedIn(r.body.user, true);
});

/* ---------- Account store: whole list saved to /api/me, a moment after each change ---------- */
const acctStore = {
  kind: "acct",
  put(){ T.local.save(); schedule(); return Promise.resolve(); },
  del(){ T.local.save(); schedule(); return Promise.resolve(); }
};
function schedule(){
  clearTimeout(A.saveTimer);
  A.saveTimer = setTimeout(() => api("/api/me", {method: "PUT", body: JSON.stringify({items: T.S.items})}).catch(() => {}), 600);
}

/* ---------- Spins: counted on the server for signed-in people ---------- */
const takeLocal = T.SPINS.take.bind(T.SPINS);
T.SPINS.take = function(){
  takeLocal();
  if (!A.user || A.user.founder) return;
  api("/api/me", {method: "POST", body: JSON.stringify({action: "spin"})}).then(r => syncSpins(r.body.spinsLeft)).catch(() => {});
};
function syncSpins(left){
  if (typeof left !== "number") return;
  T.prefs.set(T.SPINS.key(), String(Math.max(0, T.SPINS.daily() - left))); T.render();
}

/* ---------- Signed in / out ---------- */
async function signedIn(user, fresh){
  A.user = user; if (!user) return paintMenu();
  T.GATE.ok = true; T.prefs.set("gateEmail", user.email); T.prefs.set("acct", "1"); // keeps their picks between visits
  T.SPINS.owner = !!user.founder; T.SPINS.account = true;
  T.REV.anon = user.uid;
  const r = await api("/api/me").catch(() => null);
  if (r && r.ok){
    const theirs = r.body.items || [], known = new Set(theirs.map(i => i.id)), names = new Set(theirs.map(i => T.norm(i.name)));
    // Bring anything saved on this device into the account
    const pending = T.S.items.filter(i => !known.has(i.id) && (i.list === "been" || !names.has(T.norm(i.name))));
    T.S.items = [...theirs, ...pending];
    T.S.store = acctStore; T.local.save();
    if (T.S.city) api("/api/me", {method: "POST", body: JSON.stringify({action: "city", city: T.S.city})}).catch(() => {}); // weekly email city
    if (pending.length) schedule();
    syncSpins(r.body.spinsLeft);
  }
  T.setStatus(); T.REV.load(); paintMenu(); loadFounderTried(); T.render();
  if (fresh) T.toast(user.founder ? "Welcome back, founder 👑" : `Signed in as ${user.email}`);
}
async function signOut(){
  await api("/api/auth", {method: "POST", body: JSON.stringify({action: "logout"})}).catch(() => {});
  A.user = null; T.S.store = T.localStore; T.S.items = []; T.local.save();
  try { localStorage.removeItem("takeout-pref-acct"); } catch {}
  T.SPINS.owner = T.prefs.get("owner") === "1"; T.SPINS.account = false;
  try { T.REV.anon = localStorage.getItem("takeout-anon") || ""; } catch {}
  T.setStatus(); paintMenu(); loadFounderTried(); T.render(); T.toast("Signed out");
}

/* ---------- Menu: account items at the bottom ---------- */
function paintMenu(){
  const nav = $("#menu"); if (!nav) return;
  nav.querySelectorAll(".acct-item").forEach(n => n.remove());
  const svgUser = `<svg viewBox="0 0 24 24"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20a7 7 0 0 1 14 0"/></svg>`;
  const html = A.user
    ? `<div class="acct-item acct-who">${svgUser}<span>${esc(A.user.email)}${A.user.founder ? "<b>Founder</b>" : ""}</span></div>
       <a class="acct-item" href="/profile"><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="10" r="3"/><path d="M6.5 18.5a6.5 6.5 0 0 1 11 0"/></svg>Profile${A.user.founder ? " · founder tools" : ""}</a>
       <button class="acct-item" type="button" id="acctOut"><svg viewBox="0 0 24 24"><path d="M15 4h4v16h-4M10 8l-4 4 4 4M6 12h10"/></svg>Sign out</button>`
    : `<button class="acct-item" type="button" id="acctIn">${svgUser}Sign in / Create account</button>`;
  nav.insertAdjacentHTML("beforeend", html);
  $("#acctIn")?.addEventListener("click", () => openAcct("login"));
  $("#acctOut")?.addEventListener("click", signOut);
}
// The email pop-up also offers signing in
const gateForm = $("#gateForm");
if (gateForm && !$("#gateAcct")){
  gateForm.querySelector(".gate-later")?.insertAdjacentHTML("beforebegin", `<button class="gate-later" type="button" id="gateAcct">Have an account? Sign in</button>`);
  $("#gateAcct").addEventListener("click", () => { const g = $("#gate"); if (g.close && g.open) g.close(); openAcct("login"); });
}

// The weekly email goes out for the city an account last picked (wrapped around the visit counter below)
const saveCity = city => { if (A.user) api("/api/me", {method: "POST", body: JSON.stringify({action: "city", city})}).catch(() => {}); };
T.CITY_HOOK.pick = saveCity;

// Visitor count for the founder dashboard: once per browser tab, with the anonymous browser id
// The founder's devices (owner flag) are skipped; the server also skips a signed-in founder.
try {
  const id = localStorage.getItem("takeout-anon"), me = () => T.prefs.get("owner") === "1" || (A.user && A.user.founder);
  if (id && !me()){
    if (!sessionStorage.getItem("tr-visit")){ sessionStorage.setItem("tr-visit", "1"); api("/api/visit", {method: "POST", body: JSON.stringify({id, city: T.S.city || undefined})}).catch(() => {}); }
    // City picks (which city people use Picky for). Only the city name is sent, never a location.
    T.CITY_HOOK.pick = city => { saveCity(city); if (!me()) api("/api/visit", {method: "POST", body: JSON.stringify({id, city, pick: true})}).catch(() => {}); };
    // Time on site: count seconds only while the tab is in view; send every 30s and when leaving
    let shown = document.visibilityState === "visible" ? Date.now() : 0, owed = 0;
    const tally = () => { if (shown){ owed += (Date.now() - shown) / 1000; shown = Date.now(); } };
    const send = beacon => {
      tally(); const secs = Math.round(owed); if (secs < 1 || me()) return; owed -= secs;
      const body = JSON.stringify({id, secs});
      if (beacon && navigator.sendBeacon) navigator.sendBeacon("/api/visit", new Blob([body], {type: "application/json"}));
      else api("/api/visit", {method: "POST", body}).catch(() => {});
    };
    setInterval(() => send(false), 30000);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") shown = Date.now(); else { send(true); shown = 0; } });
    addEventListener("pagehide", () => send(true));
  }
} catch {}

// Restaurants the founder has tried (👑 on Explore). The founder sees his own as "You tried it".
function loadFounderTried(){
  if (A.user && A.user.founder){ T.S.founderTried = new Map(); T.render(); return; }
  fetch("/api/reviews?founderTried=1").then(r => r.json()).then(o => { T.S.founderTried = new Map(Object.entries(o.places || {})); T.render(); }).catch(() => {});
}
loadFounderTried();

/* ---------- Picky Rewards: one-time visit codes for partner restaurants ---------- */
let landedP = Promise.resolve(), landedFor = "";
T.REWARDS.landed = placeId => { if (A.user){ landedFor = placeId; landedP = api("/api/partner", {method: "POST", body: JSON.stringify({action: "landed", placeId})}).catch(() => {}); } };
const loadQR = () => window.qrcode ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement("script"); s.src = "/qrcode.js"; s.onload = ok; s.onerror = no; document.head.appendChild(s); });
const pretty = c => "PK-" + c.slice(0, 4) + "-" + c.slice(4);
const qrSvg = code => { if (!window.qrcode) return ""; const q = qrcode(0, "M"); q.addData("PICKY:" + code); q.make(); return q.createSvgTag({cellSize: 6, margin: 0, scalable: true}); };
const tierBtns = (o, placeId) => `<p style="margin:6px 0 0"><b>You have ${o.points} point${o.points === 1 ? "" : "s"}.</b> Use them now or keep saving:</p>
  <div class="rw-tiers">${o.tiers.map(t => `<button type="button" data-rwoff="${t.off}" data-pid="${esc(placeId)}" ${o.points >= t.pts ? "" : "disabled"}>${t.off}% off · ${t.pts} pts</button>`).join("")}</div>`;
async function paintCode(o, placeId){
  const body = $("#rwBody");
  try { await loadQR(); } catch {}
  const max = o.tiers[o.tiers.length - 1].pts;
  const dots = `<div class="rw-dots" aria-label="${o.points} points">${Array.from({length: max}, (_, i) => `<i class="${i < o.points ? "on" : ""}"></i>`).join("")}</div>`;
  if (o.kind === "reward"){
    $("#rwH").textContent = "🎉 Your reward code"; $("#rwFine").textContent = "Works once, for 3 days. Your points are used when the restaurant scans it.";
    body.innerHTML = `<p><b>${esc(o.name)}</b></p><p class="rw-prize">${o.off}% off this order</p><div class="qr">${qrSvg(o.code)}</div><div class="code">${pretty(o.code)}</div>
      <p>Show this at the counter.</p><button class="gate-later" type="button" data-rwback="${esc(placeId)}">Back to my visit code</button>`;
    return;
  }
  $("#rwH").textContent = "Your Picky code"; $("#rwFine").textContent = "Works once. Spin and land here again for a new code. Visits count once a day.";
  body.innerHTML = `<p><b>${esc(o.name)}</b></p><div class="qr">${qrSvg(o.code)}</div><div class="code">${pretty(o.code)}</div>
    <p>Show this at the counter to earn a point.</p>${dots}${tierBtns(o, placeId)}
    ${o.reward ? `<p style="margin:4px 0 0">🎉 You have a ${o.reward.off}% off code ready. <button class="gate-later" type="button" data-rwshowcode="${esc(o.reward.code)}" data-off="${o.reward.off}" data-name="${esc(o.name)}" data-pid="${esc(placeId)}">Show it</button></p>` : ""}`;
}
async function showCode(placeId){
  const dlg = $("#rwDlg"), body = $("#rwBody"); if (!dlg) return;
  body.innerHTML = "<p>Making your code…</p>"; if (!dlg.open) dlg.showModal();
  // Signed up right after landing here: tell the server about this landing now.
  if (landedFor !== placeId && T.S.pick && T.S.pick.placeId === placeId) T.REWARDS.landed(placeId);
  await landedP;
  const r = await api("/api/partner", {method: "POST", body: JSON.stringify({action: "code", placeId})}).catch(() => null);
  const o = r && r.body;
  if (!r || !r.ok || !o.code){ body.innerHTML = `<p>${esc((o && o.error) || "Couldn't make a code. Check your connection and try again.")}</p>`; return; }
  paintCode(o, placeId);
}
document.addEventListener("click", async e => {
  const t = e.target.closest("[data-rwoff],[data-rwback],[data-rwshowcode]"); if (!t || !t.closest("#rwDlg")) return;
  e.preventDefault();
  if (t.dataset.rwback) return showCode(t.dataset.rwback);
  if (t.dataset.rwshowcode) return paintCode({kind: "reward", code: t.dataset.rwshowcode, off: +t.dataset.off, name: t.dataset.name, tiers: []}, t.dataset.pid);
  const off = +t.dataset.rwoff, placeId = t.dataset.pid;
  if (!confirm(`Use your points for ${off}% off? The points come off when the restaurant scans your reward code.`)) return;
  const r = await api("/api/partner", {method: "POST", body: JSON.stringify({action: "redeem", placeId, off})}).catch(() => null);
  if (!r || !r.ok){ alert((r && r.body.error) || "Couldn't do that. Try again."); return; }
  paintCode(r.body, placeId);
});
T.REWARDS.open = placeId => { showCode(placeId); };

paintMenu();
api("/api/auth").then(r => r.ok && r.body.user && signedIn(r.body.user, false)).catch(() => {});
})();
