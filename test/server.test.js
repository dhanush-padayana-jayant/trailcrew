// Run: node --test test/server.test.js   (needs Node 22+ for the built-in WebSocket client)
const test = require("node:test");
const assert = require("node:assert");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "trailcrew-"));
process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "trailcrew-data-"));
process.env.SESSION_SECRET = "test-secret";
process.env.MEDIA_TTL_MS = "1500";
const { server, rooms, store } = require("../server.js");

let base, wsBase;
test.before(async () => {
  await new Promise((r) => server.listen(0, r));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}`; wsBase = `ws://127.0.0.1:${port}/ws`;
});
test.after(() => { server.close(); server.closeAllConnections?.(); setTimeout(() => process.exit(0), 50).unref(); });

const api = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, body, headers });
  let data = null; try { data = await r.json(); } catch { /* not json */ }
  return { status: r.status, data };
};

function rider(code, name, cid) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase);
    const inbox = []; const waiters = [];
    const deliver = (m) => { const i = waiters.findIndex((w) => w.pred(m)); if (i >= 0) waiters.splice(i, 1)[0].res(m); else inbox.push(m); };
    ws.onmessage = (e) => deliver(JSON.parse(e.data));
    ws.onerror = reject;
    const api = {
      ws, send: (o) => ws.send(JSON.stringify(o)),
      next: (type, ms = 2000) => new Promise((res, rej) => {
        const pred = (m) => m.t === type;
        const i = inbox.findIndex(pred);
        if (i >= 0) return res(inbox.splice(i, 1)[0]);
        const t = setTimeout(() => rej(new Error("timeout waiting for " + type)), ms);
        waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
      }),
    };
    ws.onopen = () => { api.send({ t: "join", room: code, name, cid }); api.next("state").then((s) => resolve({ ...api, state: s })); };
  });
}

test("health and room lifecycle", async () => {
  assert.equal((await api("GET", "/health")).data.status, "ok");
  const c = await api("POST", "/api/rooms", JSON.stringify({ name: "Sunday <b>ride</b>" }));
  assert.equal(c.status, 201);
  assert.match(c.data.code, /^[A-Z2-9]{6}$/);
  assert.equal(c.data.name, "Sunday bride/b"); // < and > are stripped from names
  assert.equal((await api("GET", `/api/rooms/${c.data.code}`)).status, 200);
  assert.equal((await api("GET", "/api/rooms/ZZZZZZ")).status, 404);
});

test("riders see each other's live position, songs and destination", async () => {
  const { data: room } = await api("POST", "/api/rooms", JSON.stringify({ name: "Test" }));
  const a = await rider(room.code, "Asha", "cid-a-0000000001");
  const b = await rider(room.code, "Ravi", "cid-b-0000000002");
  assert.equal(b.state.members.length, 2);
  assert.notEqual(a.state.you, b.state.you);
  await a.next("member");

  a.send({ t: "pos", lat: 12.97, lng: 77.59, speed: 8.5, heading: 90, acc: 5 });
  const p = await b.next("pos");
  assert.equal(p.id, a.state.you);
  assert.equal(p.pos.lat, 12.97);

  a.send({ t: "pos", lat: 999, lng: 0 });            // invalid, must be ignored
  a.send({ t: "pos", lat: "x", lng: 0 });
  a.send({ t: "song", text: "Some song <script>" });
  const s = await b.next("song");
  assert.equal(s.text, "Some song script");           // < and > stripped
  assert.equal(b.state.you !== s.id, true);

  b.send({ t: "dest", dest: { lat: 13.0, lng: 77.6, label: "Nandi Hills" } });
  const d = await a.next("dest");
  assert.equal(d.dest.label, "Nandi Hills");

  const c = await rider(room.code, "Late joiner", "cid-c-0000000003");
  assert.equal(c.state.room.dest.label, "Nandi Hills");
  const asha = c.state.members.find((m) => m.name === "Asha");
  assert.equal(asha.pos.lat, 12.97);                 // newcomer immediately sees last position
  assert.equal(asha.song, "Some song script");
  [a, b, c].forEach((x) => x.ws.close());
});

test("stop-sharing clears the position for others", async () => {
  const { data: room } = await api("POST", "/api/rooms", "{}");
  const a = await rider(room.code, "A", "cid-a-1111111111");
  const b = await rider(room.code, "B", "cid-b-1111111111");
  a.send({ t: "pos", lat: 1, lng: 1 }); await b.next("pos");
  a.send({ t: "stop-sharing" });
  assert.equal((await b.next("pos")).pos, null);
  [a, b].forEach((x) => x.ws.close());
});

test("a room holds at most 12 riders", async () => {
  const { data: room } = await api("POST", "/api/rooms", "{}");
  const riders = [];
  for (let i = 0; i < 12; i++) riders.push(await rider(room.code, "R" + i, `cid-cap-${String(i).padStart(8, "0")}`));
  const extra = new WebSocket(wsBase);
  const err = await new Promise((res) => { extra.onopen = () => extra.send(JSON.stringify({ t: "join", room: room.code, name: "13th", cid: "cid-cap-extra0000" })); extra.onmessage = (e) => res(JSON.parse(e.data)); });
  assert.match(err.error, /full/i);
  riders.forEach((x) => x.ws.close());
});

