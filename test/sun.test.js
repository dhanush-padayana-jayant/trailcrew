const test = require("node:test");
const assert = require("node:assert");
const { isDaylight, sunElevation } = require("../public/sun.js");

// Bangalore, 29 December 2026. Sunrise is about 06:40 IST and sunset about 18:10 IST (IST = UTC+5:30).
const BLR = [12.97, 77.59], ist = (h, m = 0) => new Date(Date.UTC(2026, 11, 29, h, m) - 5.5 * 3600 * 1000);

test("Bangalore: day at noon, night at midnight, switching around dawn and dusk", () => {
  assert.ok(isDaylight(...BLR, ist(12)));
  assert.ok(isDaylight(...BLR, ist(16)));
  assert.ok(!isDaylight(...BLR, ist(0)));
  assert.ok(!isDaylight(...BLR, ist(3)));
  assert.ok(!isDaylight(...BLR, ist(20)));
  assert.ok(isDaylight(...BLR, ist(8)));
  assert.ok(!isDaylight(...BLR, ist(5, 30)), "still dark before sunrise");
  assert.ok(isDaylight(...BLR, ist(17, 30)));
});

test("the sun is high at local noon near the equator and far below the horizon at midnight", () => {
  assert.ok(sunElevation(0, 77, ist(12, 10)) > 55);
  assert.ok(sunElevation(0, 77, ist(0, 10)) < -55);
});

test("polar extremes: midsummer sun never sets in Tromso, midwinter sun never rises", () => {
  assert.ok(isDaylight(69.65, 18.96, new Date(Date.UTC(2026, 5, 21, 22, 0))));
  assert.ok(!isDaylight(69.65, 18.96, new Date(Date.UTC(2026, 11, 21, 11, 0))));
});
