"use strict";
/** Is the sun up at this place and time? Used to switch the map between day and night. (NOAA-style approximation, good to a few minutes.) */
(function (root) {
  const rad = Math.PI / 180;
  /** Sun elevation above the horizon, in degrees. */
  function sunElevation(lat, lng, date) {
    const n = date.getTime() / 86400000 - 10957.5;                      // days since J2000
    const L = (280.46 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * rad;
    const lambda = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
    const eps = (23.439 - 4e-7 * n) * rad;
    const decl = Math.asin(Math.sin(eps) * Math.sin(lambda));
    const ra = Math.atan2(Math.cos(eps) * Math.sin(lambda), Math.cos(lambda));
    const gmst = ((280.46061837 + 360.98564736629 * n) % 360) * rad;
    const H = gmst + lng * rad - ra;
    return Math.asin(Math.sin(lat * rad) * Math.sin(decl) + Math.cos(lat * rad) * Math.cos(decl) * Math.cos(H)) / rad;
  }
  /** Day until the sun is 2 degrees under the horizon (dusk), so the map darkens when it really gets dark. */
  const isDaylight = (lat, lng, date) => sunElevation(lat, lng, date || new Date()) > -2;
  const api = { sunElevation, isDaylight };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.RC_SUN = api;
})(typeof self !== "undefined" ? self : this);