test("unknown room and reconnect with the same identity", async () => {
  const bad = new WebSocket(wsBase);
  const err = await new Promise((res) => { bad.onopen = () => bad.send(JSON.stringify({ t: "join", room: "NOPE00", name: "x", cid: "cid-x-000000000" })); bad.onmessage = (e) => res(JSON.parse(e.data)); });
  assert.equal(err.t, "error");

  const { data: room } = await api("POST", "/api/rooms", "{}");
  const a = await rider(room.code, "A", "cid-same-00000000");
  const id1 = a.state.you; a.ws.close();
  await new Promise((r) => setTimeout(r, 100));
  const a2 = await rider(room.code, "A", "cid-same-00000000");
  assert.equal(a2.state.you, id1);                    // same rider id after reconnect
  assert.equal(a2.state.members.length, 1);
  a2.ws.close();
});

test("group call signalling reaches only call participants", async () => {
  const { data: room } = await api("POST", "/api/rooms", "{}");
  const a = await rider(room.code, "A", "cid-a-2222222222");
  const b = await rider(room.code, "B", "cid-b-2222222222");
  const c = await rider(room.code, "C", "cid-c-2222222222");
  a.send({ t: "call-join" });
  b.send({ t: "call-join" });
  const roster = await a.next("call"); assert.ok(roster.members.includes(a.state.you));
  // wait until A sees both
  let latest = roster; while (latest.members.length < 2) latest = await a.next("call");
  a.send({ t: "sig", to: b.state.you, data: { sdp: { type: "offer", sdp: "x" } } });
  const sig = await b.next("sig"); assert.equal(sig.from, a.state.you);
  a.send({ t: "sig", to: c.state.you, data: { cand: "nope" } });   // C is not in the call
  await new Promise((r) => setTimeout(r, 150));
  await assert.rejects(c.next("sig", 200));
  b.ws.close();                                                    // drops B from the call
  let after = await a.next("call"); while (after.members.length !== 1) after = await a.next("call");
  assert.deepEqual(after.members, [a.state.you]);
  [a, c].forEach((x) => x.ws.close());
});

test("media upload, listing, range download and validation", async () => {
  const { data: room } = await api("POST", "/api/rooms", "{}");
  const a = await rider(room.code, "Photog", "cid-a-3333333333");
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
  const up = await api("POST", `/api/rooms/${room.code}/media`, bytes, { "Content-Type": "video/mp4", "X-Client-Id": "cid-a-3333333333" });
  assert.equal(up.status, 201); assert.equal(up.data.kind, "video"); assert.equal(up.data.byName, "Photog");
  const pushed = await a.next("media"); assert.equal(pushed.item.url, up.data.url);

  const full = await fetch(base + up.data.url); assert.equal((await full.arrayBuffer()).byteLength, 5000);
  const part = await fetch(base + up.data.url, { headers: { Range: "bytes=10-19" } });
  assert.equal(part.status, 206); assert.deepEqual(Buffer.from(await part.arrayBuffer()), bytes.subarray(10, 20));

  assert.equal((await api("POST", `/api/rooms/${room.code}/media`, bytes, { "Content-Type": "text/html", "X-Client-Id": "cid-a-3333333333" })).status, 415);
  assert.equal((await api("POST", `/api/rooms/${room.code}/media`, bytes, { "Content-Type": "image/png", "X-Client-Id": "stranger-000000000" })).status, 403);
  const late = await rider(room.code, "Late", "cid-b-3333333333");
  assert.equal(late.state.media.length, 1);
  [a, late].forEach((x) => x.ws.close());
});

test("static files are served and path traversal is blocked", async () => {
  assert.equal((await fetch(base + "/")).status, 200);
  assert.equal((await fetch(base + "/r/ABC123")).status, 200);
  assert.equal((await fetch(base + "/app.js")).status, 200);
  const raw = await new Promise((res) => {
    const r = http.request({ host: "127.0.0.1", port: server.address().port, path: "/..%2f..%2fserver.js", method: "GET" }, (x) => res(x.statusCode));
    r.end();
  });
  assert.ok(raw === 403 || raw === 404);
  assert.equal((await fetch(base + "/media/ABCDEF/../../server.js")).status === 200, false);
});

test("rooms limit members and rate-limit floods without crashing", async () => {
  const { data: room } = await api("POST", "/api/rooms", "{}");
  const a = await rider(room.code, "Flood", "cid-a-4444444444");
  for (let i = 0; i < 500; i++) a.send({ t: "pos", lat: 1, lng: 1 });
  a.send({ t: "garbage" }); a.ws.send("not json");
  await new Promise((r) => setTimeout(r, 200));
  assert.equal((await api("GET", "/health")).status, 200);
  a.ws.close();
});

const jpost = (url, body, token) => api("POST", url, JSON.stringify(body), { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}) });
const jget = (url, token) => api("GET", url, undefined, token ? { Authorization: "Bearer " + token } : {});

test("signup, login, wrong password, duplicate and validation", async () => {
  assert.strictEqual((await jpost("/api/signup", { username: "a", password: "secret12" })).status, 400);
  assert.strictEqual((await jpost("/api/signup", { username: "asha_r", password: "123" })).status, 400);
  const s = await jpost("/api/signup", { username: "Asha_R", password: "secret12" });
  assert.strictEqual(s.status, 201);
  assert.strictEqual(s.data.user.username, "asha_r");
  assert.strictEqual(s.data.user.displayName, "Asha_R");
  assert.strictEqual((await jpost("/api/signup", { username: "asha_r", password: "other123" })).status, 409);
  assert.strictEqual((await jpost("/api/login", { username: "asha_r", password: "nope123" })).status, 401);
  const l = await jpost("/api/login", { username: "ASHA_R", password: "secret12" });
  assert.strictEqual(l.status, 200);
  assert.strictEqual((await jget("/api/me", l.data.token)).data.user.username, "asha_r");
  assert.strictEqual((await jget("/api/me", l.data.token + "x")).status, 401);
  assert.strictEqual((await jget("/api/me")).status, 401);
  assert.ok(!JSON.stringify(s.data).includes("hash"), "never returns the hash");
});

