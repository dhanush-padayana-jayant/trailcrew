"use strict";
/**
 * TrailCrew server. Zero dependencies: only Node.js built-ins (>= 18).
 *  - HTTP: static files, room API, media upload/download (with Range support for video)
 *  - WebSocket (RFC 6455, implemented below): live positions, destination, now-playing,
 *    and signalling for WebRTC group voice calls
 * Rides are in memory. Accounts, friends and shared photos/videos go through store.js
 * (local files by default, Supabase when configured). Shared media is deleted 24 hours after upload.
 */
const http = require("http");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { createStore, MEDIA_TTL_MS } = require("./store");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, "uploads");
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, "data");
const store = createStore({ dataDir: DATA_DIR, uploadDir: UPLOAD_DIR });
/** Login tokens must stay valid across restarts (Render sleeps and restarts often), so the signing key is stable:
 *  SESSION_SECRET if set, else derived from the Supabase service key, else saved next to the data, else random. */
function loadSessionSecret() {
  if (process.env.SESSION_SECRET) return { key: process.env.SESSION_SECRET, from: "env" };
  if (process.env.SUPABASE_SERVICE_KEY) return { key: crypto.createHmac("sha256", process.env.SUPABASE_SERVICE_KEY).update("trailcrew-session-v1").digest("hex"), from: "supabase" };
  const f = path.join(DATA_DIR, "session-secret");
  try { const k = fs.readFileSync(f, "utf8").trim(); if (k.length >= 32) return { key: k, from: "file" }; } catch { /* first run */ }
  const key = crypto.randomBytes(32).toString("hex");
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(f, key, { mode: 0o600 }); return { key, from: "file" }; } catch { return { key, from: "random" }; }
}
const SESSION = loadSessionSecret(), SESSION_SECRET = SESSION.key;
const SESSION_MS = 30 * 24 * 3600 * 1000;
/** A ride only counts (profile, unlocks, history) for a rider who covered at least this far. */
const MIN_KM_ENV = process.env.MIN_HIKE_KM !== undefined && process.env.MIN_HIKE_KM !== "" ? process.env.MIN_HIKE_KM : process.env.MIN_RIDE_KM;
const MIN_RIDE_M = (MIN_KM_ENV !== undefined && MIN_KM_ENV !== "" ? Number(MIN_KM_ENV) : 1) * 1000;
/** Steps are estimated from the distance walked (a typical hiking stride). */
const STRIDE_M = 0.75;
const kcalOf = (distM, look) => Math.round(ITEMS.cleanAvatar(look && look.avatar).weight * 0.75 * (distM / 1000)); // rough: 0.75 kcal per kg per km walked
const stepsFor = (distM) => Math.round(distM / STRIDE_M);
const MB = 1024 * 1024;
const LIMITS = {
  rooms: 300, members: 12, mediaPerRoom: Number(process.env.MAX_MEDIA_PER_ROOM) || 400,
  uploadBytes: (Number(process.env.MAX_UPLOAD_MB) || 150) * MB, concurrentUploads: 3,
  wsPayload: 64 * 1024, msgsPerSec: 25, roomIdleMs: 12 * 3600 * 1000,
  offlineKeepMs: 3 * 3600 * 1000,
};
const COLORS = ["#ef4444", "#3b82f6", "#10b981", "#f59e0b", "#8b5cf6", "#ec4899",
  "#14b8a6", "#f97316", "#6366f1", "#84cc16", "#06b6d4", "#e11d48"];
const MEDIA_TYPES = {
  "image/jpeg": ["jpg", "image"], "image/png": ["png", "image"], "image/webp": ["webp", "image"],
  "image/gif": ["gif", "image"], "image/heic": ["heic", "image"],
  "video/mp4": ["mp4", "video"], "video/webm": ["webm", "video"], "video/quicktime": ["mov", "video"],
};
const MIME = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".json": "application/json", ".png": "image/png",
  ".svg": "image/svg+xml", ".webmanifest": "application/manifest+json", ".ico": "image/x-icon",
  ".jpg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".heic": "image/heic",
  ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime",
};
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/** @type {Map<string, any>} */
const rooms = new Map();

// ---------- helpers ----------
const clean = (s, max) =>
  String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, max);
const isNum = (v, lo, hi) => typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const newCode = () => {
  for (;;) {
    let c = "";
    for (let i = 0; i < 6; i++) c += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
    if (!rooms.has(c)) return c;
  }
};
const validDest = (d) =>
  d && isNum(d.lat, -90, 90) && isNum(d.lng, -180, 180)
    ? { lat: d.lat, lng: d.lng, label: clean(d.label, 120), peak: d.peak === true } : null;

