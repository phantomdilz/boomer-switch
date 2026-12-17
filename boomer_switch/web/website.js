"use strict";
const statusLine = document.querySelector("#status");
const details = document.querySelector("#details");
const verification = document.querySelector("#verification");
const controls = document.querySelector("#controls");
const connection = document.querySelector("#connection");
const rooms = document.querySelector("#rooms");
const roomNavigation = document.querySelector("#room-navigation");
const roomPicker = document.querySelector("#room-picker");
roomPicker.addEventListener("change", () => {
  const heading = document.getElementById(roomPicker.value);
  if (!heading || !rooms.contains(heading)) return;
  heading.focus({preventScroll: true});
  heading.scrollIntoView({block: "start"});
  roomPicker.selectedIndex = 0;
});
const entry = window.HouseLightsEntry;
const retryAccess = document.querySelector("#retry-access");
const lights = new Map();
const queue = [];
let looking = false;
let csrf = "";
let busy = false;
let checking = false;
let approved = false;
let homeReady = false;
let connected = false;
let preview = false;
let operation = null;
let version = 0;
let lastAccess = 0;
let noticeUntil = 0;
let catalogSignature = "";
let legacyCatalog = false;
let directCommands = false;
let automaticUpdates = false;
let stateGeneration = null;
let expiredMessage = "";
class UpdateClock {
  constructor(read, apply, failed) {
    this.read = read; this.apply = apply; this.failed = failed;
    this.active = false; this.pending = null; this.epoch = 0; this.next = 0; this.delay = 1000;
  }
  setActive(active) {
    if (active === this.active) return;
    this.active = active; this.interrupt();
  }
  interrupt() { this.epoch += 1; this.next = Date.now() + this.delay; }
  async tick() {
    if (!this.active || this.pending || Date.now() < this.next || busy || operation) return;
    const current = {epoch:this.epoch}; this.pending = current;
    try {
      const result = await this.read();
      if (!this.active || current.epoch !== this.epoch) return;
      this.delay = 1000;
      this.apply(result);
    } catch (error) {
      if (!this.active || current.epoch !== this.epoch) return;
      this.delay = Math.min(30000, this.delay * 2);
      this.failed(error);
    } finally {
      if (this.pending === current) this.pending = null;
      this.next = Date.now() + this.delay;
    }
  }
}
function preferredLights() {
  return [...lights.values()].filter(light => {
    const rect = light.card.getBoundingClientRect?.();
    return rect && rect.bottom > 0 && rect.top < window.innerHeight;
  }).map(light => light.light_id);
}
const updates = new UpdateClock(
  () => request("api/lights", {operation_id:crypto.randomUUID(), action:"read", background:true, preferred:preferredLights()}, 3000),
  result => { lastAccess = Date.now(); show(result); },
  error => {
    homeReady = false; lastAccess = 0;
    (gone(error) ? clearControls : suspend)("State updates are unavailable. Checking home access again.");
  });