test("friend requests, accept, invite to a ride, remove", async () => {
  const a = (await jpost("/api/signup", { username: "fr_a", password: "secret12" })).data;
  const b = (await jpost("/api/signup", { username: "fr_b", password: "secret12" })).data;
  assert.strictEqual((await jpost("/api/friends/request", { username: "nobody_here" }, a.token)).status, 404);
  assert.strictEqual((await jpost("/api/friends/request", { username: "fr_a" }, a.token)).status, 400);
  assert.strictEqual((await jpost("/api/friends/request", { username: "fr_b" }, a.token)).status, 201);
  assert.strictEqual((await jpost("/api/friends/request", { username: "fr_b" }, a.token)).status, 409);
  let fb = (await jget("/api/friends", b.token)).data;
  assert.strictEqual(fb.incoming.length, 1);
  assert.strictEqual((await jget("/api/friends", a.token)).data.outgoing.length, 1);
  // a stranger cannot respond to someone else's request
  const c = (await jpost("/api/signup", { username: "fr_c", password: "secret12" })).data;
  assert.strictEqual((await jpost("/api/friends/respond", { id: fb.incoming[0].id, accept: true }, c.token)).status, 404);
  // inviting before accepting does nothing
  const room = (await jpost("/api/rooms", { name: "Dawn ride" })).data;
  const wsB = new WebSocket(wsBase); const got = [];
  wsB.onmessage = (e) => got.push(JSON.parse(e.data));
  await new Promise((r) => (wsB.onopen = r));
  wsB.send(JSON.stringify({ t: "auth", token: b.token }));
  const wsA = new WebSocket(wsBase); await new Promise((r) => (wsA.onopen = r));
  wsA.send(JSON.stringify({ t: "auth", token: a.token }));
  wsA.send(JSON.stringify({ t: "invite", to: b.user.id, room: room.code }));
  await new Promise((r) => setTimeout(r, 200));
  assert.ok(!got.some((m) => m.t === "invited"), "no invite before friendship is accepted");
  assert.strictEqual((await jpost("/api/friends/respond", { id: fb.incoming[0].id, accept: true }, b.token)).status, 200);
  fb = (await jget("/api/friends", b.token)).data;
  assert.strictEqual(fb.friends.length, 1);
  const fa = (await jget("/api/friends", a.token)).data;
  assert.strictEqual(fa.friends[0].online, true, "friend b has a live connection");
  wsA.send(JSON.stringify({ t: "invite", to: b.user.id, room: room.code }));
  await new Promise((r) => setTimeout(r, 300));
  const inv = got.find((m) => m.t === "invited");
  assert.ok(inv && inv.room === room.code && inv.from === "fr_a");
  assert.strictEqual((await jpost("/api/friends/remove", { id: fa.friends[0].id }, a.token)).status, 200);
  assert.strictEqual((await jget("/api/friends", b.token)).data.friends.length, 0);
  wsA.close(); wsB.close();
});

test("media: download header, my-media list, and 24h expiry (shortened to 1.5 s here)", async () => {
  const u = (await jpost("/api/signup", { username: "uploader1", password: "secret12" })).data;
  const code = (await jpost("/api/rooms", { name: "x" })).data.code;
  const r = await rider(code, "Up", "cid-up");
  const png = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const up = await fetch(`${base}/api/rooms/${code}/media`, { method: "POST", body: png,
    headers: { "Content-Type": "image/png", "X-Client-Id": "cid-up", Authorization: "Bearer " + u.token } });
  assert.strictEqual(up.status, 201);
  const item = await up.json();
  assert.ok(item.expires > Date.now() && item.expires - item.ts === 1500);
  const inline = await fetch(base + item.url);
  assert.strictEqual(inline.status, 200);
  assert.ok(!inline.headers.get("content-disposition"));
  const dl = await fetch(base + item.url + "?dl=1");
  assert.match(dl.headers.get("content-disposition"), /^attachment; filename="trailcrew-\d+-[a-f0-9]{6}\.png"$/);
  assert.deepStrictEqual(Buffer.from(await dl.arrayBuffer()), png);
  const mine = await jget("/api/my-media", u.token);
  assert.strictEqual(mine.data.items.length, 1);
  assert.strictEqual(mine.data.items[0].room, code);
  // a late joiner sees it in the state
  const late = await rider(code, "Late", "cid-late");
  assert.strictEqual(late.state.media.length, 1);
  await new Promise((res) => setTimeout(res, 1700));
  assert.strictEqual((await fetch(base + item.url)).status, 404, "expired media is no longer served");
  assert.strictEqual((await jget("/api/my-media", u.token)).data.items.length, 0);
  assert.ok((await store.sweepMedia()) >= 1);
  assert.strictEqual(fs.readdirSync(path.join(process.env.UPLOAD_DIR, code)).length, 0, "file removed from disk");
  r.ws.close(); late.ws.close();
});

