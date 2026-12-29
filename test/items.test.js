const test = require("node:test");
const assert = require("node:assert");
const R = require("../public/items.js");
const H = require("../public/hike.js");

test("catalog: every slot has free items for both genders, unlock lists cover every locked item once", () => {
  assert.strictEqual(R.SLOTS.length, 8);
  for (const g of R.GENDERS) {
    for (const s of R.SLOTS) assert.ok(R.itemsFor(s.id, g).some((it) => it.free), `${g}/${s.id} has a free item`);
    const list = R.unlocks(g);
    assert.strictEqual(new Set(list.map((u) => u.join("/"))).size, list.length, "no duplicates");
    list.forEach(([slot, id], i) => { assert.ok(R.find(slot, id), `${slot}/${id}`); assert.strictEqual(R.unlockRide(slot, id, g), i + 1); });
    for (const s of R.SLOTS) for (const it of R.itemsFor(s.id, g)) assert.ok(R.unlockRide(s.id, it.id, g) >= 0, `${g} ${s.id}/${it.id} reachable`);
  }
});

test("gendered items: skirts and fitted tops are for girls only, tank tops and joggers for boys only", () => {
  assert.strictEqual(R.unlockRide("bottom", "skort-pink", "boy"), -1);
  assert.ok(R.unlockRide("bottom", "skort-pink", "girl") > 0);
  assert.strictEqual(R.unlockRide("top", "tank-red", "girl"), -1);
  assert.ok(R.unlockRide("top", "hoodie-red", "boy") >= 0 && R.unlockRide("top", "hoodie-red", "girl") >= 0);
});

test("validateLook enforces unlocks and gender; the default looks are valid with no hikes", () => {
  assert.ok(R.validateLook(R.DEFAULT_LOOK, 0).look);
  assert.ok(R.validateLook({ ...R.DEFAULT_LOOK, top: "fitted-red", bottom: "cargo-black", avatar: { gender: "girl" } }, 0).look);
  assert.match(R.validateLook({ ...R.DEFAULT_LOOK, hat: "sunhat-pink" }, 0).error, /not for a boy/);
  assert.match(R.validateLook({ ...R.DEFAULT_LOOK, jacket: "wind-black" }, 0).error, /locked/);
  assert.match(R.validateLook({ ...R.DEFAULT_LOOK, hat: "nope" }, 0).error, /Unknown/);
  const first = R.unlocks("boy")[0];
  assert.match(R.validateLook({ ...R.DEFAULT_LOOK, [first[0]]: first[1] }, 0).error, /locked/);
  assert.ok(R.validateLook({ ...R.DEFAULT_LOOK, [first[0]]: first[1] }, 1).look);
});

test("withDefaults swaps in items that fit the gender and cleanAvatar always returns a valid appearance", () => {
  const l = R.withDefaults({ ...R.DEFAULT_LOOK, top: "tank-red", avatar: { gender: "girl", hairStyle: "spiky" } });
  assert.strictEqual(l.top, "fitted-red");
  assert.strictEqual(l.avatar.hairStyle, "ponytail");
  const a = R.cleanAvatar({ skin: "javascript:x", bg: 5, badge: "<b>", shades: 1 });
  assert.deepStrictEqual([a.skin, a.badge, a.gender], [R.DEFAULT_AVATAR.skin, "", "boy"]);
});

test("hikerSvg produces an svg for every item and avatarSvg for every appearance option", () => {
  for (const g of R.GENDERS) for (const s of R.SLOTS) for (const it of R.itemsFor(s.id, g)) {
    assert.match(R.riderSvg({ [s.id]: it.id, avatar: { gender: g } }), /^<svg[\s\S]*<\/svg>$/);
  }
  for (const g of R.GENDERS) for (const hs of R.AVATAR.hairStyle[g]) assert.match(R.avatarSvg({ avatar: { gender: g, hairStyle: hs } }), /^<svg/);
  for (const bg of R.AVATAR.bg) assert.match(R.avatarSvg({ avatar: { bg } }), /^<svg/);
});

test("hike maths: Naismith's rule, difficulty, climbs and steps", () => {
  const e = H.estimate(10000, 600, 600);
  assert.strictEqual(e.upMin, 180);              // 2 h flat + 1 h for 600 m
  assert.strictEqual(e.steps, Math.round(10000 / 0.75));
  assert.ok(e.downMin < e.upMin);
  assert.strictEqual(H.estimate(5000, 0, 0).upMin, 60);
  assert.deepStrictEqual(H.climbs([100, 101, 150, 140, 200]), { ascent: 110, descent: 10 });
  assert.strictEqual(H.difficulty(2000, 100), "Easy");
  assert.strictEqual(H.difficulty(10000, 1000), "Hard");
  assert.strictEqual(H.fmtDur(185), "3 h 05 min");
});

test("calories, water and weight", () => {
  assert.strictEqual(H.kcalFor(10000, 600, 70), Math.round(70 * (7.5 + 0.94 * 6)));
  assert.strictEqual(H.kcalFor(0, 0, 65), 0);
  assert.strictEqual(H.waterL(180), 1.5);
  assert.strictEqual(R.cleanAvatar({ weight: 5 }).weight, 30);
  assert.strictEqual(R.cleanAvatar({ weight: 999 }).weight, 200);
  assert.strictEqual(R.cleanAvatar({ weight: "abc" }).weight, 65);
  assert.strictEqual(R.cleanAvatar({ weight: 72.4 }).weight, 72);
});