function gone(error) { return error.status === 401 || error.status === 403; }
function enableForms() {
  document.querySelectorAll("form fieldset").forEach(fieldset => fieldset.disabled = busy || !entry.canSubmit);
  document.querySelector("#entry-recovery").hidden = !entry.recoveryHint;
}
async function request(path, body, timeout = 10000) {
  const response = await fetch(path, {method: body ? "POST" : "GET", cache: "no-store",
    headers: body ? {"Content-Type": "application/json", "X-CSRF-Token": csrf} : {},
    body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeout)});
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || "Access unavailable.");
    error.status = response.status; error.code = result.code;
    throw error;
  }
  if (result.csrf) csrf = result.csrf;
  return result;
}
function connectionMessage(text, error = false) {
  noticeUntil = 0;
  connection.dataset.level = error ? "error" : "info";
  connection.setAttribute("role", error ? "alert" : "status");
  if (connection.textContent !== text) connection.textContent = text;
}
function text(element, value) {
  if (element.textContent !== value) element.textContent = value;
}
function syncControls() {
  const now = Date.now();
  if (noticeUntil && now >= noticeUntil) connection.hidden = true;
  for (const light of lights.values()) {
    const pending = operation?.lightId === light.light_id;
    const queued = queue.find(item => item.lightId === light.light_id);
    const working = pending || queued !== undefined;
    const wanted = pending ? operation.target : queued?.action;
    const target = wanted === "read" ? null : wanted;
    const known = (light.state === "on" || light.state === "off") && (preview || !light.needsRefresh);
    const fresh = !light.kept && light.confirmedAt !== null && now >= light.confirmedAt && now - light.confirmedAt < 120000;
    // Only a real failure offers "Check again"; a lamp not yet read waits while automatic updates run.
    const failed = light.needsRefresh || light.state === "unknown" || light.state === "unavailable";
    const waiting = !failed && light.state === "unchecked" && automaticUpdates;
    let status = target ? "Turning " + target + "…" : working || waiting ? "Checking…" : light.state === "unchecked" && !failed ? "Not checked" : "Didn't respond";
    if (!working && known) status = (light.state === "on" ? "On" : "Off") + (fresh ? "" : " · updating…");
    if (preview && !known) status = "updating…";
    text(light.stateLine, status);
    light.stateLine.dataset.state = working ? "pending" : known && !fresh ? "stale" : light.state;
    light.card.dataset.availability = known ? fresh ? "online" : "stale" : "unknown";
    light.card.setAttribute("aria-busy", String(working));
    light.toggle.hidden = !known; light.refresh.hidden = preview || known || waiting;
    light.toggle.disabled = !homeReady || (busy && !operation);
    light.toggle.setAttribute("aria-checked", String(target ? target === "on" : light.state === "on"));
    light.toggle.setAttribute("aria-busy", String(Boolean(target)));
    light.refresh.disabled = !homeReady || (busy && !operation) || working;
  }
}
// Brief problem: keep the rows and scroll position, show a fixed "Reconnecting…" bar, disable the switches.
function suspend(message) {
  if (!lights.size) { clearControls(message); return; }
  updates.setActive(false); version += 1; queue.length = 0;
  if (operation) finishUnavailable(lights.get(operation.lightId), "unknown");
  connection.hidden = false;
  if (connected) { connectionMessage("Reconnecting…"); connection.dataset.level = "reconnecting"; }
  syncControls();
}
function clearControls(message) {
  updates.setActive(false); automaticUpdates = false; stateGeneration = null;
  connected = false; preview = false;
  version += 1;
  operation = null; queue.length = 0; statusLine.hidden = false;
  controls.hidden = true;
  lights.clear(); rooms.replaceChildren(); catalogSignature = ""; directCommands = false;
  roomPicker.replaceChildren();
  roomNavigation.hidden = true;
  connectionMessage(message);
}
function catalog(result) {
  const items = Object.hasOwn(result, "lights") ? result.lights : result.light ? [result.light] : null;
  if (!Array.isArray(items) || !items.length || items.length > 32) throw Error("Light controls unavailable.");
  const ids = new Set();
  for (const item of items) {
    if (!item || typeof item.light_id !== "string" || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(item.light_id)
      || ids.has(item.light_id) || [item.name, item.room].some(value => typeof value !== "string" || !value.trim() || [...value].length > 120 || /[\u0000-\u001f]/.test(value))) {
      throw Error("Light controls unavailable.");
    }
    ids.add(item.light_id);
  }
  return items;
}
function renderCatalog(items, legacy) {
  const ordered = [...items].sort((a, b) => a.room.localeCompare(b.room) || a.name.localeCompare(b.name) || a.light_id.localeCompare(b.light_id));
  const signature = JSON.stringify([legacy, ordered.map(({light_id, name, room}) => [light_id, name, room])]);
  if (signature === catalogSignature) return;
  updates.interrupt(); version += 1; operation = null; queue.length = 0; lights.clear(); rooms.replaceChildren();
  catalogSignature = signature; legacyCatalog = legacy;
  const prompt = document.createElement("option");
  prompt.value = "";
  prompt.textContent = "Choose a room";
  roomPicker.replaceChildren(prompt);
  const groups = new Map();
  for (const item of ordered) {
    let group = groups.get(item.room);
    if (!group) {
      group = document.createElement("section"); group.className = "room"; group.dataset.room = item.room;
      const heading = document.createElement("h2"); heading.textContent = item.room;
      heading.id = groups.size ? "light-room-" + groups.size : "light-room";
      heading.tabIndex = -1;
      const option = document.createElement("option");
      option.value = heading.id;
      option.textContent = item.room;
      roomPicker.append(option);
      group.append(heading); groups.set(item.room, group); rooms.append(group);
    }
    const card = document.createElement("article"); card.className = "light"; card.dataset.lightId = item.light_id;
    const heading = document.createElement("h3"); heading.textContent = item.name;
    const stateLine = document.createElement("p"); stateLine.className = "state"; stateLine.setAttribute("role", "status");
    const toggle = document.createElement("button"); const refresh = document.createElement("button");
    toggle.type = "button"; toggle.className = "light-switch"; toggle.setAttribute("role", "switch"); toggle.setAttribute("aria-checked", "false");
    toggle.setAttribute("aria-label", item.name + ", " + item.room);
    toggle.addEventListener("click", () => tap(item.light_id));   // returns the command promise
    refresh.type = "button"; refresh.className = "refresh-light"; refresh.textContent = "Check again";
    refresh.setAttribute("aria-label", "Check again: " + item.name + ", " + item.room);
    refresh.addEventListener("click", () => tap(item.light_id, true));
    stateLine.dataset.role = "state";
    if (!lights.size) { card.id = "light-card"; heading.id = "light-name"; stateLine.id = "light-state"; }
    card.append(heading, stateLine, toggle, refresh); group.append(card);
    lights.set(item.light_id, {...item, card, stateLine, toggle, refresh,
      state: "unchecked", confirmedAt: null, kept: false, reportSample:null, uncertain:false, recoveryBarrier:null, needsRefresh: false});
  }
  roomNavigation.hidden = groups.size < 2;
  syncControls();
}
function showStates(result) {
  if (!Number.isSafeInteger(result.state_generation) || result.state_generation < 1 || !Number.isFinite(result.state_time) || !Array.isArray(result.states) || result.states.length !== lights.size) throw Error("State reports unavailable.");
  const seen = new Set();
  for (const item of result.states) {
    const age = value => value === null || Number.isSafeInteger(value) && value >= 0;
    if (!item || !lights.has(item.light_id) || seen.has(item.light_id) || !["on","off","unavailable"].includes(item.state)
      || !["online","stale","unknown","unavailable","unchecked"].includes(item.availability)
      || !age(item.age_ms) || !(item.sample === null || Number.isFinite(item.sample))
      || (["online","stale"].includes(item.availability) && (!["on","off"].includes(item.state) || item.age_ms === null))
      || (item.availability === "online" && item.age_ms >= 45000)
      || (item.last_confirmed !== null && (!item.last_confirmed || !["on","off"].includes(item.last_confirmed.state) || !age(item.last_confirmed.age_ms)))) throw Error("State reports unavailable.");
    seen.add(item.light_id);
  }
  if (stateGeneration !== result.state_generation) {
    for (const light of lights.values()) {
      light.kept = light.state === "on" || light.state === "off";   // keep a known state, shown as old, until a new report
      if (!light.kept) {light.state="unchecked"; light.confirmedAt=null;}
      light.reportSample=null; light.recoveryBarrier=null; light.needsRefresh=light.uncertain;
    }
    stateGeneration = result.state_generation;
  }
  for (const item of result.states) {
    const light = lights.get(item.light_id);
    if (operation?.lightId === item.light_id || item.sample !== null && light.reportSample !== null && item.sample < light.reportSample) continue;
    if (item.availability === "unchecked" && item.last_confirmed && !light.uncertain && light.state !== "on" && light.state !== "off") {
      light.state = item.last_confirmed.state; light.kept = true; light.confirmedAt = null; light.needsRefresh = false;   // remembered, never confirmed
      continue;
    }
    if (light.kept && item.availability === "unchecked") continue;
    if (light.uncertain) {
      if (light.recoveryBarrier === null) light.recoveryBarrier = result.state_time;
      if (item.sample === null || item.sample <= light.recoveryBarrier || item.availability !== "online") continue;
      light.uncertain = false; light.recoveryBarrier = null;
    }
    light.reportSample = item.sample; light.kept = false;
    light.state = item.state === "unavailable" && item.availability === "unchecked" ? "unchecked" : item.state === "unavailable" && item.availability === "unknown" ? "unknown" : item.state;
    light.confirmedAt = ["online","stale"].includes(item.availability) ? Date.now()-item.age_ms : null;
    light.needsRefresh = ["unknown","unavailable"].includes(item.availability);
  }
}
function show(result) {
  approved = result.status === "approved";
  homeReady = approved && result.home_ready === true;
  directCommands = homeReady && result.direct_commands === true;
  details.hidden = !["anonymous", "invited"].includes(result.status);
  verification.hidden = result.status !== "verify";
  connection.hidden = !approved;
  statusLine.textContent = {anonymous: "Open an invitation, or verify an approved email again.", invited: "Enter your name and email.", verify: "Enter the code from your email.", pending: "Waiting for approval", approved: "You're signed in.", denied: "Access unavailable. Contact the owner."}[result.status] || "Access unavailable.";
  if (result.status === "invalid_invitation") statusLine.textContent = "Invitation unavailable. Open a current invitation.";
  if (expiredMessage && result.status === "verify") statusLine.textContent = expiredMessage;
  if (!homeReady) {
    const mismatch = approved && result.home_status === "source_mismatch";
    const message = mismatch
      ? "You don't seem to be on the home Wi-Fi. Connect to it, then refresh this page."
      : "Connecting to the lights… This can take up to a minute. You don't need to refresh. Still waiting after that? Let your host know.";
    if (approved && !mismatch && result.remembered_lights) {
      preview = true;
      if (lights.size) suspend(message);
      if (!connected) connectionMessage(message);
      renderCatalog(catalog({lights: result.remembered_lights}), false);
      for (const item of result.remembered_lights) {
        const light = lights.get(item.light_id);
        light.state = item.remembered_state ?? "unchecked";
        light.kept = item.remembered_state !== null;
        light.confirmedAt = null;
      }
      controls.hidden = false;
      syncControls();
    } else if (approved && !mismatch && connected) {
      preview = false;
      suspend(message);
    }
    else { clearControls(message); connectionMessage(message, mismatch); }
  } else {
    connected = true; preview = false;
    renderCatalog(catalog(result), !Object.hasOwn(result, "lights"));
    automaticUpdates = result.automatic_updates === true;
    if (automaticUpdates) showStates(result);
    updates.setActive(automaticUpdates && !document.hidden);
    controls.hidden = false;
    connection.hidden = Date.now() >= noticeUntil;
    syncControls();
  }
  statusLine.hidden = lights.size > 0;
}
async function submit(path, body) {
  if (busy || !entry.canSubmit) return;
  version += 1; busy = true; expiredMessage = ""; enableForms();
  try { show(await request(path, body)); }
  catch (error) {
    statusLine.textContent = error.message;
    if (error.code === "code_expired") expiredMessage = error.message;
    if (!error.status || error.status >= 500) { entry.invalidate(); retryAccess.hidden = false; }
  }
  finally { busy = false; enableForms(); syncControls(); }
}
details.addEventListener("submit", event => {event.preventDefault(); submit("api/register", {name: document.querySelector("#name").value, email: document.querySelector("#email").value});});
verification.addEventListener("submit", event => {event.preventDefault(); submit("api/verify", {code: document.querySelector("#code").value});});
document.querySelector("#resend").addEventListener("click", () => submit("api/resend", {}));
function finishUnavailable(light, state) {
  version += 1; operation = null; light.state = state; light.confirmedAt = null; light.needsRefresh = true; light.kept = false;
  if (state === "unknown") {light.uncertain = true; light.recoveryBarrier = null;}
  syncControls(); drain();
}
// Send the next queued tap, skipping any lamp whose state is no longer known.
function drain() {
  while (!operation && !busy && homeReady && queue.length) {
    const next = queue.shift(), light = lights.get(next.lightId);
    if (light && (next.action === "read" || !light.needsRefresh && (light.state === "on" || light.state === "off"))) { void startOperation(next.action, next.lightId); return; }
  }
  syncControls();
}
function tap(lightId, check = false) {
  const light = lights.get(lightId);   // pending or queued lamps ignore further taps
  if (!light || !homeReady || operation?.lightId === lightId || queue.some(item => item.lightId === lightId)) return;
  if (!check && (light.needsRefresh || light.state !== "on" && light.state !== "off")) return;
  const action = check ? "read" : light.state === "on" ? "off" : "on";
  if (operation) { queue.push({action, lightId}); syncControls(); return; }
  return startOperation(action, lightId);
}
function operationError(error, light) {
  queue.length = 0;
  if (gone(error)) {
    homeReady = false; clearControls(error.message + " Check access before another command."); lastAccess = 0;
  } else {
    finishUnavailable(light, "unknown");
  }
}
async function startOperation(action, lightId, followUp = null) {
  const light = lights.get(lightId);
  if (busy || operation || !homeReady || !light || (action !== "read" && light.needsRefresh)) return;
  if (noticeUntil && !connection.hidden) { noticeUntil = 0; connection.hidden = true; }
  updates.interrupt();
  const fresh = light.confirmedAt !== null && Date.now() >= light.confirmedAt && Date.now() - light.confirmedAt < 4000;
  if (action !== "read" && !fresh && !directCommands) { followUp = action; action = "read"; }
  version += 1; busy = true;
  const id = crypto.randomUUID();
  const current = {id, lightId, until: Date.now() + 8000, version, followUp, target: followUp || (action === "read" ? null : action)};
  operation = current; syncControls();
  try {
    const body = {operation_id: id, action};
    if (!legacyCatalog) body.light_id = lightId;
    const accepted = await request("api/lights", body, 8000);
    if (operation !== current) return;
    if (accepted.operation_id !== id) throw Error("Result identity is unavailable.");
  } catch (error) {
    if (operation !== current) return;
    // 503 on sending: the server stored nothing, so the lamp keeps its state and nothing is resent.
    if (error.status === 503) {
      queue.length = 0; operation = null;
      connection.hidden = false;
      connectionMessage("Home is busy. Tap again.");
      connection.dataset.level = "reconnecting"; noticeUntil = Date.now() + 4000;
    }
    else operationError(error, light);
  } finally { busy = false; syncControls(); }
}
async function checkOperation() {
  if (!operation || busy || !homeReady) return;
  const current = operation; const light = lights.get(current.lightId);
  if (Date.now() >= current.until) {
    finishUnavailable(light, "unknown"); return;
  }
  try {
    const result = await request("api/operations/" + current.id, undefined, 3000);
    if (operation !== current || !light) return;
    if (current.version !== version) {
      finishUnavailable(light, "unknown"); return;
    }
    if (Date.now() >= current.until) {
      finishUnavailable(light, "unknown"); return;
    }
    if (result.operation_id !== current.id) throw Error("Result identity is unavailable.");
    if (result.light_id !== current.lightId && !(legacyCatalog && lights.size === 1 && result.light_id === undefined)) throw Error("Result target is unavailable.");
    if (result.status === "confirmed" && ["on", "off"].includes(result.state)
      && (result.availability === "online" || result.availability === undefined && legacyCatalog && lights.size === 1)) {
      version += 1; operation = null; light.state = result.state; light.confirmedAt = Date.now(); light.needsRefresh = false; light.kept = false;
      light.uncertain = false; light.recoveryBarrier = null;
      syncControls();
      if (current.followUp) await startOperation(current.followUp, current.lightId);
      drain();
    } else if (["unknown", "denied", "not_started", "confirmed"].includes(result.status) || Date.now() >= current.until) {
      const unavailable = result.availability === "unavailable" || ["denied", "not_started"].includes(result.status);
      finishUnavailable(light, unavailable ? "unavailable" : "unknown");
    }
  } catch (error) {
    if (operation !== current) return;
    // A lookup that runs past the deadline means this lamp did not respond, not that the connection is lost.
    if (Date.now() >= current.until) finishUnavailable(light, "unknown"); else operationError(error, light);
  }
}
async function refresh() {
  syncControls();
  if (busy || checking || document.hidden) return;
  if (automaticUpdates && homeReady && !operation) { void updates.tick(); return; }
  checking = true; const started = version;
  try {
    if (Date.now() - lastAccess < 3000) return;
    lastAccess = Date.now();
    const result = await entry.bootstrap(request, "api/access", "api/invite");
    if (started !== version) return;
    show(result); retryAccess.hidden = true;
  } catch (error) {
    if (started !== version) return;
    entry.invalidate(); homeReady = false; connection.hidden = false;
    if (gone(error) || !lights.size) {
      retryAccess.hidden = false;
      clearControls("Home access is unavailable. This page will check again.");
      statusLine.textContent = "Access unavailable. The page will check again.";
    } else suspend();
  } finally { checking = false; enableForms(); }
}
// Result lookups run on their own timer (never overlapping), separate from the access check.
async function pollOperation() {
  if (looking || !operation) return;
  looking = true;
  try { await checkOperation(); } finally { looking = false; }
}
document.addEventListener("visibilitychange", () => {
  homeReady = false; suspend("Loading House Lights…"); lastAccess = 0; refresh();
});
retryAccess.addEventListener("click", () => { lastAccess = 0; refresh(); });
window.addEventListener("house-lights-entry", () => { homeReady = false; clearControls("Loading House Lights…"); lastAccess = 0; enableForms(); refresh(); });
// The 1 s refresh timer alone drifts to 2 s or more, so the faster timer also drives the updates.
function fastTick() {
  void pollOperation();
  if (automaticUpdates && homeReady && !checking && !document.hidden) void updates.tick();
}
refresh(); setInterval(refresh, 1000); setInterval(fastTick, 350); enableForms();