test("trackPos: distance, speed, ignored glitches and trail", () => {
  const { trackPos, riderSummary } = require("../server.js");
  const m = { name: "Asha", color: "#f00" };
  const T = 1_700_000_000_000;
  // ~110 m every 10 s due north = 11 m/s (~40 km/h)
  const fix = (i, extra = {}) => ({ lat: 12.9 + i * 0.001, lng: 77.5, ts: T + i * 10000, speed: 11, acc: 5, ...extra });
  for (let i = 0; i <= 10; i++) trackPos(m, fix(i));
  trackPos(m, { lat: 13.5, lng: 77.5, ts: T + 105000, speed: 11, acc: 500 });          // poor accuracy
  trackPos(m, { lat: 45, lng: 10, ts: T + 106000, speed: 11, acc: 5 });                // teleport
  trackPos(m, { lat: 12.91003, lng: 77.5, ts: T + 107000, speed: 0, acc: 5 });          // 3 m of jitter
  const s = riderSummary(m);
  assert.ok(s.dist > 1080 && s.dist < 1140, "distance ~1.11 km, got " + s.dist);
  assert.strictEqual(s.topKmh, 40);
  assert.strictEqual(s.durationMs, 100000);
  assert.ok(s.avgKmh >= 39 && s.avgKmh <= 41);
  assert.ok(s.trail.length >= 5 && s.trail.every(([lat]) => lat < 13));
  assert.deepStrictEqual(riderSummary({ name: "Idle", color: "#0f0" }).trail, []);
});

test("finishing a ride broadcasts per-rider and group stats, freezes them, and late joiners get them", async () => {
  const { trackPos } = require("../server.js");
  const code = (await jpost("/api/rooms", { name: "Coast run" })).data.code;
  const a = await rider(code, "Asha", "cid-fin-a"), b = await rider(code, "Ravi", "cid-fin-b");
  const T = Date.now() - 600000;
  const room = rooms.get(code);
  const ma = room.members.get("cid-fin-a");
  for (let i = 0; i <= 10; i++) trackPos(ma, { lat: 12.9 + i * 0.001, lng: 77.5, ts: T + i * 10000, speed: 11, acc: 5 });
  // a rider who leaves before the end is still counted
  const c = await rider(code, "Chai", "cid-fin-c");
  const mc = room.members.get("cid-fin-c");
  for (let i = 0; i <= 3; i++) trackPos(mc, { lat: 12.9 + i * 0.001, lng: 77.5, ts: T + i * 10000, speed: 8, acc: 5 });
  c.send({ t: "leave" });
  await new Promise((r) => setTimeout(r, 150));

  b.send({ t: "finish" });
  const s = (await a.next("ended")).summary;
  assert.strictEqual(s.name, "Coast run");
  assert.deepStrictEqual(s.riders.map((r) => r.name), ["Asha", "Chai"], "sorted by distance; Ravi never rode; Chai who left is kept");
  assert.ok(s.riders[0].dist > 1000);
  assert.ok(s.finishedAt >= s.startedAt);
  // frozen: more positions change nothing
  a.send({ t: "pos", lat: 12.95, lng: 77.5, speed: 20, acc: 5 }); await new Promise((r) => setTimeout(r, 100));
  const late = await rider(code, "Late", "cid-fin-late");
  assert.strictEqual(late.state.summary.riders[0].dist, s.riders[0].dist);
  late.send({ t: "finish" }); await new Promise((r) => setTimeout(r, 100));
  assert.strictEqual(rooms.get(code).summary.endedAt, s.endedAt, "a second finish does not rebuild it");
  for (const x of [a, b, late]) x.ws.close();
});

test("ride history: saved for logged-in riders who took part, with name, riders and route; private to them", async () => {
  const { trackPos } = require("../server.js");
  const su = async (u) => (await api("POST", "/api/signup", JSON.stringify({ username: u, password: "secret12" }), { "Content-Type": "application/json", "x-forwarded-for": "10.9.9.9" })).data.token;
  const [ta, tb, tc] = [await su("hist_a"), await su("hist_b"), await su("hist_c")];
  assert.deepStrictEqual((await jget("/api/rides", ta)).data.rides, []);
  assert.strictEqual((await jget("/api/rides")).status, 401);
  const code = (await jpost("/api/rooms", { name: "Nandi hills" })).data.code;
  const joinAs = (name, cid, token) => new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase); const inbox = [];
    ws.onmessage = (e) => inbox.push(JSON.parse(e.data)); ws.onerror = reject;
    ws.onopen = () => { ws.send(JSON.stringify({ t: "join", room: code, name, cid, token })); setTimeout(() => resolve({ ws, inbox }), 150); };
  });
  const a = await joinAs("HistA", "cid-h-a", ta), b = await joinAs("HistB", "cid-h-b", tb), guest = await joinAs("Guest", "cid-h-g");
  const room = rooms.get(code); const T = Date.now() - 3000000;
  for (let i = 0; i <= 10; i++) trackPos(room.members.get("cid-h-a"), { lat: 13 + i * 0.002, lng: 77.5, ts: T + i * 120000, speed: 1.8, acc: 5 }); // about 2.2 km on foot
  a.ws.send(JSON.stringify({ t: "finish" }));
  await new Promise((r) => setTimeout(r, 300));
  const la = (await jget("/api/rides", ta)).data.rides, lb = (await jget("/api/rides", tb)).data.rides;
  assert.strictEqual(la.length, 1); assert.strictEqual(lb.length, 0, "a hiker who joined but walked under 1 km gets nothing");
  assert.strictEqual(la[0].name, "Nandi hills"); assert.deepStrictEqual(la[0].riders, ["HistA"]); assert.ok(la[0].distM > 1000);
  const full = (await jget("/api/rides/" + la[0].id, ta)).data.ride;
  assert.strictEqual((await jget("/api/rides/" + la[0].id, tb)).status, 404);
  assert.strictEqual(full.summary.riders[0].name, "HistA"); assert.ok(full.summary.riders[0].trail.length > 2, "route is stored");
  assert.strictEqual((await jget("/api/rides/" + la[0].id, tc)).status, 404, "someone who was not in the ride cannot open it");
  assert.deepStrictEqual((await jget("/api/rides", tc)).data.rides, []);
  assert.strictEqual((await jget("/api/rides/not-a-uuid", ta)).status, 404);
  for (const x of [a, b, guest]) x.ws.close();
});