// ---------- ride statistics (for the end-of-ride cards) ----------
function distM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLng = (b.lng - a.lng) * rad;
  const x = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(x));
}
/** Folds one GPS fix into a rider's running stats. Ignores poor fixes, GPS jitter and impossible jumps. */
const MOVING_MS = 0.5; // m/s (1.8 km/h): slower readings are treated as standing still
function trackPos(m, p) {
  if (p.acc != null && p.acc > 100) return;
  const t = m.stat || (m.stat = { dist: 0, first: p.ts, last: p.ts, moving: 0, top: 0, trail: [], lastPt: null, lastTrail: null });
  if (typeof p.speed === "number" && p.speed >= MOVING_MS) t.top = Math.max(t.top, Math.min(p.speed, 12)); // a parked phone still reports ~0.3 m/s
  if (!t.lastPt) { t.lastPt = p; t.lastTrail = p; t.trail.push([p.lat, p.lng]); t.first = p.ts; t.last = p.ts; return; }
  const d = distM(t.lastPt, p), dt = (p.ts - t.lastPt.ts) / 1000;
  if (d < 5 || dt <= 0) return;                 // standing still: keep the old anchor so slow creep still adds up
  if (d / dt > 12) return;                      // faster than 43 km/h on foot: a GPS glitch
  t.dist += d; t.last = p.ts; t.lastPt = p;
  if (d / dt > 0.3) t.moving += dt;
  if (typeof p.speed !== "number" && d / dt >= MOVING_MS) t.top = Math.max(t.top, Math.min(d / dt, 12));
  if (distM(t.lastTrail, p) >= 25) {
    t.trail.push([p.lat, p.lng]); t.lastTrail = p;
    if (t.trail.length > 3000) t.trail = t.trail.filter((_, i) => i % 2 === 0);
  }
}
const thin = (pts, n) => (pts.length <= n ? pts : Array.from({ length: n }, (_, i) => pts[Math.round((i * (pts.length - 1)) / (n - 1))]));
function riderSummary(m) {
  const t = m.stat;
  if (!t) return { uid: m.uid || null, name: m.name, color: m.color, dist: 0, durationMs: 0, movingMs: 0, topKmh: 0, avgKmh: 0, steps: 0, trail: [] };
  return {
    uid: m.uid || null, name: m.name, color: m.color, dist: Math.round(t.dist), durationMs: t.last - t.first, movingMs: Math.round(t.moving * 1000),
    topKmh: t.dist >= 100 ? Math.round(t.top * 3.6) : 0, avgKmh: t.moving > 0 ? Math.round((t.dist / t.moving) * 36) / 10 : 0, steps: stepsFor(t.dist),
    trail: thin(t.trail, 160).map(([a, b]) => [Math.round(a * 1e5) / 1e5, Math.round(b * 1e5) / 1e5]),
  };
}
function buildSummary(room) {
  const riders = [...room.gone, ...[...room.members.values()].map(riderSummary)].filter((r) => r.trail.length || r.dist);
  const all = riders.length ? riders : [...room.members.values()].map(riderSummary);
  const starts = [...room.members.values(), ...room.goneRaw].filter((m) => m.stat).map((m) => m.stat.first);
  const ends = [...room.members.values(), ...room.goneRaw].filter((m) => m.stat).map((m) => m.stat.last);
  all.sort((a, b) => b.dist - a.dist);
  // keep each logged-in rider's own numbers for their profile; the uid itself is never sent to clients
  room.statsByUid = {};
  for (const r of all) if (r.uid && !room.statsByUid[r.uid]) room.statsByUid[r.uid] = { dist: r.dist, topKmh: r.topKmh, durationMs: r.durationMs, avgKmh: r.avgKmh, steps: r.steps };
  return {
    name: room.name, dest: room.dest, endedAt: Date.now(),
    startedAt: starts.length ? Math.min(...starts) : room.created, finishedAt: ends.length ? Math.max(...ends) : Date.now(),
    riders: all.map(({ uid, ...pub }) => pub),
    media: room.mediaCount || 0,
  };
}

// ---------- hike history (kept for logged-in riders who were in the ride) ----------
const qualifies = (st) => !!st && st.dist >= MIN_RIDE_M;
function saveRideHistory(room) {
  if (!room.uids.size || !room.summary) return;
  const s = room.summary, memberStats = {};
  for (const u of room.uids) {
    const st = room.statsByUid && room.statsByUid[u];
    if (qualifies(st)) memberStats[u] = { name: s.name, endedAt: s.endedAt, ...st };
  }
  const userIds = Object.keys(memberStats);
  if (!userIds.length) return;
  store.saveRide({ id: crypto.randomUUID(), code: room.code, name: s.name, startedAt: s.startedAt, endedAt: s.endedAt, summary: s, userIds, memberStats })
    .catch((e) => console.error("could not save hike history:", e.message));
}
function profileFrom(all) {
  const stats = all.filter(qualifies), rides = stats.length;
  let best = null, fastest = null, steps = 0, distM = 0;
  for (const x of stats) {
    steps += x.steps || stepsFor(x.dist || 0); distM += x.dist || 0;
    if (x.dist > 0 && (!best || x.dist > best.distM)) best = { name: x.name, distM: x.dist, endedAt: x.endedAt };
    if (x.topKmh > 0 && (!fastest || x.topKmh > fastest.kmh)) fastest = { name: x.name, kmh: x.topKmh, endedAt: x.endedAt };
  }
  return { rides, best, fastest, steps, distM };
}
const ITEMS = require("./public/items.js");
const rideListItem = (r) => ({
  id: r.id, name: r.name, startedAt: r.startedAt, endedAt: r.endedAt,
  riders: r.summary.riders.map((x) => x.name),
  distM: r.summary.riders.reduce((m, x) => Math.max(m, x.dist), 0),
  rideMs: Math.max(0, (r.summary.finishedAt || r.endedAt) - (r.summary.startedAt || r.endedAt)),
});

// ---------- accounts ----------
const b64 = (b) => Buffer.from(b).toString("base64url");
function signToken(uid) {
  const body = b64(JSON.stringify({ u: uid, i: Date.now(), e: Date.now() + SESSION_MS }));
  return body + "." + crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
}
function verifyToken(tok) {
  if (typeof tok !== "string") return null;
  const [body, sig] = tok.split(".");
  if (!body || !sig) return null;
  const good = crypto.createHmac("sha256", SESSION_SECRET).update(body).digest("base64url");
  if (sig.length !== good.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good))) return null;
  try { const p = JSON.parse(Buffer.from(body, "base64url").toString()); return p.e > Date.now() ? p.u : null; } catch { return null; }
}
const scryptAsync = (pw, salt) => new Promise((resolve, reject) =>
  crypto.scrypt(pw, salt, 64, (e, k) => (e ? reject(e) : resolve(k.toString("hex"))))); // async: hashing must not freeze the whole server
