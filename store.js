"use strict";
/**
 * Storage layer for TrailCrew. Zero dependencies.
 * Two interchangeable backends with the same async API:
 *  - local:    JSON file + files on disk (default, works with no setup; wiped when a free host restarts)
 *  - supabase: Postgres (PostgREST) + Storage bucket, used when SUPABASE_URL and SUPABASE_SERVICE_KEY are set
 *
 * API (all async):
 *   createUser({username, displayName, salt, hash}) -> user | null (null = username taken)
 *   getUserByName(username) / getUserById(id) -> user | null
 *   listFriendships(userId) -> [{id, requester, addressee, status}]
 *   getFriendship(a, b) -> row | null          (either direction)
 *   createFriendship(requester, addressee) -> row
 *   acceptFriendship(id) / deleteFriendship(id)
 *   putMedia(meta, body)                       body: a Buffer or an array of Buffers.  meta: {id, room, uploader, uploaderName, kind, mime, ext}
 *   listMedia({room} | {uploader}) -> [meta]   only items younger than the TTL
 *   openMedia(meta, rangeHeader) -> {status, headers, body}   body is a Buffer or a Readable
 *   saveRide({id, code, name, startedAt, endedAt, summary, userIds, memberStats}) -> void   memberStats: {userId: {name, endedAt, dist, topKmh, durationMs, avgKmh}}
 *   listRideStats(userId) -> [stat]   one entry per ride the user took part in ({} for rides saved without stats)
 *   setLook(userId, look)             the rider's customised character   (hike history, kept for good)
 *   listRides(userId) -> [ride]   newest first, at most 100;  getRide(id, userId) -> ride | null (null if not a member)
 *   deleteUser(userId)                 removes the account, friendships, hike history and uploaded media
 *   sweepMedia() -> number deleted             removes items older than the TTL
 */
const fs = require("fs");
const path = require("path");
const { Readable } = require("stream");

const MEDIA_TTL_MS = Number(process.env.MEDIA_TTL_MS) || 24 * 3600 * 1000;