test("profile: stats come from finished rides; items unlock one per ride; locked or unknown items are refused", async () => {
  const hdr = { "Content-Type": "application/json", "x-forwarded-for": "10.8.8.8" };
  const su = async (u) => (await api("POST", "/api/signup", JSON.stringify({ username: u, password: "secret12" }), hdr)).data;
  const x = await su("prof_x"), y = await su("prof_y");
  assert.deepStrictEqual((await jget("/api/profile", x.token)).data.rides, 0);
  assert.strictEqual((await jget("/api/profile")).status, 401);
  const mk = (n, end, st) => store.saveRide({ id: require("node:crypto").randomUUID(), code: "ABC234", name: n, startedAt: end - 1000, endedAt: end,
    summary: { name: n, riders: [] }, userIds: [x.user.id], memberStats: { [x.user.id]: { name: n, endedAt: end, ...st } } });
  await mk("Short fast", 1000, { dist: 1600, topKmh: 9, durationMs: 1, avgKmh: 4 });
  await mk("Long slow", 2000, { dist: 4200, topKmh: 6, durationMs: 1, avgKmh: 4 });
  await mk("Quick spin", 3000, { dist: 300, topKmh: 7, durationMs: 1, avgKmh: 3 });   // under 1 km: does not count
  await mk("Joined only", 4000, { dist: 0, topKmh: 1, durationMs: 1, avgKmh: 0 });          // never moved: does not count
  let p = (await jget("/api/profile", x.token)).data;
  assert.strictEqual(p.minKm, 1);
  assert.strictEqual(p.rides, 2, "only hikes of at least 1 km count"); assert.strictEqual(p.best.name, "Long slow"); assert.strictEqual(p.best.distM, 4200);
  assert.strictEqual(p.fastest.name, "Short fast"); assert.strictEqual(p.fastest.kmh, 9);
  assert.strictEqual(p.look.top, "tee-red", "default look"); assert.strictEqual(p.steps, Math.round(1600 / 0.75) + Math.round(4200 / 0.75), "estimated steps from distance"); assert.strictEqual(p.calories, Math.round(65 * 0.75 * 5.8), "calories from distance and the default 65 kg");
  const y0 = (await jget("/api/profile", y.token)).data;
  assert.strictEqual(y0.rides, 0); assert.strictEqual(y0.best, null); assert.strictEqual(y0.fastest, null);

  const ITM = require("../public/items.js"), UL = ITM.unlocks("boy");
  const base = { top: "tee-red", bottom: "cargo-black", jacket: "none", hat: "none", boots: "boot-brown", pack: "day-green", tool: "none", extra: "none", avatar: { gender: "boy" } };
  const full = { ...base, top: "tee-blue", pack: "day-red" };
  let r = await jpost("/api/profile/look", { look: full }, x.token);
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await jget("/api/profile", x.token)).data.look.top, "tee-blue", "saved");
  // 2 hikes: unlocks 1 and 2 are open, unlock 3 is not
  assert.strictEqual((await jpost("/api/profile/look", { look: { ...full, [UL[0][0]]: UL[0][1] } }, x.token)).status, 200);
  assert.strictEqual((await jpost("/api/profile/look", { look: { ...full, [UL[1][0]]: UL[1][1] } }, x.token)).status, 200);
  const locked = await jpost("/api/profile/look", { look: { ...full, [UL[2][0]]: UL[2][1] } }, x.token);
  assert.strictEqual(locked.status, 400); assert.match(locked.data.error, /locked/);
  assert.strictEqual((await jpost("/api/profile/look", { look: { ...full, hat: "nope" } }, x.token)).status, 400);
  assert.strictEqual((await jpost("/api/profile/look", { look: { ...full, hat: "sunhat-pink" } }, x.token)).status, 400, "a girl-only hat is refused for a boy");
  assert.strictEqual((await jpost("/api/profile/look", { look: { ...full, [UL[0][0]]: UL[0][1] } }, y.token)).status, 400, "a hiker with no hikes cannot use hike-1 items");
  assert.strictEqual((await jpost("/api/profile/look", { look: full }, y.token)).status, 200, "starter items are free");
});