const hashPw = scryptAsync;
const DUMMY_SALT = crypto.randomBytes(16).toString("hex");
const publicUser = (u) => ({ id: u.id, username: u.username, displayName: u.displayName });
const bearer = (req) => (/^Bearer (.+)$/.exec(req.headers.authorization || "") || [])[1];
async function authedUser(req) {
  const uid = verifyToken(bearer(req));
  return uid ? store.getUserById(uid) : null;
}
// ---------- abuse protection ----------
/** The caller's address (first X-Forwarded-For entry behind Render's proxy). A forged header can dodge the per-address limits,
 *  which is why the per-account lockout and per-account limits below do not depend on it. */
const clientIp = (req) => {
  const xff = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  return (xff || req.socket.remoteAddress || "").slice(0, 64);
};
/** Sliding-window limiter: allow(key) is false once `max` hits happened within `ms`. */
function limiter(max, ms) {
  const hits = new Map();
  const t = setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (!v.some((x) => now - x < ms)) hits.delete(k); }, 60000);
  t.unref();
  return (key) => {
    const now = Date.now(), list = (hits.get(key) || []).filter((x) => now - x < ms);
    list.push(now); hits.set(key, list);
    return list.length <= max;
  };
}
const authLimit = limiter(12, 60 * 1000);          // login + signup attempts per address per minute
const signupLimit = limiter(10, 3600 * 1000);      // new accounts per address per hour
const apiLimit = limiter(300, 60 * 1000);          // all API calls per address per minute
const lookupLimit = limiter(40, 60 * 1000);        // ride-code lookups per address per minute (stops code guessing)
const friendLimit = limiter(30, 3600 * 1000);      // friend requests per account per hour
const deleteLimit = limiter(5, 3600 * 1000);
const socketCount = new Map();                     // address -> open sockets
const MAX_SOCKETS_PER_IP = 30;
// A name that fails to log in 8 times is locked for 15 minutes, whoever is asking, so passwords cannot be guessed at scale.
const failures = new Map();
const LOCK_AFTER = 8, LOCK_MS = 15 * 60 * 1000;
const isLocked = (name) => { const f = failures.get(name); return !!f && f.n >= LOCK_AFTER && Date.now() - f.t < LOCK_MS; };
const noteFailure = (name) => { const f = failures.get(name); const now = Date.now(); failures.set(name, !f || now - f.t > LOCK_MS ? { n: 1, t: now } : { n: f.n + 1, t: now }); };
setInterval(() => { const now = Date.now(); for (const [k, v] of failures) if (now - v.t > LOCK_MS) failures.delete(k); }, 60000).unref();
const COMMON_PASSWORDS = new Set(["password", "password1", "password123", "12345678", "123456789", "1234567890", "qwerty123", "qwertyuiop", "iloveyou", "11111111", "00000000", "abcd1234", "abc12345", "admin123", "welcome1", "letmein1", "dragon123", "monkey123", "football1", "passw0rd", "trailcrew", "trailcrew1", "bikerider", "motorcycle"]);
function weakPassword(pw, username) {
  if (pw.length < 8) return "Password must be at least 8 characters.";
  if (pw.length > 100) return "Password must be at most 100 characters.";
  const low = pw.toLowerCase();
  if (COMMON_PASSWORDS.has(low) || low === username || /^(.)\1+$/.test(pw)) return "That password is too easy to guess. Pick something less common.";
  return "";
}

/** uid -> Set of sockets, for friend invites and friend-list refreshes */
const userSockets = new Map();
function notifyUser(uid, obj) {
  for (const ws of userSockets.get(uid) || []) send(ws, obj);
}

function createRoom(name, dest) {
  if (rooms.size >= LIMITS.rooms) return null;
  const code = newCode();
  const room = {
    code, name: clean(name, 40) || "Hike", dest: validDest(dest), created: Date.now(),
    lastActive: Date.now(), members: new Map(), call: new Set(), gone: [], goneRaw: [], summary: null, mediaCount: 0, uids: new Set(),
  };
  rooms.set(code, room);
  return room;
}

const publicMember = (m) => ({
  id: m.pid, name: m.name, color: m.color, online: !!m.ws, song: m.song, pos: m.pos,
});
const publicRoom = (r) => ({ code: r.code, name: r.name, dest: r.dest });

function send(ws, obj) {
  if (ws && ws.writable && !ws.destroyed) ws.sendText(JSON.stringify(obj));
}
function broadcast(room, obj, exceptPid) {
  const data = JSON.stringify(obj);
  for (const m of room.members.values()) {
    if (m.ws && m.pid !== exceptPid && m.ws.writable) m.ws.sendText(data);
  }
}

function removeFromCall(room, pid) {
  if (room.call.delete(pid)) broadcast(room, { t: "call", members: [...room.call] });
}

function dropRoom(room) {
  rooms.delete(room.code);
  for (const m of room.members.values()) if (m.ws) m.ws.end();
}

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    for (const [cid, m] of room.members) {
      if (!m.ws && now - m.lastSeen > LIMITS.offlineKeepMs) {
        room.members.delete(cid);
        broadcast(room, { t: "left", id: m.pid });
      }
    }
    const anyone = [...room.members.values()].some((m) => m.ws);
    if (!anyone && now - room.lastActive > LIMITS.roomIdleMs) dropRoom(room);
  }
}, 60 * 1000).unref();

// shared photos and videos expire MEDIA_TTL_MS (24 h) after upload
const sweep = () => store.sweepMedia().catch((e) => console.error("media sweep failed:", e.message));
setInterval(sweep, 10 * 60 * 1000).unref();

// ---------- WebSocket (RFC 6455, minimal) ----------
function acceptUpgrade(req, socket) {
  const key = req.headers["sec-websocket-key"];
  if (!key || (req.headers.upgrade || "").toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
    return null;
  }
  const accept = crypto.createHash("sha1")
    .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").digest("base64");
  socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
    `Sec-WebSocket-Accept: ${accept}\r\n\r\n`);
  socket.setNoDelay(true);
  socket.sendText = (str) => socket.write(encodeFrame(0x1, Buffer.from(str)));
  return socket;
}

