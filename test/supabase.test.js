// Exercises store.js's Supabase backend against a small in-process fake of the Supabase REST + Storage APIs.
// This checks RideCrew's request building and response handling. It is NOT a test against the real Supabase service.
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const crypto = require("node:crypto");

process.env.MEDIA_TTL_MS = "1500";
const { supabaseStore } = require("../store.js");

const KEY = "sb_secret_fake_key";
const tables = { users: [], friendships: [], media: [], rides: [], ride_members: [] };
const objects = new Map();
const log = [];

function split(s) { // split on top-level commas
  const out = []; let depth = 0, cur = "";
  for (const c of s) { if (c === "(") depth++; if (c === ")") depth--; if (c === "," && !depth) { out.push(cur); cur = ""; } else cur += c; }
  if (cur) out.push(cur); return out;
}
function cond(expr) { // "col.op.value" | "and(...)" | "or(...)"
  let m = /^(and|or)\((.*)\)$/.exec(expr);
  if (m) { const parts = split(m[2]).map(cond); return (r) => (m[1] === "and" ? parts.every((f) => f(r)) : parts.some((f) => f(r))); }
  m = /^([a-z_]+)\.(eq|lt|gt|in)\.(.*)$/.exec(expr);
  return (r) => {
    const v = r[m[1]]; const x = m[3];
    if (m[2] === "eq") return String(v) === x;
    if (m[2] === "in") return x.replace(/^\(|\)$/g, "").split(",").includes(String(v));
    return m[2] === "lt" ? new Date(v) < new Date(x) : new Date(v) > new Date(x);
  };
}
function filters(q) {
  const fs = [];
  for (const [k, v] of q) {
    if (["select", "limit", "order"].includes(k)) continue;
    if (k === "or") fs.push(cond("or" + v)); else fs.push(cond(`${k}.${v}`));
  }
  return (r) => fs.every((f) => f(r));
}

const fake = http.createServer((req, res) => {
  const chunks = []; req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const body = Buffer.concat(chunks); const url = new URL(req.url, "http://x");
    log.push(`${req.method} ${url.pathname}`);
    if (req.headers.apikey !== KEY) { res.writeHead(401); return res.end("{}"); }
    if (req.headers.authorization) { res.writeHead(400); return res.end('{"error":"secret keys must not be sent as Bearer"}'); }
    const send = (status, obj, headers = {}) => { res.writeHead(status, { "Content-Type": "application/json", ...headers }); res.end(JSON.stringify(obj)); };
    let m = /^\/rest\/v1\/(users|friendships|media|rides|ride_members)$/.exec(url.pathname);
    if (m) {
      const rows = tables[m[1]]; const want = (req.headers.prefer || "").includes("return=representation");
      if (req.method === "POST") {
        const parsed = JSON.parse(body);
        if (Array.isArray(parsed)) { parsed.forEach((p) => rows.push({ ...p, created_at: new Date().toISOString() })); return send(201, null); }
        const row = { ...parsed, created_at: new Date().toISOString() };
        if (!["media", "rides"].includes(m[1])) row.id = crypto.randomUUID();
        if (m[1] === "users" && rows.some((r) => r.username === row.username)) return send(409, { code: "23505", message: "duplicate key" });
        if (m[1] === "friendships" && rows.some((r) => r.requester === row.requester && r.addressee === row.addressee)) return send(409, { code: "23505" });
        rows.push(row); return send(201, want ? [row] : null);
      }
      const f = filters(url.searchParams);
      if (req.method === "GET") {
        let out = rows.filter(f);
        if (url.searchParams.get("order") === "created_at.asc") out.sort((a, b) => a.created_at.localeCompare(b.created_at));
        if (url.searchParams.get("order") === "created_at.desc") out.sort((a, b) => b.created_at.localeCompare(a.created_at));
        if (url.searchParams.get("limit")) out = out.slice(0, Number(url.searchParams.get("limit")));
        return send(200, out);
      }
      if (req.method === "PATCH") { const hit = rows.filter(f); hit.forEach((r) => Object.assign(r, JSON.parse(body))); return send(204, null); }
      if (req.method === "DELETE") {
        const hit = rows.filter(f); tables[m[1]] = rows.filter((r) => !hit.includes(r));
        if (m[1] === "users") { // the real tables say "on delete cascade"
          const ids = new Set(hit.map((r) => r.id));
          tables.friendships = tables.friendships.filter((x) => !ids.has(x.requester) && !ids.has(x.addressee));
          tables.ride_members = tables.ride_members.filter((x) => !ids.has(x.user_id));
        }
        return send(want ? 200 : 204, want ? hit : null);
      }
    }
    m = /^\/storage\/v1\/object\/ride-media\/(.+)$/.exec(url.pathname);
    if (m && req.method === "POST") { objects.set(decodeURIComponent(m[1]), { buf: body, type: req.headers["content-type"] }); return send(200, { Key: m[1] }); }
    if (m && req.method === "GET") {
      const o = objects.get(decodeURIComponent(m[1])); if (!o) return send(404, { error: "not found" });
      const r = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || "");
      if (r) { const part = o.buf.subarray(Number(r[1]), Number(r[2]) + 1); res.writeHead(206, { "Content-Type": o.type, "Content-Length": part.length, "Content-Range": `bytes ${r[1]}-${r[2]}/${o.buf.length}` }); return res.end(part); }
      res.writeHead(200, { "Content-Type": o.type, "Content-Length": o.buf.length }); return res.end(o.buf);
    }
    if (url.pathname === "/storage/v1/object/ride-media" && req.method === "DELETE") {
      for (const p of JSON.parse(body).prefixes) objects.delete(p); return send(200, []);
    }
    send(404, { error: "unhandled " + req.method + " " + url.pathname });
  });
});