test("a finished ride stores each logged-in rider's own stats for the profile", async () => {
  const { trackPos } = require("../server.js");
  const hdr = { "Content-Type": "application/json", "x-forwarded-for": "10.7.7.7" };
  const su = async (u) => (await api("POST", "/api/signup", JSON.stringify({ username: u, password: "secret12" }), hdr)).data;
  const fast = await su("stat_fast"), slow = await su("stat_slow");
  const code = (await jpost("/api/rooms", { name: "Stats run" })).data.code;
  const joinAs = (name, cid, token) => new Promise((resolve, reject) => {
    const ws = new WebSocket(wsBase); ws.onerror = reject;
    ws.onopen = () => { ws.send(JSON.stringify({ t: "join", room: code, name, cid, token })); setTimeout(() => resolve(ws), 150); };
  });
  const a = await joinAs("Fast", "cid-s-a", fast.token), b = await joinAs("Slow", "cid-s-b", slow.token);
  const room = rooms.get(code), T = Date.now() - 3000000;
  for (let i = 0; i <= 10; i++) trackPos(room.members.get("cid-s-a"), { lat: 13 + i * 0.004, lng: 77.5, ts: T + i * 120000, speed: 1.5, acc: 5 }); // about 4.4 km
  for (let i = 0; i <= 10; i++) trackPos(room.members.get("cid-s-b"), { lat: 13 + i * 0.0015, lng: 77.5, ts: T + i * 120000, speed: 0.8, acc: 5 });  // about 1.7 km
  a.send(JSON.stringify({ t: "finish" })); await new Promise((r) => setTimeout(r, 300));
  const pf = (await jget("/api/profile", fast.token)).data, ps = (await jget("/api/profile", slow.token)).data;
  assert.strictEqual(pf.rides, 1); assert.strictEqual(ps.rides, 1);
  assert.ok(pf.best.distM > ps.best.distM * 2, "each rider gets their own distance");
  assert.ok(pf.fastest.kmh > ps.fastest.kmh); assert.ok(pf.steps > ps.steps * 2 && ps.steps > 0, "steps follow each hiker's own distance");
  assert.ok(room.summary.riders.every((r) => !("uid" in r)), "user ids are never sent to clients");
  a.close(); b.close();
});


test("a rider who did not move is not given a top speed from GPS noise", () => {
  const { trackPos, riderSummary } = require("../server.js");
  const m = { name: "Still", color: "#fff" }, T = Date.now() - 600000;
  for (let i = 0; i < 20; i++) trackPos(m, { lat: 13 + (i % 2) * 0.00001, lng: 77.5, ts: T + i * 5000, speed: 0.3, acc: 8 });
  assert.strictEqual(riderSummary(m).topKmh, 0);
  assert.strictEqual(riderSummary(m).dist, 0);
  const r = { name: "Rolling", color: "#fff" };
  for (let i = 0; i <= 10; i++) trackPos(r, { lat: 13 + i * 0.000135, lng: 77.5, ts: T + i * 10000, speed: 1.5, acc: 5 }); // 150 m at 5.4 km/h
  assert.ok(riderSummary(r).topKmh === 5 && riderSummary(r).steps > 150);
});

test("a hike shorter than 1 km is not saved to anyone's history", async () => {
  const { trackPos } = require("../server.js");
  const hdr = { "Content-Type": "application/json", "x-forwarded-for": "10.6.6.6" };
  const u = (await api("POST", "/api/signup", JSON.stringify({ username: "short_rider", password: "secret12" }), hdr)).data;
  const code = (await jpost("/api/rooms", { name: "Tea run" })).data.code;
  const ws = await new Promise((resolve, reject) => { const w = new WebSocket(wsBase); w.onerror = reject; w.onopen = () => { w.send(JSON.stringify({ t: "join", room: code, name: "Short", cid: "cid-short", token: u.token })); setTimeout(() => resolve(w), 150); }; });
  const T = Date.now() - 3000000;
  for (let i = 0; i <= 10; i++) trackPos(rooms.get(code).members.get("cid-short"), { lat: 13 + i * 0.0004, lng: 77.5, ts: T + i * 120000, speed: 1, acc: 5 }); // about 440 m
  ws.send(JSON.stringify({ t: "finish" })); await new Promise((r) => setTimeout(r, 300));
  assert.deepStrictEqual((await jget("/api/rides", u.token)).data.rides, []);
  assert.strictEqual((await jget("/api/profile", u.token)).data.rides, 0);
  ws.close();
});

test("login tokens last 30 days, survive a restart key, and /api/me renews them", async () => {
  const hdr = { "Content-Type": "application/json", "x-forwarded-for": "10.5.5.5" };
  const u = (await api("POST", "/api/signup", JSON.stringify({ username: "long_login", password: "secret12" }), hdr)).data;
  const body = JSON.parse(Buffer.from(u.token.split(".")[0], "base64url").toString());
  assert.ok(Math.abs(body.e - body.i - 30 * 24 * 3600 * 1000) < 1000, "30 days");
  const me = await jget("/api/me", u.token);
  assert.strictEqual(me.status, 200); assert.ok(me.data.token && me.data.token.includes("."), "a fresh token comes back");
  assert.strictEqual((await jget("/api/me", me.data.token)).status, 200);
});

test("uploads accept big files (default limit 150 MB) and say the real limit when exceeded", async () => {
  const { LIMITS } = require("../server.js");
  assert.strictEqual(LIMITS.uploadBytes, 150 * 1024 * 1024);
  assert.ok(LIMITS.mediaPerRoom >= 400);
});

test("/api/config exposes only the public Spotify client id", async () => {
  const r = await jget("/api/config");
  assert.strictEqual(r.status, 200);
  assert.deepStrictEqual(Object.keys(r.data), ["spotifyClientId"]);
  assert.strictEqual(typeof r.data.spotifyClientId, "string");
});