function encodeFrame(opcode, payload) {
  const len = payload.length;
  let header;
  if (len < 126) header = Buffer.from([0x80 | opcode, len]);
  else if (len < 65536) { header = Buffer.alloc(4); header[0] = 0x80 | opcode; header[1] = 126; header.writeUInt16BE(len, 2); }
  else { header = Buffer.alloc(10); header[0] = 0x80 | opcode; header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2); }
  return Buffer.concat([header, payload]);
}

/** Parses client frames from a socket and calls onMessage(text). Handles fragmentation, ping, close. */
function frameReader(socket, onMessage) {
  let buf = Buffer.alloc(0);
  let fragments = [];
  let fragLen = 0;
  socket.on("data", (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(LIMITS.wsPayload)) return socket.destroy();
        len = Number(big); off = 10;
      }
      if (!masked || len > LIMITS.wsPayload) return socket.destroy(); // clients must mask
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
      buf = buf.subarray(off + 4 + len);
      if (opcode === 0x8) { socket.end(encodeFrame(0x8, Buffer.alloc(0))); return; }
      if (opcode === 0x9) { socket.write(encodeFrame(0xa, data)); continue; }
      if (opcode === 0xa) continue;
      if (opcode === 0x1 || opcode === 0x0 || opcode === 0x2) {
        fragLen += data.length;
        if (fragLen > LIMITS.wsPayload) return socket.destroy();
        fragments.push(data);
        if (fin) {
          const msg = Buffer.concat(fragments).toString("utf8");
          fragments = []; fragLen = 0;
          onMessage(msg);
        }
      }
    }
  });
}

const mediaItem = (m, room) => ({
  id: m.id, by: m.byPid || null, byName: m.uploaderName, kind: m.kind, ts: m.createdAt,
  url: `/media/${room}/${m.id}.${m.ext}`, expires: m.createdAt + MEDIA_TTL_MS,
});

function handleSocket(socket) {
  let room = null;
  let me = null;
  let uid = null;
  let joining = false;
  let tokens = LIMITS.msgsPerSec;
  const refill = setInterval(() => { tokens = LIMITS.msgsPerSec; }, 1000);
  const pinger = setInterval(() => {
    if (socket.writable) socket.write(encodeFrame(0x9, Buffer.alloc(0)));
  }, 25000);

  frameReader(socket, (text) => {
    if (--tokens < 0) return;
    let msg;
    try { msg = JSON.parse(text); } catch { return; }
    if (!msg || typeof msg.t !== "string") return;

    if (msg.t === "auth") {
      const u = verifyToken(msg.token);
      if (!u || uid) return;
      uid = u;
      if (!userSockets.has(uid)) userSockets.set(uid, new Set());
      userSockets.get(uid).add(socket);
      return;
    }
    if (msg.t === "invite") {
      if (!uid) return;
      const r = rooms.get(clean(msg.room, 8).toUpperCase());
      const to = clean(msg.to, 64);
      if (!r || !to) return;
      Promise.all([store.getFriendship(uid, to), store.getUserById(uid)]).then(([f, from]) => {
        if (f && f.status === "accepted" && from) {
          notifyUser(to, { t: "invited", from: from.displayName, room: r.code, roomName: r.name });
          send(socket, { t: "invite-sent", to });
        }
      }).catch(() => {});
      return;
    }
    if (msg.t === "join") {
      if (me || joining) return;
      const r = rooms.get(clean(msg.room, 8).toUpperCase());
      const cid = clean(msg.cid, 64);
      const name = clean(msg.name, 24);
      if (!r || !cid || !name) { send(socket, { t: "error", error: "Room not found or name missing" }); return socket.end(); }
      let m = r.members.get(cid);
      if (!m) {
        if (r.members.size >= LIMITS.members) { send(socket, { t: "error", error: "Room is full" }); return socket.end(); }
        m = { cid, pid: crypto.randomBytes(5).toString("hex"), name, song: "", pos: null,
          color: COLORS[r.members.size % COLORS.length], ws: null, lastSeen: Date.now() };
        r.members.set(cid, m);
      } else {
        m.name = name;
        if (m.ws && m.ws !== socket) m.ws.end(); // newer connection replaces the old one
      }
      m.ws = socket; m.lastSeen = Date.now();
      const tokenUid = verifyToken(msg.token);
      if (tokenUid) { m.uid = tokenUid; r.uids.add(tokenUid); }
      room = r; me = m; r.lastActive = Date.now(); joining = true;
      store.listMedia({ room: r.code }).catch(() => []).then((items) => {
        joining = false;
        send(socket, {
          t: "state", you: m.pid, room: publicRoom(r),
          members: [...r.members.values()].map(publicMember),
          media: items.map((x) => mediaItem(x, r.code)), call: [...r.call], summary: r.summary,
        });
        broadcast(r, { t: "member", member: publicMember(m) }, m.pid);
      });
      return;
    }
    if (!room || !me) return;
    room.lastActive = Date.now(); me.lastSeen = Date.now();

    switch (msg.t) {
      case "pos":
        if (!isNum(msg.lat, -90, 90) || !isNum(msg.lng, -180, 180)) return;
        me.pos = {
          lat: msg.lat, lng: msg.lng, ts: Date.now(),
          heading: isNum(msg.heading, 0, 360) ? msg.heading : null,
          speed: isNum(msg.speed, 0, 200) ? msg.speed : null,
          acc: isNum(msg.acc, 0, 100000) ? msg.acc : null,
        };
        if (room.summary) break;                 // the ride is over: stats are frozen
        trackPos(me, me.pos);
        broadcast(room, { t: "pos", id: me.pid, pos: me.pos }, me.pid);
        break;
      case "finish":
        if (!room.summary) {
          room.summary = buildSummary(room);
          saveRideHistory(room);
          for (const m of room.members.values()) m.pos = null;
          broadcast(room, { t: "ended", summary: room.summary });
        }
        break;
      case "song":
        me.song = clean(msg.text, 80);
        broadcast(room, { t: "song", id: me.pid, text: me.song });
        break;
      case "dest": {
        const d = msg.dest === null ? null : validDest(msg.dest);
        if (msg.dest !== null && !d) return;
        room.dest = d;
        broadcast(room, { t: "dest", dest: d, by: me.pid });
        break;
      }
      case "stop-sharing":
        me.pos = null;
        broadcast(room, { t: "pos", id: me.pid, pos: null });
        break;
      case "call-join":
        room.call.add(me.pid);
        broadcast(room, { t: "call", members: [...room.call] });
        break;
      case "call-leave":
        removeFromCall(room, me.pid);
        break;
      case "sig": {
        if (!room.call.has(me.pid) || JSON.stringify(msg.data || "").length > 16000) return;
        const target = [...room.members.values()].find((m) => m.pid === msg.to);
        if (target && target.ws && room.call.has(target.pid)) send(target.ws, { t: "sig", from: me.pid, data: msg.data });
        break;
      }
      case "leave":
        if (me.stat && !room.summary) { room.gone.push(riderSummary(me)); room.goneRaw.push({ stat: me.stat }); }
        room.members.delete(me.cid);
        removeFromCall(room, me.pid);
        broadcast(room, { t: "left", id: me.pid });
        me.ws = null; me = null;
        socket.end();
        break;
    }
  });

  const close = () => {
    clearInterval(refill); clearInterval(pinger);
    if (uid && userSockets.has(uid)) { userSockets.get(uid).delete(socket); if (!userSockets.get(uid).size) userSockets.delete(uid); }
    if (room && me && me.ws === socket) {
      me.ws = null; me.lastSeen = Date.now();
      removeFromCall(room, me.pid);
      broadcast(room, { t: "presence", id: me.pid, online: false });
    }
  };
  socket.on("close", close);
  socket.on("error", () => socket.destroy());
}