let st;
test.before(async () => {
  await new Promise((r) => fake.listen(0, r));
  st = supabaseStore({ url: `http://127.0.0.1:${fake.address().port}`, key: KEY });
});
test.after(() => fake.close());

test("users: create, duplicate, lookup", async () => {
  const u = await st.createUser({ username: "asha", displayName: "Asha", salt: "s", hash: "h" });
  assert.ok(u.id && u.username === "asha" && u.displayName === "Asha" && u.salt === "s");
  assert.strictEqual(await st.createUser({ username: "asha", displayName: "x", salt: "s", hash: "h" }), null);
  assert.strictEqual((await st.getUserByName("asha")).id, u.id);
  assert.strictEqual((await st.getUserById(u.id)).username, "asha");
  assert.strictEqual(await st.getUserByName("nobody"), null);
});

test("friendships: request, find either direction, list, accept, delete", async () => {
  const a = await st.createUser({ username: "fa", displayName: "fa", salt: "s", hash: "h" });
  const b = await st.createUser({ username: "fb", displayName: "fb", salt: "s", hash: "h" });
  const f = await st.createFriendship(a.id, b.id);
  assert.strictEqual(f.status, "pending");
  assert.strictEqual((await st.getFriendship(b.id, a.id)).id, f.id);
  assert.strictEqual((await st.listFriendships(b.id)).length, 1);
  await st.acceptFriendship(f.id);
  assert.strictEqual((await st.getFriendship(a.id, b.id)).status, "accepted");
  await st.deleteFriendship(f.id);
  assert.strictEqual(await st.getFriendship(a.id, b.id), null);
});

test("media: upload, list, ranged read, expiry sweep removes row and object", async () => {
  const buf = Buffer.from("0123456789abcdef");
  const u = await st.createUser({ username: "up", displayName: "up", salt: "s", hash: "h" });
  const meta = { id: "aaaaaaaaaaaaaaaa", room: "ROOM12", uploader: u.id, uploaderName: "Up", kind: "image", mime: "image/png", ext: "png" };
  const row = await st.putMedia(meta, buf);
  assert.strictEqual(row.size, 16);
  assert.ok(objects.has("ROOM12/aaaaaaaaaaaaaaaa.png"));
  assert.strictEqual((await st.listMedia({ room: "ROOM12" })).length, 1);
  assert.strictEqual((await st.listMedia({ uploader: u.id })).length, 1);
  assert.ok(await st.getMedia("ROOM12", "aaaaaaaaaaaaaaaa"));
  const whole = await st.openMedia(row);
  const got = []; for await (const c of whole.body) got.push(c);
  assert.deepStrictEqual(Buffer.concat(got), buf);
  const part = await st.openMedia(row, "bytes=2-5");
  assert.strictEqual(part.status, 206);
  const pg = []; for await (const c of part.body) pg.push(c);
  assert.strictEqual(Buffer.concat(pg).toString(), "2345");
  await new Promise((r) => setTimeout(r, 1700));
  assert.strictEqual(await st.getMedia("ROOM12", "aaaaaaaaaaaaaaaa"), null);
  assert.strictEqual((await st.listMedia({ room: "ROOM12" })).length, 0);
  assert.strictEqual(await st.sweepMedia(), 1);
  assert.ok(!objects.has("ROOM12/aaaaaaaaaaaaaaaa.png"), "object deleted from storage");
  assert.strictEqual(tables.media.length, 0);
});