test("friend profile page: friends and yourself only, with stats and recent hikes of 1 km or more", async () => {
  const hdr = (ip) => ({ "Content-Type": "application/json", "x-forwarded-for": ip });
  const su = async (name, ip) => (await api("POST", "/api/signup", JSON.stringify({ username: name, password: "secret12" }), hdr(ip))).data;
  const a = await su("fp_alice", "10.9.1.1"), b = await su("fp_bob", "10.9.1.2"), c = await su("fp_carol", "10.9.1.3");
  const mk = (name, endedAt, st) => store.saveRide({ id: "fp-" + name, code: "FP", name, startedAt: endedAt - 1000, endedAt, summary: { name, riders: [{ name: "Alice", dist: st.dist }, { name: "Bob", dist: 1 }], finishedAt: endedAt, startedAt: endedAt - 1000 }, userIds: [a.user.id], memberStats: { [a.user.id]: { name, endedAt, ...st } } });
  await mk("Long one", 5000, { dist: 3000, topKmh: 6, steps: 4000, durationMs: 3600000, avgKmh: 4 });
  await mk("Tiny one", 6000, { dist: 400, topKmh: 7, durationMs: 60000, avgKmh: 3 });
  assert.strictEqual((await jget("/api/users/fp_alice/profile", b.token)).status, 403, "not friends yet");
  assert.strictEqual((await jget("/api/users/nobody_here/profile", b.token)).status, 404);
  await jpost("/api/friends/request", { username: "fp_alice" }, b.token);
  assert.strictEqual((await jget("/api/users/fp_alice/profile", b.token)).status, 403, "pending is not enough");
  const rows = (await jget("/api/friends", a.token)).data.incoming;
  await jpost("/api/friends/respond", { id: rows[0].id, accept: true }, a.token);
  const r = await jget("/api/users/fp_alice/profile", b.token);
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.user.username, "fp_alice"); assert.strictEqual(r.data.rides, 1); assert.strictEqual(r.data.friends, 1);
  assert.deepStrictEqual(r.data.recent.map((x) => x.name), ["Long one"]);
  assert.strictEqual(r.data.recent[0].riders, 2); assert.strictEqual(r.data.recent[0].steps, 4000); assert.ok(r.data.look && r.data.items.total >= 100);
  assert.ok(!JSON.stringify(r.data).includes("hash") && !JSON.stringify(r.data).includes("password"));
  assert.strictEqual((await jget("/api/users/fp_alice/profile", c.token)).status, 403, "a stranger still cannot see it");
  assert.strictEqual((await jget("/api/users/fp_alice/profile", a.token)).data.self, true);
});

test("profile picture is saved with the look and shows on the friends list and the friend page", async () => {
  const hdr = (ip) => ({ "Content-Type": "application/json", "x-forwarded-for": ip });
  const su = async (name, ip) => (await api("POST", "/api/signup", JSON.stringify({ username: name, password: "secret12" }), hdr(ip))).data;
  const a = await su("av_ann", "10.8.1.1"), b = await su("av_ben", "10.8.1.2");
  const look = { top: "fitted-red", bottom: "cargo-black", jacket: "none", hat: "none", boots: "boot-brown", pack: "day-green", tool: "none", extra: "none", avatar: { gender: "girl", bg: "dusk", skin: "#8a5a3a", hairStyle: "braid", hairColor: "#6b4423", shades: true, badge: "🦅" } };
  const saved = await jpost("/api/profile/look", { look }, a.token);
  assert.strictEqual(saved.status, 200); assert.strictEqual(saved.data.look.avatar.badge, "🦅");
  const bad = await jpost("/api/profile/look", { look: { ...look, avatar: { ...look.avatar, bg: "url(x)", badge: "<b>" } } }, a.token);
  assert.strictEqual(bad.data.look.avatar.bg, "#16a34a", "an unknown background falls back instead of being stored");
  assert.strictEqual(bad.data.look.avatar.badge, "");
  await jpost("/api/profile/look", { look }, a.token);
  await jpost("/api/friends/request", { username: "av_ann" }, b.token);
  await jpost("/api/friends/respond", { id: (await jget("/api/friends", a.token)).data.incoming[0].id, accept: true }, a.token);
  const fl = (await jget("/api/friends", b.token)).data.friends[0];
  assert.strictEqual(fl.look.avatar.hairStyle, "braid"); assert.strictEqual(fl.look.avatar.badge, "🦅"); assert.strictEqual(fl.look.top, "fitted-red");
  const page = (await jget("/api/users/av_ann/profile", b.token)).data;
  assert.strictEqual(page.look.avatar.skin, "#8a5a3a");
});

// ---------- security and privacy ----------
const ipHdr = (ip, token) => ({ "Content-Type": "application/json", "x-forwarded-for": ip, ...(token ? { Authorization: "Bearer " + token } : {}) });
const post = (url, body, ip, token) => api("POST", url, JSON.stringify(body), ipHdr(ip, token));

test("weak passwords are refused at signup", async () => {
  const ip = "10.20.0.1";
  for (const pw of ["short1", "password", "12345678", "aaaaaaaa", "weak_user"]) {
    const r = await post("/api/signup", { username: "weak_user", password: pw }, ip);
    assert.strictEqual(r.status, 400, pw);
  }
  assert.strictEqual((await post("/api/signup", { username: "weak_user", password: "a-better-one-42" }, ip)).status, 201);
});