// ---------- HTTP ----------
function json(res, status, obj) {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(obj));
}
function readJson(req, max = 4096) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on("data", (c) => { size += c.length; if (size > max) { reject(new Error("too large")); req.destroy(); } else parts.push(c); });
    req.on("end", () => { try { resolve(JSON.parse(Buffer.concat(parts).toString() || "{}")); } catch (e) { reject(e); } });
    req.on("error", reject);
  });
}

function serveFile(req, res, file, { cacheSeconds = 0 } = {}) {
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end("Not found"); }
    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    const headers = { "Content-Type": type, "Accept-Ranges": "bytes", "X-Content-Type-Options": "nosniff",
      "Cache-Control": cacheSeconds ? `public, max-age=${cacheSeconds}` : "no-cache" };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : st.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : st.size - 1;
      start = Math.max(0, start); end = Math.min(end, st.size - 1);
      if (start > end) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
      return fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    fs.createReadStream(file).pipe(res);
  });
}

async function handleUpload(req, res, room) {
  const cid = clean(req.headers["x-client-id"], 64);
  const member = room.members.get(cid);
  if (!member) return json(res, 403, { error: "Join the room first" });
  const ctype = (req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  const info = MEDIA_TYPES[ctype];
  if (!info) return json(res, 415, { error: "Only JPG, PNG, WebP, GIF, HEIC, MP4, WebM or MOV files" });
  const declared = Number(req.headers["content-length"] || 0);
  const tooLarge = `File too large (max ${Math.round(LIMITS.uploadBytes / MB)} MB)`;
  if (declared > LIMITS.uploadBytes) return json(res, 413, { error: tooLarge });
  const existing = await store.listMedia({ room: room.code });
  if (existing.length >= LIMITS.mediaPerRoom) return json(res, 409, { error: "Room media limit reached" });
  if (uploadsBusy >= LIMITS.concurrentUploads) return json(res, 503, { error: "Server is busy with other uploads. Try again in a minute." });
  uploadsBusy++;
  try { return await receiveUpload(req, res, room, member, ctype, info, tooLarge); } finally { uploadsBusy--; }
}
let uploadsBusy = 0;
async function receiveUpload(req, res, room, member, ctype, info, tooLarge) {
  const parts = []; let size = 0; let tooBig = false;
  await new Promise((resolve) => {
    req.on("data", (c) => { size += c.length; if (size > LIMITS.uploadBytes) { tooBig = true; req.destroy(); resolve(); } else parts.push(c); });
    req.on("end", resolve); req.on("error", resolve); req.on("close", resolve);
  });
  if (tooBig) return json(res, 413, { error: tooLarge });
  if (size === 0) return json(res, 400, { error: "Empty upload" });
  const uploader = verifyToken(bearer(req)) || member.uid || null;
  const id = crypto.randomBytes(8).toString("hex");
  try {
    const row = await store.putMedia({ id, room: room.code, uploader, uploaderName: member.name, kind: info[1], mime: ctype, ext: info[0] }, parts);
    const item = mediaItem({ ...row, byPid: member.pid }, room.code);
    room.lastActive = Date.now(); room.mediaCount++;
    broadcast(room, { t: "media", item });
    json(res, 201, item);
  } catch (e) {
    console.error("upload failed:", e.message);
    if (/storage upload: 413|Payload too large|exceeded the maximum allowed size/i.test(e.message)) return json(res, 413, { error: "The storage service refused this file as too large. Supabase's free plan allows up to 50 MB per file." });
    json(res, 500, { error: "Could not save file" });
  }
}

/** GET /media/ROOM/ID.ext[?dl=1] - plays inline, or downloads with ?dl=1 */
async function handleMediaGet(req, res, url, roomCode, id) {
  const meta = await store.getMedia(roomCode, id);
  if (!meta) { res.writeHead(404); return res.end("Expired or not found"); }
  const out = await store.openMedia(meta, req.headers.range).catch(() => null);
  if (!out || !out.body) { res.writeHead(out ? out.status : 404, out ? out.headers : {}); return res.end(); }
  const headers = { ...out.headers, "X-Content-Type-Options": "nosniff", "Cache-Control": "private, max-age=600" };
  if (url.searchParams.get("dl")) {
    const stamp = new Date(meta.createdAt).toISOString().slice(0, 16).replace(/[-:T]/g, "");
    headers["Content-Disposition"] = `attachment; filename="trailcrew-${stamp}-${meta.id.slice(0, 6)}.${meta.ext}"`;
  }
  res.writeHead(out.status, headers);
  if (Buffer.isBuffer(out.body)) return res.end(out.body);
  out.body.on("error", () => res.destroy());
  out.body.pipe(res);
}


/** Everything TrailCrew keeps about one account, for "Download my data". */
async function exportAccount(me) {
  const rows = await store.listFriendships(me.id);
  const friends = [];
  for (const f of rows) {
    const o = await store.getUserById(f.requester === me.id ? f.addressee : f.requester);
    if (o) friends.push({ username: o.username, displayName: o.displayName, status: f.status === "accepted" ? "friends" : f.requester === me.id ? "request sent" : "request received" });
  }
  const rides = await store.listRides(me.id);
  const media = await store.listMedia({ uploader: me.id });
  return {
    exportedAt: new Date().toISOString(),
    account: { username: me.username, displayName: me.displayName, look: me.look || null },
    friends,
    rides: rides.map((r) => ({ id: r.id, name: r.name, startedAt: r.startedAt, endedAt: r.endedAt, yourStats: r.stat || null, riders: (r.summary && r.summary.riders || []).map((x) => x.name) })),
    sharedMediaStillStored: media.map((m) => ({ id: m.id, kind: m.kind, uploadedAt: new Date(m.createdAt).toISOString() })),
    note: "Live locations are never stored. Shared photos and videos are deleted automatically after 24 hours.",
  };
}
/** Removes the account and what hangs off it: friendships, hike history, shared media. Open sockets are closed. */
async function deleteAccount(me) {
  await store.deleteUser(me.id);
  for (const ws of userSockets.get(me.id) || []) { try { ws.destroy(); } catch { /* already closed */ } }
  userSockets.delete(me.id);
}

// ---------- accounts and friends API ----------
async function handleAccountApi(req, res, p) {
  if (req.method === "POST" && (p === "/api/signup" || p === "/api/login")) {
    if (!authLimit(clientIp(req))) return json(res, 429, { error: "Too many attempts. Wait a minute and try again." });
    const body = await readJson(req);
    const raw = String(body.username || "").trim();
    const username = raw.toLowerCase();
    const password = String(body.password || "");
    if (!/^[a-z0-9_]{3,20}$/.test(username)) return json(res, 400, { error: "Username: 3 to 20 letters, numbers or underscores." });
    if (p === "/api/signup") {
      if (!signupLimit(clientIp(req))) return json(res, 429, { error: "Too many new accounts from here. Try again later." });
      const bad = weakPassword(password, username);
      if (bad) return json(res, 400, { error: bad });
      const salt = crypto.randomBytes(16).toString("hex");
      const user = await store.createUser({ username, displayName: clean(raw, 24) || username, salt, hash: await hashPw(password, salt) });
      if (!user) return json(res, 409, { error: "That username is taken." });
      return json(res, 201, { token: signToken(user.id), user: publicUser(user) });
    }
    if (password.length < 1 || password.length > 100) return json(res, 400, { error: "Wrong username or password." });
    if (isLocked(username)) return json(res, 429, { error: "Too many wrong passwords for this account. Try again in 15 minutes." });
    const user = await store.getUserByName(username);
    // hash even when the user does not exist, so the response time does not reveal which usernames are real
    const got = Buffer.from(await hashPw(password, user ? user.salt : DUMMY_SALT));
    const ok = user && got.length === Buffer.byteLength(user.hash) && crypto.timingSafeEqual(got, Buffer.from(user.hash));
    if (!ok) { noteFailure(username); return json(res, 401, { error: "Wrong username or password." }); }
    failures.delete(username);
    return json(res, 200, { token: signToken(user.id), user: publicUser(user) });
  }
  const me = await authedUser(req);
  if (!me) return json(res, 401, { error: "Please log in." });
  if (req.method === "GET" && p === "/api/me") return json(res, 200, { user: publicUser(me), token: signToken(me.id) }); // every open renews the 30 days

  if (req.method === "GET" && p === "/api/account/export") return json(res, 200, await exportAccount(me));
  if (req.method === "POST" && p === "/api/account/delete") {
    if (!deleteLimit(me.id)) return json(res, 429, { error: "Too many tries. Wait an hour." });
    const body = await readJson(req);
    const got = Buffer.from(await hashPw(String(body.password || ""), me.salt));
    if (got.length !== Buffer.byteLength(me.hash) || !crypto.timingSafeEqual(got, Buffer.from(me.hash))) return json(res, 403, { error: "Wrong password." });
    await deleteAccount(me);
    return json(res, 200, { deleted: true });
  }

  if (req.method === "GET" && p === "/api/friends") {
    const rows = await store.listFriendships(me.id);
    const out = { friends: [], incoming: [], outgoing: [] };
    for (const f of rows) {
      const otherId = f.requester === me.id ? f.addressee : f.requester;
      const o = await store.getUserById(otherId);
      if (!o) continue;
      const entry = { id: f.id, userId: o.id, username: o.username, displayName: o.displayName, look: ITEMS.withDefaults(o.look) };
      if (f.status === "accepted") out.friends.push({ ...entry, online: userSockets.has(o.id) });
      else if (f.addressee === me.id) out.incoming.push(entry);
      else out.outgoing.push(entry);
    }
    return json(res, 200, out);
  }
  if (req.method === "POST" && p === "/api/friends/request") {
    const body = await readJson(req);
    const target = await store.getUserByName(String(body.username || "").trim().toLowerCase());
    if (!friendLimit(me.id)) return json(res, 429, { error: "You have sent a lot of requests. Try again later." });
    if (!target) return json(res, 404, { error: "No hiker with that username." });
    if (target.id === me.id) return json(res, 400, { error: "That is you." });
    const existing = await store.getFriendship(me.id, target.id);
    if (existing) {
      if (existing.status === "pending" && existing.addressee === me.id) { // they already asked us: accept
        await store.acceptFriendship(existing.id);
        notifyUser(target.id, { t: "friends" });
        return json(res, 200, { status: "accepted" });
      }
      return json(res, 409, { error: existing.status === "accepted" ? "Already friends." : "Request already sent." });
    }
    await store.createFriendship(me.id, target.id);
    notifyUser(target.id, { t: "friends", from: me.displayName });
    return json(res, 201, { status: "pending" });
  }
  if (req.method === "POST" && (p === "/api/friends/respond" || p === "/api/friends/remove")) {
    const body = await readJson(req);
    const rows = await store.listFriendships(me.id);
    const f = rows.find((x) => x.id === String(body.id));
    if (!f) return json(res, 404, { error: "Not found." });
    const other = f.requester === me.id ? f.addressee : f.requester;
    if (p === "/api/friends/respond" && f.addressee === me.id && f.status === "pending" && body.accept) await store.acceptFriendship(f.id);
    else await store.deleteFriendship(f.id);
    notifyUser(other, { t: "friends" });
    return json(res, 200, { ok: true });
  }
  // A friend's page (a small Instagram-style profile): only for yourself and accepted friends.
  let m_ = p.match(/^\/api\/users\/([a-z0-9_]{1,24})\/profile$/);
  if (req.method === "GET" && m_) {
    const who = await store.getUserByName(m_[1]);
    if (!who) return json(res, 404, { error: "No hiker with that username." });
    if (who.id !== me.id) {
      const fr = await store.getFriendship(me.id, who.id);
      if (!fr || fr.status !== "accepted") return json(res, 403, { error: "You can only view the profile of a friend." });
    }
    const [mine, list, frs] = await Promise.all([store.listRideStats(who.id), store.listRides(who.id), store.listFriendships(who.id)]);
    const prof = profileFrom(mine);
    const recent = list.filter((r) => qualifies(r.stat)).slice(0, 12).map((r) => ({ name: r.name, endedAt: r.endedAt, distM: r.stat.dist, topKmh: r.stat.topKmh, avgKmh: r.stat.avgKmh, steps: r.stat.steps || stepsFor(r.stat.dist), durationMs: r.stat.durationMs, riders: r.summary && r.summary.riders ? r.summary.riders.length : 1 }));
    const wl = ITEMS.withDefaults(who.look), g = wl.avatar.gender;
    const freeN = ITEMS.SLOTS.reduce((n, sl) => n + ITEMS.itemsFor(sl.id, g).filter((i) => i.free).length, 0), ul = ITEMS.unlocks(g).length;
    const total = ul + freeN;
    return json(res, 200, {
      user: { username: who.username, displayName: who.displayName }, self: who.id === me.id,
      look: wl, minKm: MIN_RIDE_M / 1000, ...prof, calories: kcalOf(prof.distM, wl), recent,
      friends: frs.filter((f) => f.status === "accepted").length,
      items: { have: Math.min(prof.rides, ul) + freeN, total },
    });
  }
  if (req.method === "GET" && p === "/api/profile") {
    const prof = profileFrom(await store.listRideStats(me.id));
    return json(res, 200, { user: publicUser(me), minKm: MIN_RIDE_M / 1000, ...prof, calories: kcalOf(prof.distM, me.look), look: ITEMS.withDefaults(me.look), unlockedCount: Math.min(prof.rides, ITEMS.unlocks(ITEMS.withDefaults(me.look).avatar.gender).length) });
  }
  if (req.method === "POST" && p === "/api/profile/look") {
    const body = await readJson(req);
    const { rides } = profileFrom(await store.listRideStats(me.id));
    const v = ITEMS.validateLook(body.look, rides);
    if (v.error) return json(res, 400, { error: v.error });
    await store.setLook(me.id, v.look);
    return json(res, 200, { look: v.look });
  }
  if (req.method === "GET" && p === "/api/rides") {
    const rides = (await store.listRides(me.id)).filter((r) => qualifies(r.stat));
    return json(res, 200, { rides: rides.map(rideListItem), minKm: MIN_RIDE_M / 1000 });
  }
  const rm = /^\/api\/rides\/([0-9a-f-]{36})$/.exec(p);
  if (req.method === "GET" && rm) {
    const ride = await store.getRide(rm[1], me.id);
    return ride ? json(res, 200, { ride: { id: ride.id, summary: ride.summary } }) : json(res, 404, { error: "Hike not found" });
  }
  if (req.method === "GET" && p === "/api/my-media") {
    const items = await store.listMedia({ uploader: me.id });
    return json(res, 200, { items: items.map((m) => ({ ...mediaItem(m, m.room), room: m.room })) });
  }
  return json(res, 404, { error: "Not found" });
}

/** Digital Asset Links: lets the Play Store app (a Trusted Web Activity) open this site full screen, and nobody else's app.
 *  Set ANDROID_PACKAGE (e.g. com.yourname.trailcrew) and ANDROID_SHA256 (the signing certificate fingerprint(s), comma separated). */
function assetLinks() {
  const pkg = process.env.ANDROID_PACKAGE, prints = String(process.env.ANDROID_SHA256 || "").split(",").map((x) => x.trim()).filter(Boolean);
  if (!pkg || !prints.length) return [];
  return [{ relation: ["delegate_permission/common.handle_all_urls"], target: { namespace: "android_app", package_name: pkg, sha256_cert_fingerprints: prints } }];
}
/** Privacy policy, terms and the account-deletion page: static files with the contact address filled in. */
function servePage(res, name) {
  fs.readFile(path.join(PUBLIC_DIR, name), "utf8", (err, html) => {
    if (err) { res.writeHead(404); return res.end("Not found"); }
    const mail = (process.env.CONTACT_EMAIL || "").replace(/[<>&"']/g, "");
    html = html.replace(/\{\{CONTACT\}\}/g, mail ? `<a href="mailto:${mail}">${mail}</a>` : "the contact address on our Google Play listing");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-cache" });
    res.end(html);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://x");
  const p = decodeURIComponent(url.pathname);
  res.setHeader("Permissions-Policy", "geolocation=(self), microphone=(self), camera=(self), payment=(), usb=(), bluetooth=()");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Content-Security-Policy",
    "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://unpkg.com; " +
    "img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://*.tile.opentopomap.org https://*.mzstatic.com https://unpkg.com; media-src 'self' blob:; " +
    "connect-src 'self' ws: wss: https://nominatim.openstreetmap.org https://photon.komoot.io https://itunes.apple.com https://accounts.spotify.com https://api.spotify.com https://routing.openstreetmap.de https://api.open-meteo.com; " +
    "manifest-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'");
  if (p.startsWith("/api/")) {
    res.setHeader("Cache-Control", "no-store");
    if (!apiLimit(clientIp(req))) { res.setHeader("Retry-After", "60"); return json(res, 429, { error: "Too many requests. Slow down." }); }
  }
  try {
    if (p === "/api/config") return json(res, 200, { spotifyClientId: process.env.SPOTIFY_CLIENT_ID || "" });
    if (p === "/health") return json(res, 200, { status: "ok", rooms: rooms.size, storage: store.kind });
    if (req.method === "GET" && p === "/.well-known/assetlinks.json") return json(res, 200, assetLinks());
    if (req.method === "GET" && (p === "/privacy" || p === "/terms" || p === "/delete-account")) return servePage(res, p.slice(1) + ".html");

    if (req.method === "POST" && p === "/api/rooms") {
      const body = await readJson(req);
      const room = createRoom(body.name, body.dest);
      return room ? json(res, 201, publicRoom(room)) : json(res, 503, { error: "Server is busy, try later" });
    }
    let m = /^\/api\/rooms\/([A-Za-z0-9]{4,8})$/.exec(p);
    if (req.method === "GET" && m) {
      if (!lookupLimit(clientIp(req))) return json(res, 429, { error: "Too many lookups. Wait a minute." });
      const room = rooms.get(m[1].toUpperCase());
      return room ? json(res, 200, { ...publicRoom(room), riders: room.members.size }) : json(res, 404, { error: "Room not found" });
    }
    m = /^\/api\/rooms\/([A-Za-z0-9]{4,8})\/media$/.exec(p);
    if (req.method === "POST" && m) {
      const room = rooms.get(m[1].toUpperCase());
      return room ? handleUpload(req, res, room) : json(res, 404, { error: "Room not found" });
    }
    m = /^\/media\/([A-Z0-9]{6})\/([a-f0-9]{16})\.[a-z0-9]{3,4}$/.exec(p);
    if (req.method === "GET" && m) return await handleMediaGet(req, res, url, m[1], m[2]);
    if (p.startsWith("/api/") && p !== "/api/rooms") {
      if (/^\/api\/rooms\//.test(p)) { /* handled above */ } else return await handleAccountApi(req, res, p);
    }

    if (req.method === "GET" || req.method === "HEAD") {
      // /r/CODE opens the app with the code filled in
      const target = /^\/r\/[A-Za-z0-9]{4,8}$/.test(p) ? "/index.html" : p === "/" ? "/index.html" : p;
      const file = path.normalize(path.join(PUBLIC_DIR, target));
      if (!file.startsWith(PUBLIC_DIR + path.sep)) { res.writeHead(403); return res.end(); }
      return serveFile(req, res, file);
    }
    json(res, 404, { error: "Not found" });
  } catch (e) {
    console.error("request failed:", req.method, p, e.message);
    const schema = /42703|PGRST204|PGRST200|column .* does not exist/i.test(e.message);
    if (!res.headersSent) json(res, e instanceof SyntaxError || e.message === "too large" ? 400 : 500,
      { error: schema ? "The database is missing the newest columns. Run supabase/schema.sql again in the Supabase SQL Editor." : "Request failed" });
  }
});

server.on("upgrade", (req, socket) => {
  if (new URL(req.url, "http://x").pathname !== "/ws") return socket.destroy();
  // Browsers always send Origin: refuse sockets opened by a page on another site (cross-site WebSocket hijacking).
  const origin = req.headers.origin;
  if (origin) {
    let host = "";
    try { host = new URL(origin).host; } catch { /* malformed */ }
    if (host !== req.headers.host) { socket.end("HTTP/1.1 403 Forbidden\r\n\r\n"); return; }
  }
  const ip = clientIp(req);
  const open = socketCount.get(ip) || 0;
  if (open >= MAX_SOCKETS_PER_IP) { socket.end("HTTP/1.1 429 Too Many Requests\r\n\r\n"); return; }
  socketCount.set(ip, open + 1);
  socket.on("close", () => { const n = (socketCount.get(ip) || 1) - 1; if (n > 0) socketCount.set(ip, n); else socketCount.delete(ip); });
  const ws = acceptUpgrade(req, socket);
  if (ws) handleSocket(ws);
});

if (require.main === module) {
  if (SESSION.from === "random") console.warn("Could not persist a session key: logins will be invalidated whenever the server restarts. Set SESSION_SECRET.");
  console.log(`Storage: ${store.kind}`);
  sweep();
  server.listen(PORT, () => console.log(`TrailCrew running on http://localhost:${PORT}`));
}
module.exports = { server, rooms, LIMITS, store, trackPos, riderSummary };
