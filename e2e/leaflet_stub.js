// Test-only stand-in for Leaflet (the real library comes from a CDN in the browser).
(() => {
  const layers = new Set();
  function Marker(ll, o) { this.ll = ll; this.o = o || {}; this.node = null; }
  Marker.prototype.addTo = function (m) {
    this.map = m; this._draw(); layers.add(this); return this;
  };
  Marker.prototype._draw = function () {
    if (this.node) this.node.remove();
    const h = this.o.icon && this.o.icon.html;
    this.node = document.createElement("div"); this.node.className = "stub-marker";
    this.node.dataset.lat = this.ll[0]; this.node.dataset.lng = this.ll[1];
    if (h instanceof Element) this.node.append(h.cloneNode(true));
    document.getElementById("map").append(this.node);
  };
  Marker.prototype.setLatLng = function (ll) { this.ll = ll; this._draw(); };
  Marker.prototype.setIcon = function (i) { this.o.icon = i; this._draw(); };
  window.L = {
    map() {
      const handlers = {};
      const m = { on(e, f) { handlers[e] = f; return m; }, setView() { return m; }, fitBounds(p) { window.__fit = p; return m; }, getZoom: () => 12, getCenter: () => ({ lat: 12.97, lng: 77.59 }),
        removeLayer(l) { if (l.pts) window.__routePts = 0; if (l.node) l.node.remove(); layers.delete(l); } };
      window.__fire = (e, a) => handlers[e] && handlers[e](a);
      return m;
    },
    tileLayer: (url) => { window.__tileUrls = (window.__tileUrls || []).concat(url); return { url, addTo() { window.__tileUrl = url; return this; } }; },
    divIcon: (o) => o,
    marker: (ll, o) => new Marker(ll, o),
    polyline(pts) { return { pts, addTo(m) { window.__routePts = pts.length; return this; } }; },
  };
})();