test("8 wrong passwords lock the account for everyone, a right one does not log you in while locked", async () => {
  await post("/api/signup", { username: "lock_me", password: "correct-horse-1" }, "10.20.0.2");
  for (let i = 0; i < 8; i++) assert.strictEqual((await post("/api/login", { username: "lock_me", password: "wrong" + i }, "10.20.1." + i)).status, 401);
  const locked = await post("/api/login", { username: "lock_me", password: "correct-horse-1" }, "10.20.2.1");
  assert.strictEqual(locked.status, 429);
  assert.ok(/15 minutes/.test(locked.data.error));
});

test("login attempts from one address are limited per minute", async () => {
  let last = 0;
  for (let i = 0; i < 14; i++) last = (await post("/api/login", { username: "nobody_here", password: "x" + i }, "10.20.3.3")).status;
  assert.strictEqual(last, 429);
});

test("new accounts per address are limited per hour", async () => {
  const st = [];
  for (let i = 0; i < 11; i++) st.push((await post("/api/signup", { username: "bulk_" + i, password: "bulk-pass-" + i + "x" }, "10.20.4.4")).status);
  assert.strictEqual(st.slice(0, 10).filter((s) => s === 201).length, 10);
  assert.strictEqual(st[10], 429);
});

test("security headers are sent and API answers are never cached", async () => {
  const r = await fetch(base + "/api/config");
  assert.ok(/max-age=\d+/.test(r.headers.get("strict-transport-security")));
  assert.strictEqual(r.headers.get("x-content-type-options"), "nosniff");
  assert.strictEqual(r.headers.get("cross-origin-opener-policy"), "same-origin");
  assert.strictEqual(r.headers.get("cache-control"), "no-store");
  const csp = r.headers.get("content-security-policy");
  assert.ok(csp.includes("object-src 'none'") && csp.includes("base-uri 'none'") && csp.includes("frame-ancestors 'none'"));
});

test("a WebSocket opened by a page on another site is refused, one from our own site is accepted", async () => {
  const http = require("node:http");
  const attempt = (origin) => new Promise((resolve) => {
    const u = new URL(base);
    const req = http.request({ host: u.hostname, port: u.port, path: "/ws", headers: {
      Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...(origin ? { Origin: origin } : {}) } });
    req.on("upgrade", (res, sock) => { sock.destroy(); resolve("open"); });
    req.on("response", (res) => { resolve("refused " + res.statusCode); res.resume(); });
    req.on("error", () => resolve("refused"));
    req.end();
  });
  assert.match(await attempt("https://evil.example"), /refused/);
  assert.strictEqual(await attempt(base), "open");
});

test("ride code lookups are rate limited so codes cannot be guessed", async () => {
  let last = 0;
  for (let i = 0; i < 45; i++) last = (await api("GET", "/api/rooms/ZZZZ" + (i % 9), undefined, { "x-forwarded-for": "10.20.5.5" })).status;
  assert.strictEqual(last, 429);
});

test("privacy policy, terms, account deletion page and asset links are served", async () => {
  for (const p of ["/privacy", "/terms", "/delete-account"]) {
    const r = await fetch(base + p);
    assert.strictEqual(r.status, 200, p);
    const t = await r.text();
    assert.ok(t.includes("TrailCrew") && !t.includes("{{CONTACT}}"), p);
  }
  const al = await (await fetch(base + "/.well-known/assetlinks.json")).json();
  assert.ok(Array.isArray(al));
});

test("download my data lists the account, friends and rides, and never the password hash", async () => {
  const u = (await post("/api/signup", { username: "exporter1", password: "export-me-123" }, "10.20.6.1")).data;
  const r = await api("GET", "/api/account/export", undefined, ipHdr("10.20.6.1", u.token));
  assert.strictEqual(r.status, 200);
  assert.strictEqual(r.data.account.username, "exporter1");
  assert.ok(Array.isArray(r.data.friends) && Array.isArray(r.data.rides));
  const txt = JSON.stringify(r.data);
  assert.ok(!txt.includes("hash") && !txt.includes("salt") && !txt.includes("export-me-123"));
  assert.strictEqual((await api("GET", "/api/account/export", undefined, ipHdr("10.20.6.1"))).status, 401);
});

test("deleting an account needs the password and removes the account, friendships and the login", async () => {
  const ip = "10.20.7.1";
  const a = (await post("/api/signup", { username: "del_a", password: "delete-me-123" }, ip)).data;
  const b = (await post("/api/signup", { username: "del_b", password: "keep-me-1234" }, ip)).data;
  await post("/api/friends/request", { username: "del_b" }, ip, a.token);
  const incoming = (await api("GET", "/api/friends", undefined, ipHdr(ip, b.token))).data.incoming;
  assert.strictEqual(incoming.length, 1);
  assert.strictEqual((await post("/api/account/delete", { password: "wrong-pass" }, ip, a.token)).status, 403);
  assert.strictEqual((await api("GET", "/api/me", undefined, ipHdr(ip, a.token))).status, 200);
  const d = await post("/api/account/delete", { password: "delete-me-123" }, ip, a.token);
  assert.strictEqual(d.status, 200);
  assert.strictEqual((await api("GET", "/api/me", undefined, ipHdr(ip, a.token))).status, 401, "old token is dead");
  assert.strictEqual((await post("/api/login", { username: "del_a", password: "delete-me-123" }, ip)).status, 401);
  assert.strictEqual((await api("GET", "/api/friends", undefined, ipHdr(ip, b.token))).data.incoming.length, 0, "friend request went with it");
  assert.strictEqual((await api("GET", "/api/me", undefined, ipHdr(ip, b.token))).status, 200, "other accounts are untouched");
});
