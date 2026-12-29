"use strict";
/** Hike planning maths (browser and tests). Naismith's rule: 5 km/h on the flat plus 1 hour for every 600 m climbed. */
(function (root) {
  const STRIDE_M = 0.75;
  const FLAT_KMH = 5, CLIMB_PER_HOUR_M = 600;
  /** Walking time in minutes up, and back down (descent is taken as about 1.5x faster than the climb). */
  function estimate(distM, ascentM, descentM) {
    const flat = (distM / 1000 / FLAT_KMH) * 60, climb = (ascentM / CLIMB_PER_HOUR_M) * 60;
    const up = Math.round(flat + climb);
    const down = Math.round(((distM / 1000 / FLAT_KMH) * 60 + ((descentM != null ? descentM : ascentM) / 1000) * 3) / 1.15);
    return { upMin: up, downMin: Math.max(1, down), steps: Math.round(distM / STRIDE_M) };
  }
  /** Rough difficulty from distance and climb. */
  function difficulty(distM, ascentM) {
    const score = distM / 1000 + ascentM / 100;
    return score < 6 ? "Easy" : score < 14 ? "Moderate" : score < 24 ? "Hard" : "Very hard";
  }
  /** Sum of climbs and drops along a list of elevations (small wobbles under 3 m are ignored). */
  function climbs(elev) {
    let up = 0, down = 0, last = elev[0];
    for (let i = 1; i < elev.length; i++) {
      const d = elev[i] - last;
      if (Math.abs(d) < 3) continue;
      if (d > 0) up += d; else down -= d;
      last = elev[i];
    }
    return { ascent: Math.round(up), descent: Math.round(down) };
  }
  /** Energy burnt, in kcal. About 0.75 kcal per kg per km walked, plus the work of lifting the body (about 0.94 kcal per kg per 100 m climbed). A rough estimate. */
  const kcalFor = (distM, ascentM, kg) => Math.round((kg || 65) * (0.75 * (distM / 1000) + 0.94 * ((ascentM || 0) / 100)));
  /** Drinking water for a walk, about 0.5 litre per hour. */
  const waterL = (min) => Math.max(0.5, Math.round((min / 60) * 0.5 * 10) / 10);
  const fmtDur = (min) => (min >= 60 ? Math.floor(min / 60) + " h " + String(min % 60).padStart(2, "0") + " min" : min + " min");
  const api = { kcalFor, waterL, estimate, difficulty, climbs, fmtDur, STRIDE_M };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.RC_HIKE = api;
})(typeof self !== "undefined" ? self : this);