// ---------------------------------------------------------------- local backend
function localStore({ dataDir, uploadDir }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const file = path.join(dataDir, "data.json");
  let db = { users: [], friendships: [], media: [], rides: [] };
  try { db = { ...db, ...JSON.parse(fs.readFileSync(file, "utf8")) }; } catch { /* first run */ }
  let timer = null;
  const save = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      fs.writeFile(file + ".tmp", JSON.stringify(db), (e) => { if (!e) fs.rename(file + ".tmp", file, () => {}); });
    }, 300);
    timer.unref();
  };
  const mediaPath = (m) => path.join(uploadDir, m.room, `${m.id}.${m.ext}`);
  const alive = (m) => Date.now() - m.createdAt < MEDIA_TTL_MS;
  const uid = () => require("crypto").randomUUID();

  return {
    kind: "local",
    async createUser(u) {
      if (db.users.some((x) => x.username === u.username)) return null;
      const row = { id: uid(), ...u, createdAt: Date.now() };
      db.users.push(row); save(); return row;
    },
    async getUserByName(n) { return db.users.find((x) => x.username === n) || null; },
    async getUserById(id) { return db.users.find((x) => x.id === id) || null; },
    async listFriendships(id) { return db.friendships.filter((f) => f.requester === id || f.addressee === id); },
    async getFriendship(a, b) {
      return db.friendships.find((f) => (f.requester === a && f.addressee === b) || (f.requester === b && f.addressee === a)) || null;
    },
    async createFriendship(requester, addressee) {
      const row = { id: uid(), requester, addressee, status: "pending", createdAt: Date.now() };
      db.friendships.push(row); save(); return row;
    },
    async acceptFriendship(id) { const f = db.friendships.find((x) => x.id === id); if (f) { f.status = "accepted"; save(); } },
    async deleteFriendship(id) { db.friendships = db.friendships.filter((x) => x.id !== id); save(); },
    async putMedia(meta, body) {
      const parts = Array.isArray(body) ? body : [body];
      const row = { ...meta, size: parts.reduce((n, b) => n + b.length, 0), createdAt: Date.now() };
      fs.mkdirSync(path.join(uploadDir, meta.room), { recursive: true });
      const fh = await fs.promises.open(mediaPath(row), "w");
      try { for (const b of parts) await fh.write(b); } finally { await fh.close(); }
      db.media.push(row); save(); return row;
    },
    async getMedia(room, id) { return db.media.find((m) => m.room === room && m.id === id && alive(m)) || null; },
    async listMedia(q) {
      return db.media.filter((m) => alive(m) && (q.room ? m.room === q.room : m.uploader === q.uploader));
    },
    async openMedia(m, range) {
      const f = mediaPath(m);
      const st = await fs.promises.stat(f);
      const headers = { "Content-Type": m.mime, "Accept-Ranges": "bytes" };
      const r = /^bytes=(\d*)-(\d*)$/.exec(range || "");
      if (r && (r[1] || r[2])) {
        let start = r[1] ? Number(r[1]) : st.size - Number(r[2]);
        let end = r[1] && r[2] ? Number(r[2]) : st.size - 1;
        start = Math.max(0, start); end = Math.min(end, st.size - 1);
        if (start > end) return { status: 416, headers: { "Content-Range": `bytes */${st.size}` }, body: null };
        return { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 },
          body: fs.createReadStream(f, { start, end }) };
      }
      return { status: 200, headers: { ...headers, "Content-Length": st.size }, body: fs.createReadStream(f) };
    },
    async listRideStats(userId) { return db.rides.filter((r) => r.userIds.includes(userId)).map((r) => (r.memberStats && r.memberStats[userId]) || {}); },
    async setLook(userId, look) { const u = db.users.find((x) => x.id === userId); if (u) { u.look = look; save(); } },
    async saveRide(r) { db.rides.push({ ...r, createdAt: Date.now() }); save(); },
    async listRides(userId) {
      return db.rides.filter((r) => r.userIds.includes(userId)).sort((a, b) => b.endedAt - a.endedAt).slice(0, 100)
        .map((r) => ({ ...r, stat: (r.memberStats && r.memberStats[userId]) || null }));
    },
    async getRide(id, userId) { return db.rides.find((r) => r.id === id && r.userIds.includes(userId)) || null; },
    async deleteUser(id) {
      for (const m of db.media.filter((x) => x.uploader === id)) await fs.promises.rm(mediaPath(m), { force: true });
      db.media = db.media.filter((m) => m.uploader !== id);
      db.friendships = db.friendships.filter((f) => f.requester !== id && f.addressee !== id);
      for (const r of db.rides) { r.userIds = r.userIds.filter((u) => u !== id); if (r.memberStats) delete r.memberStats[id]; }
      db.rides = db.rides.filter((r) => r.userIds.length);
      db.users = db.users.filter((u) => u.id !== id);
      save();
    },
    async sweepMedia() {
      const old = db.media.filter((m) => !alive(m));
      for (const m of old) await fs.promises.rm(mediaPath(m), { force: true });
      db.media = db.media.filter(alive);
      if (old.length) save();
      return old.length;
    },
  };
}

