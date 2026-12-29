"use strict";
/* TrailCrew front end. Plain JavaScript, no build step. */
(() => {
  const $ = (id) => document.getElementById(id);
  const STALE_MS = 45000;
  const ICE = { iceServers: [{ urls: "stun:stun.l.google.com:19302" }, { urls: "stun:stun1.l.google.com:19302" }] };

  const store = {
    get(k, d = "") { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };
  const cid = store.get("rc_cid") || (crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2) + Date.now());
  store.set("rc_cid", cid);

  const FIRST_QS = location.search; // the address as first loaded (a Spotify login returns here with ?code=)
  const S = {
    ws: null, you: null, room: null, name: "", members: new Map(), media: [], call: new Set(),
    map: null, markers: new Map(), destMarker: null, pickMode: false, watchId: null, sharing: true,
    lastSent: 0, lastPos: null, wake: null, reconnect: 0, leaving: false, followMe: true,
    local: null, peers: new Map(), muted: false, inCall: false,
    user: null, token: store.get("rc_token"), userWs: null, invite: null,
    route: null, routeLine: null, routeKey: "", routeAt: 0, routeBusy: false, navigating: false, voice: false, spoken: "",
  };

  // ---------- small utils ----------
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const initial = (n) => (n || "?").trim().charAt(0).toUpperCase();
  function haversine(a, b) {
    const R = 6371000, rad = Math.PI / 180;
    const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
    const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(x));
  }
  const fmtDist = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(m < 10000 ? 1 : 0)} km`);
  const ago = (ts) => { const s = Math.round((Date.now() - ts) / 1000); return s < 60 ? `${s}s ago` : `${Math.round(s / 60)} min ago`; };
  const wsUrl = () => `${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`;
  const roomCodeFromUrl = () => (/^\/r\/([A-Za-z0-9]{4,8})$/.exec(location.pathname) || [])[1];

  // ---------- home screen ----------
  $("name").value = store.get("rc_name");
  const urlCode = roomCodeFromUrl();
  if (urlCode) $("code").value = urlCode.toUpperCase();

  function homeMsg(t) { $("homeMsg").textContent = t || ""; }
  function needName() {
    const n = S.user ? S.user.displayName : $("name").value.trim();
    if (!n) { homeMsg("Enter your name first."); $("name").focus(); return null; }
    store.set("rc_name", n); S.name = n; return n;
  }

  $("createBtn").onclick = async () => {
    if (!needName()) return;
    homeMsg("");
    try {
      const r = await fetch("/api/rooms", { method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: $("rideName").value || "Ride" }) });
      const room = await r.json();
      if (!r.ok) throw new Error(room.error || "Could not create the hike");
      enterRide(room.code);
    } catch (e) { homeMsg(e.message); }
  };
  $("joinBtn").onclick = async () => {
    if (!needName()) return;
    const code = $("code").value.trim().toUpperCase();
    if (code.length < 4) return homeMsg("Enter the hike code.");
    homeMsg("");
    try {
      const r = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
      if (!r.ok) throw new Error("No hike with that code. Check it with your friend.");
      enterRide(code);
    } catch (e) { homeMsg(e.message); }
  };

  // ---------- entering / leaving ----------
  function enterRide(code) {
    S.room = { code, name: "Hike", dest: null }; S.ride = true;
    store.set("rc_last", code); store.set("rc_active", code);
    $("home").classList.add("hidden");
    $("ride").classList.remove("hidden");
    history.replaceState(null, "", `/r/${code}`);
    $("rideCode").textContent = code;
    initMap();
    connect();
    startGeolocation();
    requestWake();
  }

  function leaveRide() {
    S.leaving = true; store.set("rc_active", ""); store.set("rc_nav", "");
    if (S.inCall) leaveCall();
    if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify({ t: "leave" }));
    if (S.ws) S.ws.close();
    if (S.watchId != null) navigator.geolocation.clearWatch(S.watchId);
    if (S.wake) S.wake.release().catch(() => {});
    location.href = "/";
  }
  $("leaveBtn").onclick = () => { if (confirm("Leave this hike and stop sharing your location?")) leaveRide(); };

  $("shareBtn").onclick = async () => {
    const url = `${location.origin}/r/${S.room.code}`;
    const text = `Join my hike "${S.room.name}" on TrailCrew. Code: ${S.room.code}`;
    try {
      if (navigator.share) return await navigator.share({ title: "TrailCrew", text, url });
      await navigator.clipboard.writeText(`${text}\n${url}`);
      showStatus("Invite link copied", 2500);
    } catch { /* user cancelled */ }
  };

  // ---------- websocket ----------
  function connect() {
    const ws = new WebSocket(wsUrl());
    S.ws = ws;
    ws.onopen = () => {
      S.reconnect = 0; showStatus("");
      ws.send(JSON.stringify({ t: "join", room: S.room.code, name: S.name, cid, token: S.token || undefined }));
    };
    ws.onmessage = (ev) => { try { onMessage(JSON.parse(ev.data)); } catch (e) { console.error(e); } };
    ws.onclose = () => {
      if (S.leaving) return;
      showStatus("Connection lost. Reconnecting…");
      closeAllPeers();
      if (S.local) { S.local.getTracks().forEach((t) => t.stop()); S.local = null; }
      S.inCall = false; renderCall();
      setTimeout(connect, Math.min(1000 * 2 ** S.reconnect++, 10000));
    };
  }
  const send = (o) => { if (S.ws && S.ws.readyState === 1) S.ws.send(JSON.stringify(o)); };

  function onMessage(m) {
    switch (m.t) {
      case "error": showStatus(m.error); S.leaving = true; store.set("rc_active", ""); setTimeout(() => (location.href = "/"), 2500); break;
      case "state":
        S.you = m.you; S.room = m.room; S.media = m.media; S.call = new Set(m.call);
        S.members = new Map(m.members.map((x) => [x.id, x]));
        $("rideTitle").textContent = S.room.name; renderDest(); renderAll();
        if (m.summary) { showSummary(m.summary); break; }
        if (S.lastPos && S.sharing) { sendPos(S.lastPos, true); applyOwnPos(); }
        break;
      case "ended": showSummary(m.summary); break;
      case "member": S.members.set(m.member.id, m.member); renderAll(); break;
      case "presence": { const x = S.members.get(m.id); if (x) { x.online = m.online; renderAll(); } break; }
      case "left": S.members.delete(m.id); S.call.delete(m.id); closePeer(m.id); renderAll(); break;
      case "pos": { const x = S.members.get(m.id); if (x) { x.pos = m.pos; updateMarker(x); renderRiders(); } break; }
      case "song": { const x = S.members.get(m.id); if (x) { x.song = m.text; renderRiders(); renderCall(); } break; }
      case "dest": S.room.dest = m.dest; renderDest(); break;
      case "media": S.media.push(m.item); renderGallery(); break;
      case "call": S.call = new Set(m.members); syncPeers(); renderCall(); break;
      case "sig": onSignal(m.from, m.data); break;
    }
  }

  // ---------- map ----------
  // Light map by day, dark map at night, judged from the sun's position where the rider is.
  const TILES = {
    day: { url: "https://{s}.tile.opentopomap.org/{z}/{x}/{y}.png", opt: { maxZoom: 17, subdomains: "abc", attribution: "© OpenStreetMap contributors, SRTM | © OpenTopoMap (CC-BY-SA)" } },
    // CARTO's free dark tiles now need an API key, so night uses the same OSM tiles, darkened with CSS (see #map.night in style.css)
    night: { url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png", opt: { maxZoom: 19, attribution: "© OpenStreetMap contributors" } },
  };
  function mapIsDay() {
    const c = S.lastPos || (S.map && S.map.getCenter ? S.map.getCenter() : null) || { lat: 20.59, lng: 78.96 };
    return window.RC_SUN.isDaylight(c.lat, c.lng, new Date());
  }
  function applyMapTheme(force) {
    if (!S.map) return;
    const mode = mapIsDay() ? "day" : "night";
    if (!force && S.tileMode === mode) return;
    if (S.tileLayer) S.map.removeLayer(S.tileLayer);
    S.tileMode = mode; window.__mapMode = mode;
    S.tileLayer = L.tileLayer(TILES[mode].url, TILES[mode].opt).addTo(S.map);
    document.getElementById("map").classList.toggle("night", mode === "night");
  }
  function initMap() {
    if (S.map) return;
    S.map = L.map("map", { zoomControl: false }).setView([20.5937, 78.9629], 5);
    applyMapTheme(true);
    setInterval(() => applyMapTheme(), 5 * 60 * 1000);
    S.map.on("dragstart", () => { S.followMe = false; });
    S.map.on("click", (e) => {
      if (!S.pickMode) return;
      S.pickMode = false;
      send({ t: "dest", dest: { lat: e.latlng.lat, lng: e.latlng.lng, label: "Pinned spot", peak: false } });
      showStatus("Destination set", 2000);
    });
    $("fitBtn").onclick = fitAll;
    $("meBtn").onclick = () => { S.followMe = true; if (S.lastPos) S.map.setView([S.lastPos.lat, S.lastPos.lng], Math.max(S.map.getZoom(), 15)); };
  }

  function pinElement(m, isMe) {
    const wrap = el("div", "rider-pin" + (isMe ? " me" : ""));
    const dot = el("div", "dot", initial(m.name)); dot.style.background = m.color;
    wrap.append(dot, el("div", "tag", m.name));
    return wrap;
  }
  function updateMarker(m) {
    const old = S.markers.get(m.id);
    if (!m.pos) { if (old) { S.map.removeLayer(old); S.markers.delete(m.id); } return; }
    const isMe = m.id === S.you;
    const node = pinElement(m, isMe);
    if (Date.now() - m.pos.ts > STALE_MS) node.classList.add("stale");
    const icon = L.divIcon({ html: node, className: "", iconSize: [0, 0] });
    if (old) { old.setLatLng([m.pos.lat, m.pos.lng]); old.setIcon(icon); }
    else S.markers.set(m.id, L.marker([m.pos.lat, m.pos.lng], { icon, zIndexOffset: isMe ? 1000 : 0 }).addTo(S.map));
    if (isMe && S.followMe) S.map.setView([m.pos.lat, m.pos.lng], Math.max(S.map.getZoom(), 15));
  }
  function renderDestMarker() {
    if (S.destMarker) { S.map.removeLayer(S.destMarker); S.destMarker = null; }
    const d = S.room && S.room.dest;
    if (!d) return;
    const icon = L.divIcon({ html: el("div", "dest-pin", "🏁"), className: "", iconSize: [0, 0] });
    S.destMarker = L.marker([d.lat, d.lng], { icon }).addTo(S.map);
  }
  function fitAll() {
    const pts = [];
    for (const m of S.members.values()) if (m.pos) pts.push([m.pos.lat, m.pos.lng]);
    if (S.room.dest) pts.push([S.room.dest.lat, S.room.dest.lng]);
    if (pts.length) { S.followMe = false; S.map.fitBounds(pts, { padding: [60, 60], maxZoom: 16 }); }
  }

  // ---------- geolocation ----------
  function startGeolocation() {
    if (!navigator.geolocation) return showStatus("This device cannot share location.");
    if (S.watchId != null) return;
    S.watchId = navigator.geolocation.watchPosition((p) => {
      const firstFix = !S.lastPos;
      S.lastPos = { lat: p.coords.latitude, lng: p.coords.longitude, heading: p.coords.heading, speed: p.coords.speed, acc: p.coords.accuracy };
      if (firstFix) { applyMapTheme(); planSync(); }
      if (!S.sharing) return;
      sendPos(S.lastPos);
      applyOwnPos();
      navTick();
    }, (err) => {
      showStatus(err.code === 1 ? "Location permission denied. Allow location for this site to share it." : "Cannot get your location right now.");
    }, { enableHighAccuracy: true, maximumAge: 2000, timeout: 20000 });
  }
  function applyOwnPos() {
    const me = S.members.get(S.you);
    if (me && S.lastPos) { me.pos = { ...S.lastPos, ts: Date.now() }; updateMarker(me); renderRiders(); }
  }
  function sendPos(p, force) {
    const now = Date.now();
    if (!force && now - S.lastSent < 2000) return;
    S.lastSent = now;
    const num = (v, lo, hi) => (typeof v === "number" && isFinite(v) && v >= lo && v <= hi ? v : undefined);
    send({ t: "pos", lat: p.lat, lng: p.lng, heading: num(p.heading, 0, 360), speed: num(p.speed, 0, 200), acc: num(p.acc, 0, 100000) });
  }
  // heartbeat: a rider who is parked still counts as "live"
  setInterval(() => { if (S.sharing && S.lastPos && S.you) { sendPos(S.lastPos, true); applyOwnPos(); } }, 15000);
  $("shareToggle").onchange = (e) => {
    S.sharing = e.target.checked;
    if (!S.sharing) {
      send({ t: "stop-sharing" });
      const me = S.members.get(S.you); if (me) { me.pos = null; updateMarker(me); renderRiders(); }
    } else if (S.lastPos) sendPos(S.lastPos, true);
  };
  async function requestWake() {
    try { if (navigator.wakeLock) S.wake = await navigator.wakeLock.request("screen"); } catch { /* not allowed */ }
  }
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible" && !S.leaving && S.room && !$("ride").classList.contains("hidden")) requestWake(); });

  function showStatus(t, ms) {
    const bar = $("statusBar"); bar.textContent = t || ""; bar.classList.toggle("show", !!t);
    if (t && ms) setTimeout(() => { if (bar.textContent === t) showStatus(""); }, ms);
  }

  // ---------- riders / destination / song ----------
  function renderDest() {
    const d = S.room && S.room.dest;
    $("destLabel").textContent = d ? (d.peak ? "⛰️ " : "") + (d.label || "Pinned spot") : "Not set";
    planSync();
    if (S.map) renderDestMarker();
    routeSync();
  }
  function renderRiders() {
    const list = $("riderList"); list.textContent = "";
    const dest = S.room && S.room.dest;
    const rows = [...S.members.values()].map((m) => ({ m, d: dest && m.pos ? haversine(m.pos, dest) : null }));
    rows.sort((a, b) => (a.d ?? 1e12) - (b.d ?? 1e12));
    for (const { m, d } of rows) {
      const li = el("li", m.online ? "" : "offline");
      const av = el("div", "avatar", initial(m.name)); av.style.background = m.color;
      const info = el("div", "rider-info");
      info.append(el("div", "name", m.name + (m.id === S.you ? " (you)" : "")));
      let sub = !m.online ? "Offline" : !m.pos ? "Not sharing location" : `Updated ${ago(m.pos.ts)}`;
      if (m.pos && m.pos.speed != null && m.online) sub += ` · ${(m.pos.speed * 3.6).toFixed(1)} km/h`;
      info.append(el("div", "sub", sub));
      if (m.song) info.append(el("div", "song", "🎵 " + m.song));
      const dist = el("div", "dist", d != null ? `${fmtDist(d)}\nto go` : "");
      dist.style.whiteSpace = "pre-line";
      li.append(av, info, dist); list.append(li);
    }
  }
  function renderAll() {
    for (const m of S.members.values()) updateMarker(m);
    for (const id of [...S.markers.keys()]) if (!S.members.has(id)) { S.map.removeLayer(S.markers.get(id)); S.markers.delete(id); }
    renderRiders(); renderGallery(); renderCall(); renderDest();
  }
  setInterval(() => { if (S.map) { for (const m of S.members.values()) updateMarker(m); renderRiders(); } }, 10000);

  $("songBtn").onclick = () => { $("songResults").textContent = ""; send({ t: "song", text: $("songInput").value }); showStatus("Now playing updated", 1500); };
  $("songInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { $("songResults").textContent = ""; $("songBtn").click(); } });
  // Song suggestions while typing (Apple's public music search, with cover art). Free text still works.
  let songSeq = 0;
  const searchSongs = debounce(async () => {
    const q = $("songInput").value.trim(), ul = $("songResults"), seq = ++songSeq;
    if (q.length < 2) { ul.textContent = ""; return; }
    try {
      const r = await fetch(`https://itunes.apple.com/search?media=music&entity=song&limit=8&term=${encodeURIComponent(q)}`);
      const d = await r.json(); if (seq !== songSeq) return;
      ul.textContent = "";
      for (const s of d.results || []) {
        const li = el("li", "place"), img = el("img", "song-art"); img.src = s.artworkUrl60 || ""; img.alt = ""; img.loading = "lazy"; img.onerror = () => img.remove();
        const t = el("div", "pl-main"); t.append(el("strong", "", s.trackName), el("span", "", s.artistName + (s.collectionName ? " · " + s.collectionName : "")));
        li.append(img, t);
        li.onclick = () => { $("songInput").value = `${s.trackName} – ${s.artistName}`.slice(0, 80); ul.textContent = ""; $("songBtn").click(); };
        ul.append(li);
      }
    } catch { if (seq === songSeq) $("songResults").textContent = ""; }
  }, 300);
  $("songInput").addEventListener("input", searchSongs);


  // ---------- Spotify: what you are playing shows under your name ----------
  // Log in with Spotify (PKCE, no secret on this site). While you are in a ride the app reads "currently playing"
  // every few seconds and shares it with the group. Needs SPOTIFY_CLIENT_ID on the server; read-only, it never controls playback.
  const SP = { id: "", redirect: location.origin + "/", last: null, timer: null, qs: FIRST_QS };
  const spTok = () => { try { return JSON.parse(localStorage.getItem("rc_spotify") || "null"); } catch { return null; } };
  const spSave = (t) => { try { t ? localStorage.setItem("rc_spotify", JSON.stringify(t)) : localStorage.removeItem("rc_spotify"); } catch { /* private mode */ } };
  const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  async function spTokenCall(params) {
    const r = await fetch("https://accounts.spotify.com/api/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: SP.id, ...params }) });
    const d = await r.json(); if (!r.ok) throw new Error(d.error_description || d.error || "Spotify login failed");
    return d;
  }
  async function spConnect() {
    const verifier = b64u(crypto.getRandomValues(new Uint8Array(48))), state = b64u(crypto.getRandomValues(new Uint8Array(12)));
    const challenge = b64u(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
    sessionStorage.setItem("rc_sp_verifier", verifier); sessionStorage.setItem("rc_sp_state", state);
    location.href = "https://accounts.spotify.com/authorize?" + new URLSearchParams({ client_id: SP.id, response_type: "code", redirect_uri: SP.redirect, scope: "user-read-currently-playing user-read-playback-state", code_challenge_method: "S256", code_challenge: challenge, state });
  }
  async function spFinishLogin() {
    const q = new URLSearchParams(SP.qs);
    if (!q.has("code") && !q.get("error")) return;
    const okState = q.get("state") && q.get("state") === sessionStorage.getItem("rc_sp_state"), code = q.get("code"), verifier = sessionStorage.getItem("rc_sp_verifier");
    if (location.search) history.replaceState(null, "", location.pathname);
    if (!okState || !code || !verifier) return;
    try {
      const d = await spTokenCall({ grant_type: "authorization_code", code, redirect_uri: SP.redirect, code_verifier: verifier });
      spSave({ access: d.access_token, refresh: d.refresh_token, exp: Date.now() + d.expires_in * 1000 - 60000 });
      showStatus("Spotify connected", 2500);
    } catch (e) { showStatus(e.message, 5000); }
  }
  async function spAccess() {
    const t = spTok(); if (!t) return null;
    if (Date.now() < t.exp) return t.access;
    try {
      const d = await spTokenCall({ grant_type: "refresh_token", refresh_token: t.refresh });
      const n = { access: d.access_token, refresh: d.refresh_token || t.refresh, exp: Date.now() + d.expires_in * 1000 - 60000 }; spSave(n); return n.access;
    } catch { spSave(null); spUi(); return null; }
  }
  async function spPoll() {
    if (!spTok() || document.hidden || !S.ws || S.ws.readyState !== 1) return;
    const token = await spAccess(); if (!token) return;
    let text = "";
    try {
      const r = await fetch("https://api.spotify.com/v1/me/player/currently-playing", { headers: { Authorization: "Bearer " + token } });
      if (r.status === 403) { $("spotifyNote").textContent = "Spotify says this account is not on the app's allowed-users list."; return; }
      if (r.status === 401) { spSave(null); spUi(); return; }
      if (r.status === 429) return;
      if (r.status === 200) { const d = await r.json(); if (d && d.is_playing && d.item && d.currently_playing_type === "track") text = `${d.item.name} – ${(d.item.artists || []).map((x) => x.name).join(", ")}`.slice(0, 80); }
      $("spotifyNote").textContent = text ? "Sharing: " + text : "Nothing playing right now";
    } catch { return; }
    if (text !== SP.last) { SP.last = text; send({ t: "song", text }); $("songInput").value = text; }
  }
  function spUi() {
    const on = !!spTok();
    $("spotifyRow").classList.toggle("hidden", !SP.id);
    $("spotifyBtn").textContent = on ? "✓ Spotify connected · Disconnect" : "🟢 Connect Spotify";
    $("spotifyBtn").classList.toggle("on", on);
    if (!on) $("spotifyNote").textContent = SP.id ? "Shows what you play under your name." : "";
    clearInterval(SP.timer); SP.timer = on ? setInterval(spPoll, 8000) : null; if (on) spPoll();
  }
  $("spotifyBtn").onclick = () => { if (spTok()) { spSave(null); SP.last = null; spUi(); } else spConnect(); };
  fetch("/api/config").then((r) => r.json()).then(async (c) => { SP.id = c.spotifyClientId || ""; if (SP.id) await spFinishLogin(); spUi(); }).catch(() => {});

  // destination modal
  const openDest = () => { $("destModal").classList.remove("hidden"); setTimeout(() => $("destQuery").focus(), 50); };
  const closeDest = () => $("destModal").classList.add("hidden");
  $("destBtn").onclick = openDest; $("destClose").onclick = closeDest;
  $("destClear").onclick = () => { send({ t: "dest", dest: null }); closeDest(); };
  $("destPick").onclick = () => { S.pickMode = true; closeDest(); showStatus("Tap the map to set the destination", 4000); };
  // Suggestions appear while typing, ranked around where the rider is (Photon, OpenStreetMap data), with Nominatim as backup.
  function debounce(fn, ms) { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; }
  const hav = (a, b) => { const r = Math.PI / 180, dLa = (b.lat - a.lat) * r, dLo = (b.lng - a.lng) * r, x = Math.sin(dLa / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLo / 2) ** 2; return 12742 * Math.asin(Math.sqrt(x)); };
  const hereNow = () => S.lastPos || (S.map ? S.map.getCenter() : null);
  let placeSeq = 0;
  async function findPlaces(q) {
    const here = hereNow(), bias = here ? `&lat=${here.lat.toFixed(4)}&lon=${here.lng.toFixed(4)}&zoom=11&location_bias_scale=0.6` : "";
    const pickPlaces = (d, peak) => (d.features || []).map((f) => {
      const p = f.properties || {}, [lng, lat] = f.geometry.coordinates;
      const sub = [p.street && (p.housenumber ? p.housenumber + " " : "") + p.street, p.district || p.locality, p.city || p.county, p.state, p.country].filter(Boolean);
      const title = p.name || sub.shift() || q;
      return { title, sub: [...new Set(sub)].join(", "), lat, lng, peak: peak || p.osm_key === "natural" && ["peak", "volcano"].includes(p.osm_value) };
    });
    try {
      const base = `https://photon.komoot.io/api/?lang=en&q=${encodeURIComponent(q)}${bias}`;
      // mountains first (OpenStreetMap peaks), then any other place
      const [pk, all] = await Promise.all([
        fetch(base + "&limit=6&osm_tag=natural:peak").then((r) => (r.ok ? r.json() : { features: [] })).catch(() => ({ features: [] })),
        fetch(base + "&limit=6").then((r) => { if (!r.ok) throw new Error("photon " + r.status); return r.json(); }),
      ]);
      const seen = new Set(), out = [];
      for (const p of [...pickPlaces(pk, true), ...pickPlaces(all, false)]) { const k = p.lat.toFixed(4) + "," + p.lng.toFixed(4); if (!seen.has(k)) { seen.add(k); out.push(p); } }
      return out.slice(0, 9);
    } catch {
      let vb = "";
      if (here) { const dLat = 0.5, dLng = 0.5 / Math.max(0.2, Math.cos(here.lat * Math.PI / 180)); vb = `&viewbox=${here.lng - dLng},${here.lat + dLat},${here.lng + dLng},${here.lat - dLat}`; }
      const r = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=8&q=${encodeURIComponent(q)}${vb}`);
      return (await r.json()).map((p) => { const parts = p.display_name.split(","); return { title: parts[0].trim(), sub: parts.slice(1, 4).join(",").trim(), lat: Number(p.lat), lng: Number(p.lon) }; });
    }
  }
  async function searchPlaces() {
    const q = $("destQuery").value.trim(), ul = $("destResults"), seq = ++placeSeq;
    if (q.length < 2) { ul.textContent = ""; return; }
    if (!ul.children.length) ul.append(el("li", "muted", "Searching…"));
    try {
      let list = await findPlaces(q);
      if (seq !== placeSeq) return;                      // a newer keystroke is already searching
      const here = hereNow();
      if (here) list = list.map((p) => ({ ...p, km: hav(here, p) }));
      ul.textContent = "";
      if (!list.length) ul.append(el("li", "muted", "No places found. Try a nearby landmark or use Pick on map."));
      for (const p of list) {
        const li = el("li", "place"), t = el("div", "pl-main"); t.append(el("strong", "", p.title), el("span", "", p.sub));
        li.append(el("span", "pl-pin", p.peak ? "⛰️" : "📍"), t);
        if (p.km != null) li.append(el("span", "pl-km", p.km < 10 ? p.km.toFixed(1) + " km" : Math.round(p.km) + " km"));
        li.onclick = () => { send({ t: "dest", dest: { lat: p.lat, lng: p.lng, label: [p.title, p.sub.split(",")[0]].filter(Boolean).join(", "), peak: !!p.peak } }); closeDest(); fitAllSoon(); };
        ul.append(li);
      }
    } catch { if (seq !== placeSeq) return; ul.textContent = ""; ul.append(el("li", "muted", "Search failed. Use Pick on map instead.")); }
  }
  const fitAllSoon = () => setTimeout(fitAll, 400);
  $("destSearch").onclick = searchPlaces;
  $("destQuery").addEventListener("keydown", (e) => { if (e.key === "Enter") searchPlaces(); });
  $("destQuery").addEventListener("input", debounce(searchPlaces, 300));

  // ---------- tabs and sheet ----------
  document.querySelectorAll(".tabs button").forEach((b) => (b.onclick = () => {
    document.querySelectorAll(".tabs button").forEach((x) => x.classList.toggle("active", x === b));
    for (const t of ["riders", "media", "call"]) $("tab-" + t).classList.toggle("hidden", t !== b.dataset.tab);
    $("sheet").classList.remove("collapsed");
  }));
  // The handle can be tapped (cycles collapsed / normal / tall) or dragged to any height.
  (function () {
    const h = $("handle"), s = $("sheet");
    let startY = 0, startH = 0, moved = false, drag = false;
    const minH = () => 104, maxH = () => Math.round(window.innerHeight * 0.85);
    h.addEventListener("pointerdown", (e) => {
      drag = true; moved = false; startY = e.clientY; startH = s.getBoundingClientRect().height;
      try { h.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    });
    h.addEventListener("pointermove", (e) => {
      if (!drag) return;
      const dy = startY - e.clientY;
      if (!moved && Math.abs(dy) < 6) return;
      if (!moved) { moved = true; s.style.transition = "none"; s.classList.remove("collapsed", "expanded"); }
      s.style.height = Math.max(minH(), Math.min(maxH(), startH + dy)) + "px";
    });
    const end = () => {
      if (!drag) return; drag = false;
      s.style.transition = "";
      if (moved) { h._justDragged = true; setTimeout(() => (h._justDragged = false), 50); if (S.map) setTimeout(() => S.map.invalidateSize(), 50); }
    };
    h.addEventListener("pointerup", end); h.addEventListener("pointercancel", end);
    h.onclick = () => {
      if (h._justDragged) return;
      if (s.style.height) { s.style.height = ""; s.classList.add("expanded"); return; }
      if (s.classList.contains("collapsed")) s.classList.remove("collapsed");
      else if (s.classList.contains("expanded")) s.classList.remove("expanded");
      else s.classList.add("expanded");
    };
  })();
  $("handle").ondblclick = () => { $("sheet").style.height = ""; $("sheet").classList.toggle("collapsed"); };

  // ---------- media ----------
  const left = (ts) => { const h = (ts - Date.now()) / 3600000; return h <= 0 ? "expired" : h < 1 ? `${Math.max(1, Math.round(h * 60))} min left` : `${Math.round(h)} h left`; };
  function tiles(target, items, withBy) {
    target.textContent = "";
    for (const it of items) {
      const box = el("div", "item");
      if (it.kind === "image") { const i = el("img"); i.src = it.url; i.loading = "lazy"; i.alt = `Photo by ${it.byName}`; box.append(i); }
      else { const v = el("video"); v.src = it.url + "#t=0.1"; v.preload = "metadata"; v.muted = true; v.playsInline = true; box.append(v, el("span", "play", "▶")); }
      const dl = el("a", "tile-dl", "⬇"); dl.href = it.url + "?dl=1"; dl.setAttribute("download", ""); dl.title = "Download"; dl.onclick = (e) => e.stopPropagation();
      box.append(dl, el("div", "by", withBy ? it.byName : left(it.expires)));
      box.onclick = () => openLightbox(it);
      target.append(box);
    }
  }
  function renderGallery() { tiles($("gallery"), [...S.media].reverse(), true); }
  function openLightbox(it) {
    const body = $("lightboxBody"); body.textContent = "";
    if (it.kind === "image") { const i = el("img"); i.src = it.url; body.append(i); }
    else { const v = el("video"); v.src = it.url; v.controls = true; v.autoplay = true; v.playsInline = true; body.append(v); }
    $("lightDl").href = it.url + "?dl=1";
    $("lightMeta").textContent = `${it.byName} · ${left(it.expires)}`;
    $("lightbox").classList.remove("hidden");
  }
  const closeLightbox = () => { $("lightbox").classList.add("hidden"); $("lightboxBody").textContent = ""; };
  $("lightbox").onclick = (e) => { if (e.target === $("lightbox")) closeLightbox(); };
  $("lightClose").onclick = closeLightbox;
  $("fileInput").onchange = async (e) => {
    const files = [...e.target.files]; e.target.value = "";
    const msg = $("uploadMsg");
    for (const [i, f] of files.entries()) {
      msg.style.color = "var(--muted)"; msg.textContent = `Uploading ${i + 1} of ${files.length}…`;
      try {
        const r = await fetch(`/api/rooms/${S.room.code}/media`, { method: "POST", body: f,
          headers: { "Content-Type": f.type || "application/octet-stream", "X-Client-Id": cid, ...(S.token ? { Authorization: "Bearer " + S.token } : {}) } });
        if (!r.ok) throw new Error((await r.json()).error || "Upload failed");
      } catch (err) { msg.style.color = ""; msg.textContent = `${f.name}: ${err.message}`; return; }
    }
    msg.textContent = "";
  };


  // ---------- end-of-ride cards (drawn on a canvas, nothing is uploaded) ----------
  const kmTxt = (m) => (m < 1000 ? `${Math.round(m)} m` : `${(m / 1000).toFixed(m < 100000 ? 1 : 0)} km`);
  const stepsTxt = (n) => (n ? Number(n).toLocaleString("en-IN") : "0");
  const durTxt = (ms) => { const m = Math.round(ms / 60000); return m < 1 ? "< 1 min" : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")} m`; };
  function fitText(ctx, text, maxW, size, weight = "800") {
    for (; size > 28; size -= 4) { ctx.font = `${weight} ${size}px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`; if (ctx.measureText(text).width <= maxW) break; }
    return size;
  }
  function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }
  function drawCard(canvas, sum, rider) {
    const W = 1080, H = 1920, ctx = canvas.getContext("2d");
    const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#0b1220"); g.addColorStop(0.55, "#1b2a55"); g.addColorStop(1, "#3a1d0b");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const glow = ctx.createRadialGradient(W - 100, 120, 10, W - 100, 120, 620); glow.addColorStop(0, "rgba(34,197,94,.55)"); glow.addColorStop(1, "rgba(34,197,94,0)");
    ctx.fillStyle = glow; ctx.fillRect(0, 0, W, H);
    ctx.textBaseline = "alphabetic";
    // header
    ctx.fillStyle = "#fff"; ctx.font = `800 44px ${FONT}`; ctx.fillText("🥾 TrailCrew", 60, 105);
    ctx.fillStyle = "#9db0d8"; ctx.font = `500 36px ${FONT}`; ctx.textAlign = "right";
    ctx.fillText(new Date(sum.startedAt || sum.endedAt).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }), W - 60, 105); ctx.textAlign = "left";
    // title
    const title = rider ? `${rider.name}'s hike` : sum.name;
    ctx.fillStyle = "#fff"; const ts = fitText(ctx, title, W - 120, 92); ctx.fillText(title, 60, 250);
    ctx.fillStyle = rider ? rider.color : "#22c55e"; ctx.font = `700 40px ${FONT}`;
    ctx.fillText(rider ? sum.name : `Group hike · ${sum.riders.length} hiker${sum.riders.length === 1 ? "" : "s"}`, 60, 250 + Math.round(ts * 0.2) + 46);

    // route panel
    const px = 60, py = 400, pw = W - 120, ph = 800;
    roundRect(ctx, px, py, pw, ph, 36); ctx.fillStyle = "rgba(6,12,28,.72)"; ctx.fill();
    ctx.strokeStyle = "rgba(148,163,184,.18)"; ctx.lineWidth = 2; ctx.stroke();
    ctx.save(); roundRect(ctx, px, py, pw, ph, 36); ctx.clip();
    ctx.strokeStyle = "rgba(148,163,184,.08)"; ctx.lineWidth = 2;
    for (let x = px; x < px + pw; x += 80) { ctx.beginPath(); ctx.moveTo(x, py); ctx.lineTo(x, py + ph); ctx.stroke(); }
    for (let y = py; y < py + ph; y += 80) { ctx.beginPath(); ctx.moveTo(px, y); ctx.lineTo(px + pw, y); ctx.stroke(); }
    const trails = (rider ? [rider] : sum.riders).filter((r) => r.trail && r.trail.length > 1);
    const pts = trails.flatMap((r) => r.trail);
    let showDest = false;
    if (sum.dest && pts.length) {
      // draw the flag only when the destination is near the recorded route, otherwise it shrinks the route to a dot
      const la = pts.map((p) => p[0]), ln = pts.map((p) => p[1]);
      const mid = { lat: (Math.min(...la) + Math.max(...la)) / 2, lng: (Math.min(...ln) + Math.max(...ln)) / 2 };
      const spanM = haversine({ lat: Math.min(...la), lng: Math.min(...ln) }, { lat: Math.max(...la), lng: Math.max(...ln) });
      showDest = haversine(mid, sum.dest) <= Math.max(spanM * 1.5, 1000);
    }
    if (showDest) pts.push([sum.dest.lat, sum.dest.lng]);
    if (pts.length > 1) {
      const lats = pts.map((p) => p[0]), lngs = pts.map((p) => p[1]);
      const minLa = Math.min(...lats), maxLa = Math.max(...lats), minLn = Math.min(...lngs), maxLn = Math.max(...lngs);
      const k = Math.cos(((minLa + maxLa) / 2) * Math.PI / 180);
      const spanX = Math.max((maxLn - minLn) * k, 1e-5), spanY = Math.max(maxLa - minLa, 1e-5);
      const s = Math.min((pw - 200) / spanX, (ph - 200) / spanY);
      const ox = px + pw / 2 - ((minLn + maxLn) / 2) * k * s, oy = py + ph / 2 + ((minLa + maxLa) / 2) * s;
      const P = (p) => [ox + p[1] * k * s, oy - p[0] * s];
      ctx.lineJoin = "round"; ctx.lineCap = "round";
      for (const r of trails) {
        ctx.beginPath(); r.trail.forEach((p, i) => { const [x, y] = P(p); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
        ctx.strokeStyle = r.color; ctx.globalAlpha = 0.28; ctx.lineWidth = 26; ctx.stroke();
        ctx.globalAlpha = 1; ctx.lineWidth = 9; ctx.stroke();
        const [sx, sy] = P(r.trail[0]), [ex, ey] = P(r.trail[r.trail.length - 1]);
        ctx.fillStyle = "#22c55e"; ctx.beginPath(); ctx.arc(sx, sy, 15, 0, 7); ctx.fill(); ctx.strokeStyle = "#fff"; ctx.lineWidth = 5; ctx.stroke();
        ctx.fillStyle = r.color; ctx.beginPath(); ctx.arc(ex, ey, 17, 0, 7); ctx.fill(); ctx.stroke();
      }
      if (showDest) { const [dx, dy] = P([sum.dest.lat, sum.dest.lng]); ctx.font = `64px ${FONT}`; ctx.fillStyle = "#fff"; ctx.fillText("🏁", dx - 12, dy + 6); }
    } else {
      ctx.fillStyle = "#6b7ba3"; ctx.font = `600 40px ${FONT}`; ctx.textAlign = "center"; ctx.fillText("No route recorded", px + pw / 2, py + ph / 2); ctx.textAlign = "left";
    }
    ctx.restore();

    // stats
    const longest = sum.riders.reduce((m, r) => Math.max(m, r.dist), 0);
    const stepsAll = sum.riders.reduce((m, r) => Math.max(m, r.steps || 0), 0), nf = (n) => Number(n || 0).toLocaleString("en-IN");
    const rideMs = Math.max(0, (sum.finishedAt || sum.endedAt) - (sum.startedAt || sum.endedAt));
    const cells = rider
      ? [["Distance", kmTxt(rider.dist)], ["Hike time", durTxt(rider.durationMs)], ["Steps (est.)", nf(rider.steps)], ["Avg walking pace", `${rider.avgKmh} km/h`]]
      : [["Distance", kmTxt(longest)], ["Hike time", durTxt(rideMs)], ["Steps (est.)", nf(stepsAll)], ["Photos & videos", String(sum.media)]];
    cells.forEach(([label, value], i) => {
      const x = 60 + (i % 2) * 500, y = 1250 + Math.floor(i / 2) * 150;
      ctx.fillStyle = "#8fa0c4"; ctx.font = `600 32px ${FONT}`; ctx.fillText(label.toUpperCase(), x, y);
      ctx.fillStyle = "#fff"; fitText(ctx, value, 460, 70); ctx.fillText(value, x, y + 72);
    });
    // group leaderboard, or destination line for a single rider
    if (!rider) {
      const rows = sum.riders.slice(0, 5), maxD = Math.max(1, ...rows.map((r) => r.dist));
      rows.forEach((r, i) => {
        const y = 1600 + i * 52;
        ctx.fillStyle = r.color; ctx.beginPath(); ctx.arc(76, y - 10, 14, 0, 7); ctx.fill();
        ctx.fillStyle = "#fff"; ctx.font = `600 34px ${FONT}`; ctx.fillText(r.name.slice(0, 16), 108, y);
        ctx.fillStyle = "rgba(255,255,255,.12)"; roundRect(ctx, 430, y - 28, 380, 20, 10); ctx.fill();
        ctx.fillStyle = r.color; roundRect(ctx, 430, y - 28, Math.max(20, 380 * (r.dist / maxD)), 20, 10); ctx.fill();
        ctx.fillStyle = "#c7d2f0"; ctx.textAlign = "right"; ctx.fillText(kmTxt(r.dist), W - 60, y); ctx.textAlign = "left";
      });
    } else if (sum.dest && sum.dest.label) {
      ctx.fillStyle = "#8fa0c4"; ctx.font = `600 32px ${FONT}`; ctx.fillText("DESTINATION", 60, 1600);
      ctx.fillStyle = "#fff"; fitText(ctx, sum.dest.label, W - 120, 52, "700"); ctx.fillText(sum.dest.label, 60, 1660);
    }
    ctx.fillStyle = "#6b7ba3"; ctx.font = `500 32px ${FONT}`; ctx.textAlign = "center"; ctx.fillText("Hike together. Reach the top as a crew.  ·  TrailCrew", W / 2, 1865); ctx.textAlign = "left";
  }

  let sumPick = 0;
  const cardName = () => (sumPick === 0 ? "group" : S.summary.riders[sumPick - 1].name).replace(/[^\w-]+/g, "_");
  function selectCard(i) {
    sumPick = i;
    [...$("sumChips").children].forEach((b, n) => b.classList.toggle("active", n === i));
    drawCard($("sumCanvas"), S.summary, i === 0 ? null : S.summary.riders[i - 1]);
  }
  function showSummary(sum, fromHistory) {
    if (S.summary && S.summary.endedAt === sum.endedAt && !$("summary").classList.contains("hidden")) return;
    S.summary = sum; S.histView = !!fromHistory;
    $("sumTitle").textContent = fromHistory ? "Past hike 🗺️" : "Hike complete 🏁";
    if (!fromHistory) {
      S.sharing = false;
      if (S.watchId != null) { navigator.geolocation.clearWatch(S.watchId); S.watchId = null; }
      if (S.navigating) stopNav(true, true);
      store.set("rc_nav", "");
    }
    const chips = $("sumChips"); chips.textContent = "";
    const mine = fromHistory ? (S.user && S.user.displayName) : (S.members.get(S.you) || {}).name || S.name;
    const mk = (label, i) => { const b = el("button", "", label); b.onclick = () => selectCard(i); chips.append(b); };
    mk("👥 Group", 0);
    sum.riders.forEach((r, i) => mk(r.name === mine ? `${r.name} (you)` : r.name, i + 1));
    $("summary").classList.remove("hidden");
    const meIdx = sum.riders.findIndex((r) => r.name === mine);
    selectCard(0);
    S.myCardIdx = meIdx >= 0 ? meIdx + 1 : 0;
  }
  const canvasBlob = (canvas) => new Promise((res) => canvas.toBlob(res, "image/png"));
  async function renderBlob(i) {
    const c = document.createElement("canvas"); c.width = 1080; c.height = 1920;
    drawCard(c, S.summary, i === 0 ? null : S.summary.riders[i - 1]);
    return canvasBlob(c);
  }
  function saveBlob(blob, name) {
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  const fileName = (i) => `trailcrew-${i === 0 ? "group" : S.summary.riders[i - 1].name.replace(/[^\w-]+/g, "_")}.png`;
  $("sumDl").onclick = async () => saveBlob(await renderBlob(sumPick), fileName(sumPick));
  $("sumDlBoth").onclick = async () => {
    saveBlob(await renderBlob(0), fileName(0));
    if (S.myCardIdx) setTimeout(async () => saveBlob(await renderBlob(S.myCardIdx), fileName(S.myCardIdx)), 600);
  };
  $("sumShare").onclick = async () => {
    const blob = await renderBlob(sumPick), file = new File([blob], fileName(sumPick), { type: "image/png" });
    try {
      if (navigator.canShare && navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: "My TrailCrew hike" });
      else saveBlob(blob, fileName(sumPick));
    } catch { /* cancelled */ }
  };
  $("sumDone").onclick = () => {
    if (S.histView) { $("summary").classList.add("hidden"); S.summary = null; S.histView = false; return; }
    leaveRide();
  };
  $("finishBtn").onclick = () => {
    if (confirm("Finish the hike for everyone? This creates the hike cards for the whole group.")) send({ t: "finish" });
  };

  // ---------- group voice call (WebRTC mesh, signalling over the websocket) ----------
  $("callBtn").onclick = async () => { if (S.inCall) leaveCall(); else await joinCall(); };
  $("muteBtn").onclick = () => {
    S.muted = !S.muted;
    if (S.local) S.local.getAudioTracks().forEach((t) => (t.enabled = !S.muted));
    $("muteBtn").textContent = S.muted ? "Unmute" : "Mute";
  };
  async function joinCall() {
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return showStatus("Voice calls need HTTPS and a supported browser.", 4000);
    try {
      S.local = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }, video: false });
    } catch { return showStatus("Microphone permission is needed for the call.", 4000); }
    S.inCall = true; S.muted = false;
    send({ t: "call-join" }); renderCall();
  }
  function leaveCall() {
    send({ t: "call-leave" });
    closeAllPeers();
    if (S.local) S.local.getTracks().forEach((t) => t.stop());
    S.local = null; S.inCall = false; renderCall();
  }
  function renderCall() {
    $("callBtn").textContent = S.inCall ? "Leave call" : S.call.size ? `Join call (${S.call.size} talking)` : "Start group call";
    $("callBtn").classList.toggle("primary", !S.inCall);
    $("muteBtn").classList.toggle("hidden", !S.inCall);
    $("muteBtn").textContent = S.muted ? "Unmute" : "Mute";
    const ul = $("callList"); ul.textContent = "";
    for (const id of S.call) {
      const m = S.members.get(id); if (!m) continue;
      const li = el("li"); const av = el("div", "avatar", initial(m.name)); av.style.background = m.color;
      const info = el("div", "rider-info"); info.append(el("div", "name", m.name + (id === S.you ? " (you)" : "")));
      const p = S.peers.get(id);
      info.append(el("div", "sub", id === S.you ? (S.muted ? "Muted" : "Connected") : p ? (p.pc.connectionState === "connected" ? "Connected" : "Connecting…") : "Joining…"));
      li.append(av, info); ul.append(li);
    }
  }
  function syncPeers() {
    if (!S.inCall) return;
    for (const id of S.call) if (id !== S.you && !S.peers.has(id)) createPeer(id);
    for (const id of [...S.peers.keys()]) if (!S.call.has(id)) closePeer(id);
  }
  function createPeer(id) {
    const pc = new RTCPeerConnection(ICE);
    const audio = el("audio"); audio.autoplay = true; audio.playsInline = true; $("audioSink").append(audio);
    const peer = { pc, audio, queue: [], ready: false };
    S.peers.set(id, peer);
    S.local.getTracks().forEach((t) => pc.addTrack(t, S.local));
    pc.onicecandidate = (e) => { if (e.candidate) send({ t: "sig", to: id, data: { cand: e.candidate } }); };
    pc.ontrack = (e) => { audio.srcObject = e.streams[0]; audio.play().catch(() => {}); };
    pc.onconnectionstatechange = renderCall;
    if (S.you < id) { // one side offers, the other answers
      pc.onnegotiationneeded = async () => {
        try { await pc.setLocalDescription(await pc.createOffer()); send({ t: "sig", to: id, data: { sdp: pc.localDescription } }); } catch (e) { console.error(e); }
      };
    }
    return peer;
  }
  async function onSignal(from, data) {
    if (!S.inCall || !data) return;
    const peer = S.peers.get(from) || createPeer(from);
    const pc = peer.pc;
    try {
      if (data.sdp) {
        await pc.setRemoteDescription(data.sdp); peer.ready = true;
        for (const c of peer.queue.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (data.sdp.type === "offer") { await pc.setLocalDescription(await pc.createAnswer()); send({ t: "sig", to: from, data: { sdp: pc.localDescription } }); }
      } else if (data.cand) {
        if (peer.ready) await pc.addIceCandidate(data.cand).catch(() => {}); else peer.queue.push(data.cand);
      }
    } catch (e) { console.error(e); }
  }
  function closePeer(id) {
    const p = S.peers.get(id); if (!p) return;
    p.pc.close(); p.audio.srcObject = null; p.audio.remove(); S.peers.delete(id);
  }
  function closeAllPeers() { for (const id of [...S.peers.keys()]) closePeer(id); }


  // ---------- summit planner: distance, climb, time and steps to the destination ----------
  const HK = window.RC_HIKE;
  S.plan = null; S.planKey = "";
  async function elevations(pts) { // metres above sea level for a list of [lat,lng] (Open-Meteo, free, no key)
    const out = [];
    for (let i = 0; i < pts.length; i += 100) {
      const c = pts.slice(i, i + 100);
      const r = await fetch(`https://api.open-meteo.com/v1/elevation?latitude=${c.map((p) => p[0].toFixed(5)).join(",")}&longitude=${c.map((p) => p[1].toFixed(5)).join(",")}`);
      if (!r.ok) throw new Error("elevation " + r.status);
      out.push(...(await r.json()).elevation);
    }
    return out;
  }
  async function planFor(from, d) {
    let distM, pts = null, approx = false;
    try {
      const r = await fetch(OSRM + `${from.lng},${from.lat};${d.lng},${d.lat}?overview=simplified&geometries=geojson`);
      const j = await r.json();
      if (j.code !== "Ok") throw new Error("no route");
      distM = j.routes[0].distance; pts = j.routes[0].geometry.coordinates.map((c) => [c[1], c[0]]);
    } catch { distM = haversine(from, d) * 1.4; approx = true; } // no walking route found: straight line x 1.4
    let ascent = 0, descent = 0, summit = null, start = null;
    try {
      let sample = [[from.lat, from.lng], [d.lat, d.lng]];
      if (pts && pts.length > 2) { const n = Math.min(60, pts.length); sample = Array.from({ length: n }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (n - 1))]); }
      const el_ = await elevations(sample);
      ({ ascent, descent } = HK.climbs(el_)); start = Math.round(el_[0]); summit = Math.round(el_[el_.length - 1]);
    } catch { approx = true; }
    return { distM, ascent, descent, start, summit, approx, ...HK.estimate(distM, ascent, descent), level: HK.difficulty(distM, ascent) };
  }
  function drawPlan() {
    const box = $("destInfo"), p = S.plan, d = S.room && S.room.dest;
    if (!d) { box.classList.add("hidden"); return; }
    box.classList.remove("hidden"); box.textContent = "";
    if (p === "wait") { box.append(el("div", "plan-note", "Turn on location to see the time and distance to this spot.")); return; }
    if (!p) { box.append(el("div", "plan-note", "Working out the route…")); return; }
    if (p === "fail") { box.append(el("div", "plan-note", "Could not plan the route right now.")); return; }
    const cell = (label, value) => { const c = el("div", "plan-c"); c.append(el("span", "label", label), el("strong", "", value)); return c; };
    const g = el("div", "plan-grid");
    g.append(cell("Walking distance", km(p.distM)), cell("Time to reach", HK.fmtDur(p.upMin)), cell("Back down", HK.fmtDur(p.downMin)), cell("Climb", p.ascent ? "+" + p.ascent + " m" : "–"),
      cell(d.peak ? "Summit height" : "Height", p.summit != null ? p.summit.toLocaleString("en-IN") + " m" : "–"), cell("Steps up", "≈ " + p.steps.toLocaleString("en-IN")), cell("Level", p.level), cell("Calories", "≈ " + HK.kcalFor(p.distM, p.ascent, (S.me && S.me.weight) || 65).toLocaleString("en-IN") + " kcal"), cell("Water", "≈ " + HK.waterL(p.upMin) + " L"), cell("Arrive about", new Date(Date.now() + p.upMin * 60000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })));
    box.append(g, el("div", "plan-note", "Estimated from your position with Naismith's rule (5 km/h plus 1 hour per 600 m climbed)." + (p.approx ? " Some data was unavailable, so numbers are rougher." : "") + " Steps are estimated from distance. Calories use your weight from Profile (65 kg if not set)."));
  }
  async function planSync() {
    const d = S.room && S.room.dest;
    if (!d) { S.plan = null; S.planKey = ""; return drawPlan(); }
    const from = S.lastPos;
    if (!from) { S.plan = "wait"; S.planKey = ""; return drawPlan(); }
    const key = d.lat.toFixed(5) + "," + d.lng.toFixed(5);
    if (key === S.planKey) return;
    S.planKey = key; S.plan = null; drawPlan();
    try { const p = await planFor(from, d); if (key !== S.planKey) return; S.plan = p; } catch { if (key !== S.planKey) return; S.plan = "fail"; }
    drawPlan();
  }

  // ---------- route and navigation ----------
  const OSRM = "https://routing.openstreetmap.de/routed-foot/route/v1/foot/";
  const km = (m) => (m >= 1000 ? (m / 1000).toFixed(m >= 10000 ? 0 : 1) + " km" : Math.max(10, Math.round(m / 10) * 10) + " m");
  const mins = (s) => { const m = Math.max(1, Math.round(s / 60)); return m >= 60 ? Math.floor(m / 60) + " h " + (m % 60) + " min" : m + " min"; };
  const MAN = {
    "turn:left": ["⬅", "Turn left"], "turn:right": ["➡", "Turn right"], "turn:sharp left": ["↰", "Turn sharp left"], "turn:sharp right": ["↱", "Turn sharp right"],
    "turn:slight left": ["↖", "Bear left"], "turn:slight right": ["↗", "Bear right"], "turn:straight": ["⬆", "Continue straight"], "turn:uturn": ["↩", "Make a U-turn"],
  };
  function describe(step) {
    const mv = step.maneuver || {}, name = step.name ? " onto " + step.name : "";
    if (mv.type === "arrive") return ["🏁", "Arrive at your destination"];
    if (mv.type === "roundabout" || mv.type === "rotary") return ["⭮", "At the roundabout take exit " + (mv.exit || "") + name];
    if (mv.type === "depart") return ["⬆", "Head out" + (step.name ? " on " + step.name : "")];
    const key = "turn:" + (mv.modifier || "straight");
    const m = MAN[key] || ["⬆", "Continue"];
    const verb = mv.type === "fork" ? m[1].replace("Turn", "Keep").replace("Bear", "Keep") : m[1];
    return [m[0], verb + name];
  }
  // metres from point p to segment a-b (flat-earth approximation, fine at city scale)
  function segDist(p, a, b) {
    const k = Math.cos((p[0] * Math.PI) / 180), X = (q) => [q[1] * k * 111320, q[0] * 110540];
    const P = X(p), A = X(a), B = X(b), dx = B[0] - A[0], dy = B[1] - A[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((P[0] - A[0]) * dx + (P[1] - A[1]) * dy) / l2)) : 0;
    return Math.hypot(P[0] - (A[0] + t * dx), P[1] - (A[1] + t * dy));
  }
  function progress(pos) {
    const r = S.route; let best = Infinity, bi = 0;
    for (let i = 0; i < r.pts.length - 1; i++) { const d = segDist([pos.lat, pos.lng], r.pts[i], r.pts[i + 1]); if (d < best) { best = d; bi = i; } }
    return { off: best, idx: bi, remaining: Math.max(0, r.cum[r.cum.length - 1] - r.cum[bi]) };
  }
  function clearRoute() {
    if (S.routeLine && S.map) S.map.removeLayer(S.routeLine);
    S.routeLine = null; S.route = null; S.routeKey = ""; stopNav(true);
    $("navBar").classList.add("hidden");
  }
  function routeSync() {
    const d = S.room && S.room.dest;
    if (!d) return clearRoute();
    const key = d.lat.toFixed(5) + "," + d.lng.toFixed(5);
    if (key !== S.routeKey) { S.routeKey = key; S.route = null; fetchRoute(true); }
  }
  async function fetchRoute(first) {
    const d = S.room && S.room.dest, p = S.lastPos;
    if (!d || !p || S.routeBusy) { if (d && !p) showStatus("Waiting for your location to plan the route…", 4000); return; }
    S.routeBusy = true; S.routeAt = Date.now();
    const key = S.routeKey;
    try {
      const url = OSRM + p.lng + "," + p.lat + ";" + d.lng + "," + d.lat + "?overview=full&geometries=geojson&steps=true";
      const res = await fetch(url);
      const j = await res.json();
      if (key !== S.routeKey) return;
      if (j.code !== "Ok" || !j.routes || !j.routes[0]) throw new Error(j.code || "no route");
      const rt = j.routes[0];
      const pts = rt.geometry.coordinates.map((c) => [c[1], c[0]]);
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + haversine({ lat: pts[i - 1][0], lng: pts[i - 1][1] }, { lat: pts[i][0], lng: pts[i][1] }));
      const steps = rt.legs.flatMap((l) => l.steps);
      S.route = { pts, cum, steps, dist: rt.distance, dur: rt.duration };
      if (S.routeLine) S.map.removeLayer(S.routeLine);
      S.routeLine = L.polyline(pts, { color: "#16a34a", weight: 6, opacity: 0.9, dashArray: "2 10", lineCap: "round" }).addTo(S.map);
      $("navBar").classList.remove("hidden");
      if (first && !S.navigating) S.map.fitBounds(pts, { padding: [60, 60] });
      navTick(true);
      if (first && store.get("rc_nav") === "1" && !S.navigating) startNav();
    } catch (e) {
      showStatus("Could not get a route right now. The straight-line distance still works.", 5000);
    } finally { S.routeBusy = false; }
  }
  function navTick(force) {
    if (!S.route || !S.lastPos) return;
    const pr = progress(S.lastPos), r = S.route;
    const frac = r.dist ? Math.min(1, pr.remaining / r.cum[r.cum.length - 1]) : 1;
    const dur = S.plan && S.plan.upMin ? S.plan.upMin * 60 * frac : r.dur * frac; // Naismith time (includes the climb) when the planner has it
    $("navEta").textContent = mins(dur) + " · " + km(pr.remaining);
    $("navSub").textContent = "Arrive " + new Date(Date.now() + dur * 1000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) + " · " + (S.room.dest.label || "Destination");
    if (S.navigating) {
      if (pr.remaining < 30) { $("navIcon").textContent = "🏁"; $("navDist").textContent = ""; $("navText").textContent = "You have arrived"; speak("You have arrived"); showStatus("You have arrived! Tap 🏁 at the top to finish the ride and get your ride cards.", 10000); return stopNav(false, true); }
      // next manoeuvre = first step whose start point is still ahead of us on the route
      const covered = r.cum[r.cum.length - 1] - pr.remaining;
      let run = 0, next = r.steps[r.steps.length - 1], toNext = pr.remaining;
      for (let i = 0; i < r.steps.length - 1; i++) { run += r.steps[i].distance; if (run > covered + 1) { next = r.steps[i + 1]; toNext = run - covered; break; } }
      const [icon, text] = describe(next);
      $("navIcon").textContent = icon; $("navDist").textContent = km(toNext); $("navText").textContent = text;
      const tag = text + "|" + (toNext < 120 ? "now" : toNext < 500 ? "soon" : "far");
      if (toNext < 500 && tag !== S.spoken) { S.spoken = tag; speak((toNext < 120 ? "" : "In " + km(toNext) + ", ") + text); }
    }
    if (pr.off > 80 && Date.now() - S.routeAt > 15000 && !S.routeBusy) { showStatus("Off route, finding a new way…", 3000); fetchRoute(false); }
  }
  function speak(t) {
    if (!S.voice || !("speechSynthesis" in window)) return;
    try { speechSynthesis.cancel(); speechSynthesis.speak(new SpeechSynthesisUtterance(t)); } catch { /* unsupported */ }
  }
  function startNav() {
    if (!S.route) return;
    S.navigating = true; S.followMe = true; S.spoken = ""; store.set("rc_nav", "1");
    $("navBanner").classList.remove("hidden"); $("navStart").classList.add("hidden"); $("navStop").classList.remove("hidden");
    $("sheet").style.height = ""; $("sheet").classList.remove("expanded"); $("sheet").classList.add("collapsed");
    if (S.lastPos) S.map.setView([S.lastPos.lat, S.lastPos.lng], 17);
    navTick(true);
  }
  function stopNav(silent, arrived) {
    S.navigating = false; if (!silent || arrived) store.set("rc_nav", "");
    $("navBanner").classList.toggle("hidden", !arrived); $("navStop").classList.add("hidden");
    $("navStart").classList.remove("hidden");
    if (!arrived) try { speechSynthesis.cancel(); } catch { /* unsupported */ }
  }
  $("navStart").onclick = startNav;
  $("navStop").onclick = () => { stopNav(); fitAll(); };
  $("navVoice").onclick = () => { S.voice = !S.voice; $("navVoice").textContent = S.voice ? "🔊" : "🔇"; if (S.voice) speak("Voice directions on"); };


  // ---------- accounts, friends, invites ----------
  const apiFetch = async (path, opts = {}) => {
    const r = await fetch(path, { ...opts, headers: { "Content-Type": "application/json", ...(S.token ? { Authorization: "Bearer " + S.token } : {}), ...(opts.headers || {}) } });
    let data = null; try { data = await r.json(); } catch { /* empty */ }
    if (r.status === 401 && S.token && path !== "/api/login") logout(true);
    if (!r.ok) throw new Error((data && data.error) || "Something went wrong");
    return data;
  };
  function setUser(user, token) {
    S.user = user; S.token = token; store.set("rc_token", token || "");
    const on = !!user;
    $("userChip").classList.toggle("hidden", !on); $("loginBtn").classList.toggle("hidden", on);
    $("friendsCard").classList.toggle("hidden", !on); $("nameField").classList.toggle("hidden", on);
    $("meCard").classList.toggle("hidden", !on); $("guestHero").classList.toggle("hidden", on);
    $("featureGrid").classList.toggle("hidden", on); $("howItWorks").classList.toggle("hidden", on);
    $("inviteBtn").classList.toggle("hidden", !on);
    if (on) { $("userName").textContent = user.displayName; $("userAv").textContent = initial(user.displayName); S.name = user.displayName; store.set("rc_name", user.displayName); connectUserWs(); loadFriends(); loadMyMedia(); loadHistory(); refreshMe(); }
    else { $("mediaCard").classList.add("hidden"); $("historyCard").classList.add("hidden"); if (S.userWs) { S.userWs.close(); S.userWs = null; } }
  }
  $("heroStart").onclick = () => { $("name").focus(); $("name").scrollIntoView({ behavior: "smooth", block: "center" }); };
  $("heroLogin").onclick = () => $("loginBtn").click();
  function logout(expired) {
    setUser(null, "");
    if (expired) homeMsg("Your session expired. Please log in again.");
  }
  $("logoutBtn").onclick = () => logout();

  // ---------- privacy: download my data, delete my account ----------
  $("exportBtn").onclick = async () => {
    $("privMsg").textContent = "";
    try {
      const d = await apiFetch("/api/account/export");
      const url = URL.createObjectURL(new Blob([JSON.stringify(d, null, 2)], { type: "application/json" }));
      const a = document.createElement("a"); a.href = url; a.download = "trailcrew-my-data.json"; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
      $("privMsg").textContent = "Saved as trailcrew-my-data.json.";
    } catch (e) { $("privMsg").textContent = e.message; }
  };
  $("delToggle").onclick = () => { $("delBox").classList.toggle("hidden"); $("delPass").value = ""; $("privMsg").textContent = ""; };
  $("delCancel").onclick = () => { $("delBox").classList.add("hidden"); $("delPass").value = ""; };
  $("delGo").onclick = async () => {
    try {
      await apiFetch("/api/account/delete", { method: "POST", body: JSON.stringify({ password: $("delPass").value }) });
      $("delPass").value = ""; $("delBox").classList.add("hidden");
      store.set("rc_active", ""); store.set("rc_nav", "");
      logout(); $("profile").classList.add("hidden"); homeMsg("Your account and its data were deleted.");
    } catch (e) { $("privMsg").textContent = e.message; }
  };

  let authMode = "login";
  function showAuth(mode) {
    authMode = mode;
    $("authTitle").textContent = mode === "login" ? "Log in" : "Create your account";
    $("authSubmit").textContent = mode === "login" ? "Log in" : "Sign up";
    $("authSwitch").textContent = mode === "login" ? "New here? Create an account" : "Already have an account? Log in";
    $("authPass").autocomplete = mode === "login" ? "current-password" : "new-password";
    $("authMsg").textContent = "";
    $("authModal").classList.remove("hidden"); $("authUser").focus();
  }
  $("loginBtn").onclick = () => showAuth("login");
  $("authSwitch").onclick = () => showAuth(authMode === "login" ? "signup" : "login");
  $("authClose").onclick = () => $("authModal").classList.add("hidden");
  const submitAuth = async () => {
    $("authMsg").textContent = "";
    try {
      const d = await apiFetch(authMode === "login" ? "/api/login" : "/api/signup", { method: "POST", body: JSON.stringify({ username: $("authUser").value, password: $("authPass").value }) });
      $("authPass").value = ""; $("authModal").classList.add("hidden");
      setUser(d.user, d.token);
    } catch (e) { $("authMsg").textContent = e.message; }
  };
  $("authSubmit").onclick = submitAuth;
  $("authPass").addEventListener("keydown", (e) => { if (e.key === "Enter") submitAuth(); });

  function connectUserWs() {
    if (S.userWs || !S.token) return;
    const ws = new WebSocket(wsUrl()); S.userWs = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: "auth", token: S.token }));
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === "friends") { loadFriends(); if (m.from) toast(`${m.from} sent you a friend request`); }
      if (m.t === "invited") toast(`${m.from} invited you to "${m.roomName}"`, m.room);
      if (m.t === "invite-sent") showStatus("Invite sent", 2000);
    };
    ws.onclose = () => { S.userWs = null; if (S.token && !S.leaving) setTimeout(connectUserWs, 4000); };
  }
  function toast(text, room) {
    $("toastText").textContent = text;
    $("toastJoin").classList.toggle("hidden", !room);
    $("toastJoin").onclick = () => { location.href = `/r/${room}?auto=1`; };
    $("toast").classList.remove("hidden");
    clearTimeout(toast.t); toast.t = setTimeout(() => $("toast").classList.add("hidden"), 20000);
  }
  $("toastX").onclick = () => $("toast").classList.add("hidden");

  let friendsCache = { friends: [], incoming: [], outgoing: [] };
  async function loadFriends() {
    if (!S.token) return;
    try { friendsCache = await apiFetch("/api/friends"); } catch { return; }
    renderFriends(); renderInviteList();
  }
  function friendRow(f, buttons) {
    const li = el("li");
    const av0 = el("div", "avatar");
    if (f.look && window.RC_ITEMS) { av0.className = "av av-sm"; av0.innerHTML = window.RC_ITEMS.avatarSvg(f.look); } else av0.textContent = initial(f.displayName);
    li.append(av0);
    const info = el("div", "rider-info");
    const nm = el("div", "name"); if (f.online != null) nm.append(el("span", f.online ? "dot-on" : "dot-off"));
    nm.append(document.createTextNode(f.displayName));
    info.append(nm, el("div", "sub", "@" + f.username + (f.online != null ? (f.online ? " · online" : " · offline") : "")));
    if (!f.avatar) li.firstChild.style.background = "#334155";
    const act = el("div", "friend-actions");
    for (const [label, fn, cls] of buttons) { const b = el("button", cls || "", label); b.onclick = fn; act.append(b); }
    li.append(info, act); return li;
  }
  function renderFriends() {
    const ul = $("friendList"); ul.textContent = "";
    const { friends, incoming, outgoing } = friendsCache;
    $("friendsBadge").textContent = incoming.length; $("friendsBadge").classList.toggle("hidden", !incoming.length);
    for (const f of incoming) ul.append(friendRow(f, [["Accept", () => respond(f.id, true), "primary"], ["Decline", () => respond(f.id, false)]]));
    for (const f of friends) ul.append(friendRow(f, [["Profile", () => openFriendProfile(f.username), "primary"], ["Remove", () => { if (confirm(`Remove ${f.displayName} from your friends?`)) remove(f.id); }]]));
    for (const f of outgoing) {
      const row = friendRow({ ...f, online: null }, [["Cancel", () => remove(f.id)]]);
      row.querySelector(".sub").textContent = "@" + f.username + " · request sent";
      ul.append(row);
    }
    if (!ul.children.length) ul.append(el("li", "hint", "No friends yet. Add someone by their username."));
  }
  const respond = (id, accept) => apiFetch("/api/friends/respond", { method: "POST", body: JSON.stringify({ id, accept }) }).then(loadFriends).catch((e) => ($("friendMsg").textContent = e.message));
  const remove = (id) => apiFetch("/api/friends/remove", { method: "POST", body: JSON.stringify({ id }) }).then(loadFriends).catch((e) => ($("friendMsg").textContent = e.message));
  $("friendAdd").onclick = async () => {
    const u = $("friendName").value.trim(); if (!u) return;
    $("friendMsg").style.color = ""; $("friendMsg").textContent = "";
    try {
      const d = await apiFetch("/api/friends/request", { method: "POST", body: JSON.stringify({ username: u }) });
      $("friendName").value = ""; $("friendMsg").style.color = "var(--ok)"; $("friendMsg").textContent = d.status === "accepted" ? "You are now friends." : "Request sent.";
      loadFriends();
    } catch (e) { $("friendMsg").textContent = e.message; }
  };
  $("friendName").addEventListener("keydown", (e) => { if (e.key === "Enter") $("friendAdd").click(); });

  // ---------- profile and character ----------
  const RC = window.RC_ITEMS;
  $("heroRider").innerHTML = RC.riderSvg(RC.withDefaults(null));
  let prof = null, profSlot = "top", look = null;
  const swatch = (slot, it) => {
    const c = it.p && it.p.c; if (!c) return null;
    const s = el("span", "sw"); s.style.background = c; return s;
  };
  function drawChar() { $("charBox").innerHTML = RC.riderSvg(look); }

  // ---------- profile picture editor ----------
  const BG_CSS = { dawn: "linear-gradient(135deg,#22c55e,#ec4899)", sky: "linear-gradient(135deg,#22d3ee,#2563eb)", dusk: "linear-gradient(135deg,#312e81,#0f172a)" };
  const bgCss = (v) => BG_CSS[v] || v;
  function drawAvatar() { const h = RC.avatarSvg(look); $("avPreview").innerHTML = h; $("profAv").innerHTML = h; }
  let avTimer = null;
  function setAvatar(k, v) {
    let av = { ...look.avatar, [k]: v };
    if (k === "gender") av.hairStyle = RC.AVATAR.hairStyle[v][0];
    look = RC.withDefaults({ ...look, avatar: av }); // swaps in items that do not fit the other gender
    drawChar(); drawAvatar(); renderProfile(); clearTimeout(avTimer); avTimer = setTimeout(saveLook, 600);
  }
  function renderAvatarEditor() {
    const box = $("avEditor"); box.textContent = ""; const av = look.avatar;
    const row = (title) => { const r = el("div", "av-row"); r.append(el("span", "label", title)); const w = el("div", "av-opts"); r.append(w); box.append(r); return w; };
    const swatches = (title, key, list, css) => { const w = row(title); for (const v of list) { const b = el("button", "av-sw" + (av[key] === v ? " on" : "")); b.style.background = css(v); b.setAttribute("aria-label", title + " " + v); b.onclick = () => setAvatar(key, v); w.append(b); } };
    const gd = row("I am a");
    for (const [v, t] of [["boy", "Boy"], ["girl", "Girl"]]) { const b = el("button", "av-pill" + (av.gender === v ? " on" : ""), t); b.onclick = () => setAvatar("gender", v); gd.append(b); }
    swatches("Skin", "skin", RC.AVATAR.skin, (v) => v);
    const hs = row("Hair style");
    for (const v of RC.AVATAR.hairStyle[av.gender]) { const b = el("button", "av-pill" + (av.hairStyle === v ? " on" : ""), v[0].toUpperCase() + v.slice(1)); b.onclick = () => setAvatar("hairStyle", v); hs.append(b); }
    swatches("Hair colour", "hairColor", RC.AVATAR.hairColor, (v) => v);
    swatches("Picture background", "bg", RC.AVATAR.bg, bgCss);
    const wt = row("Weight (kg, for calories)"); const wi = el("input", "av-num"); wi.type = "number"; wi.min = 30; wi.max = 200; wi.value = av.weight || 65; wi.inputMode = "numeric";
    wi.onchange = () => { const v = Math.min(200, Math.max(30, Math.round(Number(wi.value)) || 65)); wi.value = v; setAvatar("weight", v); }; wt.append(wi);
    const sh = row("Sunglasses"); const sb = el("button", "av-pill" + (av.shades ? " on" : ""), av.shades ? "On" : "Off"); sb.onclick = () => setAvatar("shades", !av.shades); sh.append(sb);
    const bd = row("Badge");
    for (const v of RC.AVATAR.badge) { const b = el("button", "av-pill badge" + (av.badge === v ? " on" : ""), v || "None"); b.onclick = () => setAvatar("badge", v); bd.append(b); }
  }
  function renderProfile() {
    if (!prof) return;
    $("profName").textContent = prof.user.displayName;
    $("stRides").textContent = String(prof.rides);
    $("stBest").textContent = prof.best ? kmTxt(prof.best.distM) : "–"; $("stBestSub").textContent = prof.best ? prof.best.name : "longest distance";
    $("stFast").textContent = stepsTxt(prof.steps); $("stKcal").textContent = Number(prof.calories || 0).toLocaleString("en-IN"); $("stFastSub").textContent = "estimated steps";
    const tabs = $("slotTabs"); tabs.textContent = "";
    for (const s of RC.SLOTS) { const b = el("button", s.id === profSlot ? "active" : "", `${s.icon} ${s.label}`); b.onclick = () => { profSlot = s.id; renderProfile(); }; tabs.append(b); }
    const grid = $("itemGrid"); grid.textContent = "";
    const gender = look.avatar.gender;
    for (const it of RC.itemsFor(profSlot, gender)) {
      const need = RC.unlockRide(profSlot, it.id, gender); if (need < 0) continue;
      const open = need <= prof.rides, on = look[profSlot] === it.id;
      const b = el("button", "item" + (on ? " on" : "") + (open ? "" : " locked"));
      const nm = el("div", "nm"); const sw = swatch(profSlot, it); if (sw) nm.append(sw); nm.append(document.createTextNode(it.brand ? `${it.brand} ${it.name}` : it.name));
      b.append(nm, el("div", "st", on ? "Equipped" : open ? (need ? `Unlocked by hike ${need}` : "Starter") : `🔒 Finish hike ${need} to unlock`));
      if (open) b.onclick = () => equip(profSlot, it.id); else b.onclick = () => ($("profMsg").textContent = `Finish ${need - prof.rides} more hike${need - prof.rides === 1 ? "" : "s"} (${prof.minKm} km or more each) to unlock ${it.name}.`);
      grid.append(b);
    }
    drawChar(); drawAvatar(); renderAvatarEditor();
  }
  async function saveLook() {
    try { const d = await apiFetch("/api/profile/look", { method: "POST", body: JSON.stringify({ look }) }); look = d.look; $("profMsg").textContent = ""; drawChar(); }
    catch (e) { $("profMsg").textContent = e.message; }
  }
  function equip(slot, id) { look = { ...look, [slot]: id }; $("profMsg").textContent = ""; renderProfile(); saveLook(); }
  // ---------- a friend's profile page ----------
  async function openFriendProfile(username) {
    const box = $("friendProf"); box.classList.remove("hidden"); $("fpMsg").textContent = "Loading…";
    $("fpRecent").textContent = "";
    try {
      const d = await apiFetch(`/api/users/${encodeURIComponent(username)}/profile`);
      $("fpMsg").textContent = ""; $("fpTitle").textContent = d.self ? "My page" : d.user.displayName;
      $("fpChar").innerHTML = RC.riderSvg(RC.withDefaults(d.look)); $("fpAv").innerHTML = RC.avatarSvg(d.look);
      $("fpName").textContent = d.user.displayName; $("fpUser").textContent = "@" + d.user.username;
      $("fpRides").textContent = String(d.rides); $("fpFriends").textContent = String(d.friends); $("fpItems").textContent = `${d.items.have}/${d.items.total}`;
      $("fpBest").textContent = d.best ? kmTxt(d.best.distM) : "–"; $("fpFast").textContent = stepsTxt(d.steps); $("fpKcal").textContent = Number(d.calories || 0).toLocaleString("en-IN");
      const g = $("fpRecent");
      if (!d.recent.length) g.append(el("p", "hint", `No hikes of ${d.minKm} km or more yet.`));
      for (const r of d.recent) {
        const c = el("div", "fp-card");
        c.append(el("strong", "", r.name), el("span", "fp-km", kmTxt(r.distM)), el("span", "", `${rideDate(r.endedAt)} · ${durTxt(r.durationMs)}`), el("span", "", `${Number(r.steps || 0).toLocaleString("en-IN")} steps · avg ${r.avgKmh} km/h`), el("span", "", `${r.riders} hiker${r.riders === 1 ? "" : "s"}`));
        g.append(c);
      }
    } catch (e) { $("fpMsg").textContent = e.message; }
  }
  $("fpClose").onclick = () => $("friendProf").classList.add("hidden");
  async function openProfile() {
    $("profile").classList.remove("hidden"); $("profMsg").textContent = "";
    try { prof = await apiFetch("/api/profile"); look = RC.withDefaults(prof.look); renderProfile(); markSeen(prof.rides); }
    catch (e) { $("profMsg").textContent = e.message; }
  }
  $("profileBtn").onclick = openProfile;
  $("profClose").onclick = () => { $("profile").classList.add("hidden"); refreshMe(); };
  const seenKey = () => "rc_seen_rides_" + (S.user ? S.user.id : "");
  const markSeen = (n) => store.set(seenKey(), String(n));
  function renderMe(d) {
    const lk = RC.withDefaults(d.look); S.me = { weight: lk.avatar.weight };
    $("meChar").innerHTML = RC.riderSvg(lk);
    $("meAv").innerHTML = RC.avatarSvg(lk); $("userAv").innerHTML = RC.avatarSvg(lk); $("userAv").classList.add("has-av");
    $("meName").textContent = d.user.displayName;
    $("meRides").textContent = String(d.rides);
    $("meBest").textContent = d.best ? kmTxt(d.best.distM) : "–";
    $("meFast").textContent = stepsTxt(d.steps); $("meKcal").textContent = Number(d.calories || 0).toLocaleString("en-IN");
    const UL = RC.unlocks(lk.avatar.gender), total = UL.length, got = Math.min(d.rides, total);
    $("meUnlockCount").textContent = `${got} / ${total} unlocked`;
    $("meBar").style.width = `${Math.round((got / total) * 100)}%`;
    const next = UL[got];
    $("meUnlockTxt").textContent = next ? `Finish your next hike to unlock: ${RC.find(next[0], next[1]).name}` : "Everything unlocked. Happy trails!";
  }
  async function refreshMe() { // draws the home card, and tells the rider when a finished ride unlocked something
    try {
      const d = await apiFetch("/api/profile"); renderMe(d);
      const seen = store.get(seenKey());
      if (seen === "") { markSeen(d.rides); return; }
      const UL2 = RC.unlocks(RC.withDefaults(d.look).avatar.gender);
      const before = Math.min(Number(seen) || 0, UL2.length), now = Math.min(d.rides, UL2.length);
      if (now > before) {
        const names = UL2.slice(before, now).map(([s, id]) => RC.find(s, id).name);
        toast(`🎉 New item unlocked: ${names.join(", ")}. Tap Customise to wear it.`);
        markSeen(d.rides);
      }
    } catch { /* ignore */ }
  }
  $("meChar").onclick = openProfile;
  $("meChar").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") openProfile(); });

  // ---------- hike history ----------
  const rideDate = (ms) => new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  async function loadHistory() {
    if (!S.token) return;
    try {
      const d = await apiFetch("/api/rides");
      $("historyCard").classList.toggle("hidden", !d.rides.length);
      const ul = $("rideHistory"); ul.textContent = ""; ul.classList.add("hist");
      for (const r of d.rides) {
        const li = el("li");
        li.append(el("div", "avatar", "🥾"));
        const info = el("div", "rider-info");
        info.append(el("div", "name", r.name), el("div", "sub", `${rideDate(r.startedAt || r.endedAt)} · ${r.riders.length ? r.riders.join(", ") : "no tracked hikers"}`));
        li.append(info, el("div", "meta", r.distM ? `${kmTxt(r.distM)}` : "no route"));
        li.firstChild.style.background = "#334155";
        li.onclick = async () => {
          try { const x = await apiFetch("/api/rides/" + r.id); showSummary(x.ride.summary, true); }
          catch (e) { homeMsg(e.message); }
        };
        ul.append(li);
      }
    } catch { /* ignore */ }
  }

  async function loadMyMedia() {
    try {
      const d = await apiFetch("/api/my-media");
      $("mediaCard").classList.toggle("hidden", !d.items.length);
      tiles($("myMedia"), d.items.reverse(), false);
    } catch { /* ignore */ }
  }

  function renderInviteList() {
    const ul = $("inviteList"); if (!ul) return; ul.textContent = "";
    for (const f of friendsCache.friends) {
      ul.append(friendRow(f, [["Invite", () => { if (S.userWs && S.userWs.readyState === 1 && S.room) S.userWs.send(JSON.stringify({ t: "invite", to: f.userId, room: S.room.code })); }, "primary"]]));
    }
    if (!ul.children.length) ul.append(el("li", "hint", "Add friends from the home screen first."));
  }
  $("inviteBtn").onclick = () => { loadFriends(); $("inviteModal").classList.remove("hidden"); };
  $("inviteClose").onclick = () => $("inviteModal").classList.add("hidden");

  setInterval(() => { if (S.token && !document.hidden) loadFriends(); }, 30000);

  // restore the session on load; an invite from a friend (?auto=1) joins straight away
  const autoJoin = urlCode && new URLSearchParams(location.search).get("auto") === "1";
  const maybeAutoJoin = () => { if (autoJoin && ($("name").value.trim() || S.user)) $("joinBtn").click(); };
  // Only a real "not logged in" answer (401) signs you out. A slow server waking up, or no signal, keeps your login and retries.
  function restoreSession(attempt = 0) {
    apiFetch("/api/me").then((d) => {
      if (d.token) store.set("rc_token", S.token = d.token);   // every visit renews the 30 days
      setUser(d.user, S.token); maybeAutoJoin();
    }).catch(() => {
      if (!S.token) return;                                      // 401: apiFetch already logged out
      if (attempt === 0) homeMsg("Reconnecting…");
      if (attempt < 8) setTimeout(() => restoreSession(attempt + 1), Math.min(2000 * (attempt + 1), 10000));
      else homeMsg("Cannot reach TrailCrew right now. Reopen the app in a moment; you are still logged in.");
    });
  }
  if (S.token) restoreSession(); else maybeAutoJoin();


  // ---------- staying in the ride while you switch apps ----------
  // A phone may unload the page while another app is in front. The ride is remembered, so coming back
  // reconnects and rejoins as the same rider. Only "Leave ride" (or an invalid ride) forgets it.
  document.addEventListener("visibilitychange", () => {
    if (document.hidden || !S.room || S.leaving || !S.ride) return;
    if (!S.ws || S.ws.readyState > 1) { S.reconnect = 0; connect(); }
    requestWake();
    if (S.lastPos && S.sharing) sendPos(S.lastPos, true);
    if (S.userWs === null && S.token) connectUserWs();
  });
  window.addEventListener("online", () => { if (S.ride && (!S.ws || S.ws.readyState > 1)) { S.reconnect = 0; connect(); } });
  async function resumeRide() {
    const code = store.get("rc_active"), name = store.get("rc_name");
    if (!code || !name || (urlCode && urlCode.toUpperCase() !== code)) return;
    try {
      const r = await fetch(`/api/rooms/${encodeURIComponent(code)}`);
      if (!r.ok) { store.set("rc_active", ""); store.set("rc_nav", ""); return; }
      S.name = name; enterRide(code);
    } catch { /* offline: stay on the home screen, the ride is still remembered */ }
  }
  resumeRide();

  // ---------- boot ----------
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
  if (urlCode && store.get("rc_name")) { /* invite link: name saved from before, just press Join */ }
})();