test("ride history: save, list newest first for members only, fetch one", async () => {
  const a = await st.createUser({ username: "rh_a", displayName: "A", salt: "s", hash: "h" });
  const b = await st.createUser({ username: "rh_b", displayName: "B", salt: "s", hash: "h" });
  const c = await st.createUser({ username: "rh_c", displayName: "C", salt: "s", hash: "h" });
  const mk = (id, name, end) => ({ id, code: "ABC234", name, startedAt: end - 3600000, endedAt: end, summary: { name, riders: [{ name: "A", trail: [[1, 2], [1.1, 2.1]] }] }, userIds: [a.id, b.id] });
  await st.saveRide(mk(crypto.randomUUID(), "Old ride", 1700000000000));
  const newId = crypto.randomUUID();
  await st.saveRide(mk(newId, "New ride", 1800000000000));
  const la = await st.listRides(a.id);
  assert.deepStrictEqual(la.map((r) => r.name), ["New ride", "Old ride"]);
  assert.strictEqual((await st.listRides(b.id)).length, 2);
  assert.deepStrictEqual(await st.listRides(c.id), []);
  const one = await st.getRide(newId, a.id);
  assert.strictEqual(one.endedAt, 1800000000000); assert.deepStrictEqual(one.summary.riders[0].trail, [[1, 2], [1.1, 2.1]]);
  assert.strictEqual(await st.getRide(newId, c.id), null);
});

test("profile data: per-ride stats are listed for the member and the look is saved", async () => {
  const a = await st.createUser({ username: "pf_a", displayName: "A", salt: "s", hash: "h" });
  const b = await st.createUser({ username: "pf_b", displayName: "B", salt: "s", hash: "h" });
  const id = crypto.randomUUID();
  await st.saveRide({ id, code: "ABC234", name: "R", startedAt: 1, endedAt: 2, summary: { riders: [] }, userIds: [a.id, b.id],
    memberStats: { [a.id]: { name: "R", endedAt: 2, dist: 900, topKmh: 60, durationMs: 5, avgKmh: 30 } } });
  assert.deepStrictEqual((await st.listRideStats(a.id)).map((x) => x.dist), [900]);
  assert.deepStrictEqual(await st.listRideStats(b.id), [{}], "a ride saved without stats still counts");
  assert.strictEqual((await st.getUserById(a.id)).look, null);
  await st.setLook(a.id, { top: "tee-blue" });
  assert.deepStrictEqual((await st.getUserById(a.id)).look, { top: "tee-blue" });
});

test("deleteUser removes the account, friendships, uploads and a ride nobody else was in", async () => {
  const a = await st.createUser({ username: "gone_a", displayName: "A", salt: "s", hash: "h" });
  const b = await st.createUser({ username: "stay_b", displayName: "B", salt: "s", hash: "h" });
  await st.createFriendship(a.id, b.id);
  await st.putMedia({ id: "bbbbbbbbbbbbbbbb", room: "GONE12", uploader: a.id, uploaderName: "A", kind: "image", mime: "image/png", ext: "png" }, Buffer.from("x"));
  const solo = crypto.randomUUID(), shared = crypto.randomUUID();
  await st.saveRide({ id: solo, code: "ABC234", name: "Solo", startedAt: 1, endedAt: 2, summary: { riders: [] }, userIds: [a.id] });
  await st.saveRide({ id: shared, code: "ABC234", name: "Shared", startedAt: 1, endedAt: 2, summary: { riders: [] }, userIds: [a.id, b.id] });
  await st.deleteUser(a.id);
  assert.strictEqual(await st.getUserById(a.id), null);
  assert.strictEqual((await st.listFriendships(b.id)).length, 0);
  assert.strictEqual((await st.listMedia({ uploader: a.id })).length, 0);
  assert.ok(!objects.has("GONE12/bbbbbbbbbbbbbbbb.png"), "uploaded file removed from storage");
  assert.strictEqual(tables.rides.some((r) => r.id === solo), false, "solo ride removed");
  assert.strictEqual(tables.rides.some((r) => r.id === shared), true, "shared ride stays for the other rider");
  assert.strictEqual((await st.listRides(b.id)).some((r) => r.name === "Shared"), true);
  assert.ok(await st.getUserById(b.id), "other accounts are untouched");
});