// ---------------------------------------------------------------- supabase backend
function supabaseStore({ url, key, bucket = "ride-media" }) {
  const base = url.replace(/\/+$/, "");
  // Legacy service_role keys are JWTs and go in both headers; new "secret" keys go only in `apikey`.
  const auth = { apikey: key, ...(key.startsWith("eyJ") ? { Authorization: `Bearer ${key}` } : {}) };
  const enc = encodeURIComponent;
  const iso = (ms) => new Date(ms).toISOString();

  async function rest(method, table, query, body, prefer) {
    const res = await fetch(`${base}/rest/v1/${table}${query ? "?" + query : ""}`, {
      method,
      headers: { ...auth, "Content-Type": "application/json", ...(prefer ? { Prefer: prefer } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let data = null; try { data = text ? JSON.parse(text) : null; } catch { /* not json */ }
    if (!res.ok) { const e = new Error(`Supabase ${method} ${table}: ${res.status} ${text.slice(0, 200)}`); e.status = res.status; e.code = data && data.code; throw e; }
    return data;
  }
  const user = (r) => (r ? { id: r.id, username: r.username, displayName: r.display_name, salt: r.pw_salt, hash: r.pw_hash, look: r.look || null } : null);
  const friend = (r) => (r ? { id: r.id, requester: r.requester, addressee: r.addressee, status: r.status } : null);
  const media = (r) => ({ id: r.id, room: r.room, uploader: r.uploader, uploaderName: r.uploader_name, kind: r.kind, mime: r.mime, ext: r.ext, size: r.size, createdAt: Date.parse(r.created_at) });
  const ride = (r) => ({ id: r.id, code: r.code, name: r.name, startedAt: Date.parse(r.started_at), endedAt: Date.parse(r.ended_at), summary: r.summary });
  const objPath = (m) => `${m.room}/${m.id}.${m.ext}`;
  const cutoff = () => enc(iso(Date.now() - MEDIA_TTL_MS));

  return {
    kind: "supabase",
    async createUser(u) {
      try {
        const rows = await rest("POST", "users", "", { username: u.username, display_name: u.displayName, pw_salt: u.salt, pw_hash: u.hash }, "return=representation");
        return user(rows[0]);
      } catch (e) { if (e.status === 409 || e.code === "23505") return null; throw e; }
    },
    async getUserByName(n) { const r = await rest("GET", "users", `username=eq.${enc(n)}&select=*&limit=1`); return user(r[0]); },
    async getUserById(id) { const r = await rest("GET", "users", `id=eq.${enc(id)}&select=*&limit=1`); return user(r[0]); },
    async listFriendships(id) {
      const r = await rest("GET", "friendships", `or=(requester.eq.${enc(id)},addressee.eq.${enc(id)})&select=*`);
      return r.map(friend);
    },
    async getFriendship(a, b) {
      const r = await rest("GET", "friendships", `or=(and(requester.eq.${enc(a)},addressee.eq.${enc(b)}),and(requester.eq.${enc(b)},addressee.eq.${enc(a)}))&select=*&limit=1`);
      return friend(r[0]);
    },
    async createFriendship(requester, addressee) {
      const r = await rest("POST", "friendships", "", { requester, addressee, status: "pending" }, "return=representation");
      return friend(r[0]);
    },
    async acceptFriendship(id) { await rest("PATCH", "friendships", `id=eq.${enc(id)}`, { status: "accepted" }); },
    async deleteFriendship(id) { await rest("DELETE", "friendships", `id=eq.${enc(id)}`); },
    async putMedia(meta, bodyIn) {
      const parts = Array.isArray(bodyIn) ? bodyIn : [bodyIn];
      const size = parts.reduce((n, b) => n + b.length, 0);
      const res = await fetch(`${base}/storage/v1/object/${bucket}/${objPath(meta).split("/").map(enc).join("/")}`, {
        method: "POST", headers: { ...auth, "Content-Type": meta.mime, "x-upsert": "false" }, body: new Blob(parts), // a Blob avoids a second full copy in memory
      });
      if (!res.ok) throw new Error(`Supabase storage upload: ${res.status} ${(await res.text()).slice(0, 200)}`);
      const r = await rest("POST", "media", "", {
        id: meta.id, room: meta.room, uploader: meta.uploader || null, uploader_name: meta.uploaderName,
        kind: meta.kind, mime: meta.mime, ext: meta.ext, size,
      }, "return=representation");
      return media(r[0]);
    },
    async getMedia(room, id) {
      const r = await rest("GET", "media", `room=eq.${enc(room)}&id=eq.${enc(id)}&created_at=gt.${cutoff()}&select=*&limit=1`);
      return r[0] ? media(r[0]) : null;
    },
    async listMedia(q) {
      const f = q.room ? `room=eq.${enc(q.room)}` : `uploader=eq.${enc(q.uploader)}`;
      const r = await rest("GET", "media", `${f}&created_at=gt.${cutoff()}&select=*&order=created_at.asc`);
      return r.map(media);
    },
    async openMedia(m, range) {
      const res = await fetch(`${base}/storage/v1/object/${bucket}/${objPath(m).split("/").map(enc).join("/")}`,
        { headers: { ...auth, ...(range ? { Range: range } : {}) } });
      if (!res.ok && res.status !== 206) return { status: res.status === 404 ? 404 : 502, headers: {}, body: null };
      const headers = { "Content-Type": m.mime, "Accept-Ranges": "bytes" };
      for (const h of ["content-length", "content-range"]) if (res.headers.get(h)) headers[h.replace(/(^|-)./g, (c) => c.toUpperCase())] = res.headers.get(h);
      return { status: res.status, headers, body: Readable.fromWeb(res.body) };
    },
    async saveRide(r) {
      await rest("POST", "rides", "", { id: r.id, code: r.code, name: r.name, started_at: iso(r.startedAt), ended_at: iso(r.endedAt), summary: r.summary });
      await rest("POST", "ride_members", "", r.userIds.map((u) => ({ ride_id: r.id, user_id: u, stat: (r.memberStats && r.memberStats[u]) || null })));
    },
    async listRideStats(userId) {
      const rows = await rest("GET", "ride_members", `user_id=eq.${enc(userId)}&select=stat&limit=5000`);
      return rows.map((x) => x.stat || {});
    },
    async setLook(userId, look) { await rest("PATCH", "users", `id=eq.${enc(userId)}`, { look }); },
    async listRides(userId) {
      const mem = await rest("GET", "ride_members", `user_id=eq.${enc(userId)}&select=ride_id,stat&order=created_at.desc&limit=100`);
      if (!mem.length) return [];
      const stats = new Map(mem.map((x) => [x.ride_id, x.stat || null]));
      const rows = await rest("GET", "rides", `id=in.(${mem.map((x) => enc(x.ride_id)).join(",")})&select=*`);
      return rows.map((r) => ({ ...ride(r), stat: stats.get(r.id) || null })).sort((a, b) => b.endedAt - a.endedAt);
    },
    async getRide(id, userId) {
      const mem = await rest("GET", "ride_members", `ride_id=eq.${enc(id)}&user_id=eq.${enc(userId)}&select=ride_id&limit=1`);
      if (!mem.length) return null;
      const rows = await rest("GET", "rides", `id=eq.${enc(id)}&select=*&limit=1`);
      return rows[0] ? ride(rows[0]) : null;
    },
    async deleteUser(id) {
      const mine = await rest("GET", "media", `uploader=eq.${enc(id)}&select=*`);
      for (let i = 0; i < mine.length; i += 100) {
        await fetch(`${base}/storage/v1/object/${bucket}`, {
          method: "DELETE", headers: { ...auth, "Content-Type": "application/json" },
          body: JSON.stringify({ prefixes: mine.slice(i, i + 100).map((r) => `${r.room}/${r.id}.${r.ext}`) }),
        });
      }
      await rest("DELETE", "media", `uploader=eq.${enc(id)}`);
      const rideIds = (await rest("GET", "ride_members", `user_id=eq.${enc(id)}&select=ride_id&limit=5000`)).map((x) => x.ride_id);
      await rest("DELETE", "users", `id=eq.${enc(id)}`); // friendships and ride_members go with it (on delete cascade)
      for (const rid of rideIds) { // a ride nobody belongs to any more is removed too
        const left = await rest("GET", "ride_members", `ride_id=eq.${enc(rid)}&select=ride_id&limit=1`);
        if (!left.length) await rest("DELETE", "rides", `id=eq.${enc(rid)}`);
      }
    },
    async sweepMedia() {
      const old = await rest("DELETE", "media", `created_at=lt.${cutoff()}`, undefined, "return=representation");
      if (old && old.length) {
        const prefixes = old.map((r) => `${r.room}/${r.id}.${r.ext}`);
        for (let i = 0; i < prefixes.length; i += 100) {
          await fetch(`${base}/storage/v1/object/${bucket}`, {
            method: "DELETE", headers: { ...auth, "Content-Type": "application/json" },
            body: JSON.stringify({ prefixes: prefixes.slice(i, i + 100) }),
          });
        }
      }
      return old ? old.length : 0;
    },
  };
}

function createStore({ dataDir, uploadDir }) {
  const url = process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_KEY;
  if (url && key) return supabaseStore({ url, key, bucket: process.env.SUPABASE_BUCKET || "ride-media" });
  return localStore({ dataDir, uploadDir });
}

module.exports = { createStore, localStore, supabaseStore, MEDIA_TTL_MS };
