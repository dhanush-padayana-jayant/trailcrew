"use strict";
/**
 * Hiker catalog and renderer, shared by the server (validation, unlock rules) and the browser (drawing).
 * A few items of each slot are free. Every finished hike unlocks the next item of the hiker's own unlock list
 * (boys and girls have their own lists, so every hike gives something that fits).
 */
(function (root) {
  const SLOTS = [
    { id: "top", label: "Top", icon: "👕" },
    { id: "bottom", label: "Pants", icon: "👖" },
    { id: "jacket", label: "Jacket", icon: "🧥" },
    { id: "hat", label: "Hat", icon: "🧢" },
    { id: "boots", label: "Boots", icon: "🥾" },
    { id: "pack", label: "Backpack", icon: "🎒" },
    { id: "tool", label: "Poles and tools", icon: "🥢" },
    { id: "extra", label: "Gear", icon: "🧭" },
  ];
  const GENDERS = ["boy", "girl"];

  // colour name -> [label, hex]
  const C = {
    red: ["Red", "#dc2626"], blue: ["Blue", "#2563eb"], green: ["Green", "#16a34a"], yellow: ["Yellow", "#facc15"],
    white: ["White", "#f3f4f6"], black: ["Black", "#1f2937"], orange: ["Orange", "#f97316"], teal: ["Teal", "#0d9488"],
    pink: ["Pink", "#ec4899"], purple: ["Purple", "#7c3aed"], grey: ["Grey", "#6b7280"], olive: ["Olive", "#4d5d2a"],
    navy: ["Navy", "#1e3a8a"], khaki: ["Khaki", "#b9a46c"], brown: ["Brown", "#7c4a21"], sky: ["Sky blue", "#38bdf8"],
    maroon: ["Maroon", "#7f1d1d"], mint: ["Mint", "#6ee7b7"], lilac: ["Lilac", "#c4b5fd"], coral: ["Coral", "#fb7185"],
  };
  const ALL = Object.keys(C);

  const ITEMS = Object.fromEntries(SLOTS.map((s) => [s.id, []]));
  const none = (slot) => ITEMS[slot].push({ id: "none", name: "None", free: true, p: { style: "none" } });
  /** adds `style` in each colour. g: "boy" | "girl" | undefined (both). `free` = how many of the first colours are free. */
  function mk(slot, style, styleName, g, colours, free, extra) {
    colours.forEach((k, i) => ITEMS[slot].push({ id: `${style}-${k}`, name: `${C[k][0]} ${styleName}`, g, free: i < (free || 0), p: { style, c: C[k][1], ...(extra || {}) } }));
  }
  const six = ["red", "blue", "green", "black", "orange", "teal"], eight = ["red", "blue", "green", "yellow", "white", "black", "orange", "teal"];
  const ten = [...eight, "purple", "navy"];
  // tops
  mk("top", "tee", "T-shirt", "boy", ten, 3); mk("top", "fitted", "fitted tee", "girl", ["red", "pink", "blue", ...ten.slice(2), "lilac"], 3);
  mk("top", "polo", "polo", "boy", eight); mk("top", "sports", "sports top", "girl", [...eight, "pink", "coral"]);
  mk("top", "tank", "tank top", "boy", eight); mk("top", "racer", "racerback tank", "girl", [...eight, "mint", "pink"]);
  mk("top", "long", "long sleeve", undefined, [...eight, "olive", "grey"]); mk("top", "hoodie", "hoodie", undefined, [...eight, "grey", "maroon"]);
  // pants
  mk("bottom", "cargo", "cargo pants", undefined, ["black", "khaki", "olive", "blue", "green", "red", "orange", "teal", "grey", "brown"], 3);
  mk("bottom", "trek", "trekking pants", undefined, [...six, "navy", "khaki", "maroon"]);
  mk("bottom", "shorts", "shorts", "boy", [...six, "khaki", "navy", "olive"]); mk("bottom", "joggers", "joggers", "boy", ["black", "grey", "navy", "olive", "maroon", "blue"]);
  mk("bottom", "leggings", "leggings", "girl", [...six, "purple", "pink", "navy", "grey"]); mk("bottom", "skort", "skort", "girl", [...six, "pink", "khaki", "navy"]);
  mk("bottom", "capri", "capri pants", "girl", ["black", "navy", "grey", "teal", "purple", "olive", "coral"]); mk("bottom", "gshorts", "hiking shorts", "girl", [...six, "khaki", "pink", "mint"]);
  // jackets
  none("jacket");
  mk("jacket", "wind", "windbreaker", undefined, [...eight, "pink", "navy"], 2); mk("jacket", "puffer", "puffer jacket", undefined, [...six, "yellow", "navy", "maroon", "pink"]);
  mk("jacket", "fleece", "fleece", undefined, [...six, "grey", "olive", "maroon", "sky"]); mk("jacket", "rain", "rain jacket", undefined, ["yellow", "orange", "red", "blue", "green", "black", "teal", "pink"]);
  mk("jacket", "vest", "vest", undefined, [...six, "olive", "navy", "pink"]);
  // hats
  none("hat");
  mk("hat", "cap", "cap", undefined, [...eight, "navy", "olive"], 2); mk("hat", "beanie", "beanie", undefined, [...eight, "grey", "maroon", "pink"]);
  mk("hat", "bucket", "bucket hat", undefined, ["khaki", "olive", "navy", "black", "white", "orange", "teal", "pink"]); mk("hat", "sunhat", "wide sun hat", "girl", ["khaki", "white", "pink", "navy", "mint", "coral"]);
  mk("hat", "headband", "headband", "girl", ["red", "pink", "black", "white", "teal", "purple", "yellow", "navy"]);
  // boots
  mk("boots", "boot", "trekking boots", undefined, ["brown", "black", "olive", "grey", "red", "navy", "orange", "khaki"], 2);
  mk("boots", "trail", "trail runners", undefined, ["orange", "blue", "red", "black", "teal", "yellow", "pink", "green"], 1); mk("boots", "sneaker", "sneakers", undefined, ["white", "black", "red", "blue", "grey", "pink", "green", "navy"], 1);
  mk("boots", "hightop", "high-tops", undefined, ["black", "white", "red", "navy", "olive", "orange", "yellow"]);
  // backpacks
  none("pack");
  mk("pack", "day", "daypack", undefined, ["green", "red", "blue", "yellow", "white", "black", "orange", "teal", "navy", "pink"], 2); mk("pack", "trekpack", "trekking pack", undefined, ["red", "blue", "green", "black", "orange", "olive", "grey", "teal"]);
  mk("pack", "hydration", "hydration pack", undefined, ["black", "blue", "orange", "green", "red", "teal", "purple"]); mk("pack", "sling", "sling bag", undefined, ["black", "olive", "navy", "orange", "red", "teal", "pink", "khaki"]);
  // poles and tools
  none("tool");
  mk("tool", "poles", "trekking poles", undefined, ["black", "orange", "red", "blue", "green", "yellow", "teal"]); mk("tool", "stick", "walking stick", undefined, ["brown", "black", "khaki"]);
  mk("tool", "iceaxe", "ice axe", undefined, ["red", "blue", "orange", "black"]);
  // gear
  none("extra");
  mk("extra", "camera", "camera", undefined, ["black"]); mk("extra", "binoculars", "binoculars", undefined, ["black", "green"]);
  mk("extra", "headlamp", "headlamp", undefined, ["yellow", "red", "white"]); mk("extra", "bottle", "water bottle", undefined, ["sky", "red", "green", "black", "orange"]);
  mk("extra", "compass", "compass", undefined, ["orange", "black"]); mk("extra", "flag", "summit flag", undefined, ["red", "orange", "green", "blue", "yellow"]);

  const STARTERS = ITEMS.top.filter((i) => i.free).length; // kept for the API: the free items are marked on the items themselves
  const allowed = (it, g) => !it.g || it.g === g;
  const itemsFor = (slot, g) => (ITEMS[slot] || []).filter((it) => allowed(it, g));

  /** Hike 1 unlocks list[0], hike 2 list[1], and so on. One list per gender, mixed across slots. */
  const UNLOCK_ORDER = ["top", "bottom", "pack", "hat", "boots", "jacket", "tool", "top", "bottom", "extra", "jacket", "hat", "pack", "boots"];
  const unlockLists = {};
  for (const g of GENDERS) {
    const q = {};
    for (const s of SLOTS) q[s.id] = itemsFor(s.id, g).filter((it) => !it.free).map((it) => [s.id, it.id]);
    const list = []; let left = Object.values(q).reduce((n, a) => n + a.length, 0), i = 0;
    while (left > 0) { const slot = UNLOCK_ORDER[i++ % UNLOCK_ORDER.length]; if (q[slot].length) { list.push(q[slot].shift()); left--; } }
    unlockLists[g] = list;
  }
  const unlocks = (g) => unlockLists[GENDERS.includes(g) ? g : "boy"];

  const DEFAULT_LOOK = { top: "tee-red", bottom: "cargo-black", jacket: "none", hat: "none", boots: "boot-brown", pack: "day-green", tool: "none", extra: "none" };
  const GIRL_DEFAULT = { top: "fitted-red", bottom: "cargo-black" };
  const find = (slot, id) => (ITEMS[slot] || []).find((x) => x.id === id) || null;
  /** 0 = free from the start; N = unlocked by finishing hike number N; -1 = not an item for this hiker */
  function unlockRide(slot, id, g) {
    const it = find(slot, id);
    if (!it || !allowed(it, GENDERS.includes(g) ? g : "boy")) return -1;
    if (it.free) return 0;
    const u = unlocks(g).findIndex(([s, x]) => s === slot && x === id);
    return u < 0 ? -1 : u + 1;
  }
  const isUnlocked = (slot, id, hikes, g) => { const n = unlockRide(slot, id, g); return n >= 0 && n <= hikes; };

  // ------------------------------------------------------------------ appearance: gender, skin, hair, picture background, badge (all free)
  const AVATAR = {
    bg: ["#16a34a", "#2563eb", "#f97316", "#7c3aed", "#dc2626", "#0d9488", "#ec4899", "#eab308", "#475569", "#0f172a", "dawn", "sky", "dusk"],
    skin: ["#f6d3b3", "#e8b98d", "#d19a6c", "#b27a4e", "#8a5a3a", "#5e3b24"],
    hairColor: ["#1f1b16", "#3b2a1a", "#6b4423", "#c9a227", "#b5651d", "#9ca3af", "#dc2626", "#7c3aed"],
    hairStyle: { boy: ["short", "buzz", "wavy", "spiky"], girl: ["ponytail", "long", "bob", "braid", "bun"] },
    badge: ["", "⭐", "🔥", "⛰️", "🏔️", "🥾", "🌲", "🦅", "🐺", "🐻", "🌄", "🧭", "🏕️", "❄️"],
  };
  const DEFAULT_AVATAR = { bg: "#16a34a", skin: "#e8b98d", gender: "boy", hairStyle: "short", hairColor: "#3b2a1a", shades: false, badge: "", weight: 65 };
  const pick = (list, v, d) => (list.includes(v) ? v : d);
  /** Always returns a complete, valid appearance (unknown values fall back to the default). */
  function cleanAvatar(a) {
    a = a && typeof a === "object" ? a : {};
    const gender = pick(GENDERS, a.gender, "boy");
    return {
      bg: pick(AVATAR.bg, a.bg, DEFAULT_AVATAR.bg), skin: pick(AVATAR.skin, a.skin, DEFAULT_AVATAR.skin), gender,
      hairStyle: pick(AVATAR.hairStyle[gender], a.hairStyle, AVATAR.hairStyle[gender][0]), hairColor: pick(AVATAR.hairColor, a.hairColor, DEFAULT_AVATAR.hairColor),
      shades: !!a.shades, badge: pick(AVATAR.badge, a.badge, ""),
      weight: Math.min(200, Math.max(30, Math.round(Number(a.weight)) || 65)),
    };
  }
  /** A complete look: every slot holds an item that exists and fits the gender (otherwise the gender's default). */
  function withDefaults(look) {
    const avatar = cleanAvatar(look && look.avatar), g = avatar.gender, out = {};
    for (const s of SLOTS) {
      const id = look && look[s.id], it = find(s.id, id);
      out[s.id] = it && allowed(it, g) ? id : (g === "girl" && GIRL_DEFAULT[s.id]) || DEFAULT_LOOK[s.id];
    }
    return { ...out, avatar };
  }
  /** Returns a clean look, or {error}. Every chosen item must exist, fit the hiker and be unlocked after `hikes` finished hikes. */
  function validateLook(input, hikes) {
    input = input && typeof input === "object" ? input : {};
    const avatar = cleanAvatar(input.avatar), g = avatar.gender, look = {};
    for (const s of SLOTS) {
      const id = input[s.id];
      if (!find(s.id, id)) return { error: `Unknown ${s.label.toLowerCase()} item.` };
      if (unlockRide(s.id, id, g) < 0) return { error: `That ${s.label.toLowerCase()} item is not for a ${g}.` };
      if (!isUnlocked(s.id, id, hikes, g)) return { error: `That ${s.label.toLowerCase()} item is still locked.` };
      look[s.id] = id;
    }
    look.avatar = avatar;
    return { look };
  }

  // ------------------------------------------------------------------ drawing (works in the browser; strings only)
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  const shade = (hex, f) => { // darken (f<0) or lighten (f>0) a #rrggbb colour
    const n = parseInt(hex.slice(1), 16), ch = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.max(0, Math.min(255, Math.round(f < 0 ? v * (1 + f) : v + (255 - v) * f))));
    return "#" + ch.map((v) => v.toString(16).padStart(2, "0")).join("");
  };
  const itemP = (slot, id) => (find(slot, id) || find(slot, "none") || ITEMS[slot][0]).p;
  let uidCounter = 0;

  function hairBack(st, col, girl) {
    switch (st) {
      case "long": return `<path d="M 171 46 Q 168 30 190 28 Q 212 30 209 46 L 213 84 Q 190 90 167 84 Z" fill="${col}"/>`;
      case "bob": return `<path d="M 171 46 Q 168 30 190 28 Q 212 30 209 46 L 211 66 Q 190 72 169 66 Z" fill="${col}"/>`;
      case "ponytail": return `<path d="M 207 34 Q 232 36 228 64 Q 224 78 218 70 Q 224 54 206 44 Z" fill="${col}"/>`;
      case "braid": return `<path d="M 171 46 Q 168 30 190 28 Q 212 30 209 46 L 210 60 Z" fill="${col}"/>`;
      default: return girl ? "" : "";
    }
  }
  function hairFront(st, col) {
    switch (st) {
      case "buzz": return `<path d="M 175 44 Q 175 30 190 30 Q 205 30 205 44 Q 190 38 175 44 Z" fill="${col}" opacity=".85"/>`;
      case "wavy": return `<path d="M 173 46 Q 170 28 190 27 Q 212 28 207 46 Q 204 36 196 36 Q 190 40 184 36 Q 176 38 173 46 Z" fill="${col}"/><circle cx="174" cy="44" r="4" fill="${col}"/><circle cx="206" cy="44" r="4" fill="${col}"/>`;
      case "spiky": return `<path d="M 174 44 L 172 30 L 180 34 L 184 24 L 190 32 L 196 24 L 200 34 L 208 30 L 206 44 Q 190 36 174 44 Z" fill="${col}"/>`;
      case "ponytail": case "long": case "bob": return `<path d="M 174 46 Q 172 28 190 28 Q 208 28 206 46 Q 200 36 190 38 Q 178 36 174 46 Z" fill="${col}"/>`;
      case "braid": return `<path d="M 174 46 Q 172 28 190 28 Q 208 28 206 46 Q 200 36 190 38 Q 178 36 174 46 Z" fill="${col}"/><path d="M 204 50 Q 212 66 208 90 L 202 90 Q 205 66 200 52 Z" fill="${col}"/><circle cx="205" cy="91" r="3" fill="#ef4444"/>`;
      case "bun": return `<path d="M 174 46 Q 172 28 190 28 Q 208 28 206 46 Q 200 36 190 38 Q 178 36 174 46 Z" fill="${col}"/><circle cx="190" cy="22" r="8" fill="${col}"/>`;
      default: return `<path d="M 174 45 Q 172 27 190 27 Q 208 27 206 45 Q 200 35 190 35 Q 180 35 174 45 Z" fill="${col}"/>`; // short
    }
  }
  function hatSvg(h, hairHidden) {
    if (!h || h.style === "none") return "";
    const c = h.c, d = shade(c, -0.25);
    switch (h.style) {
      case "cap": return `<path d="M 173 44 Q 173 24 190 24 Q 207 24 207 44 Z" fill="${c}"/><path d="M 176 44 Q 190 50 216 44 Q 214 40 205 40 L 176 40 Z" fill="${d}"/><circle cx="190" cy="24" r="2" fill="${d}"/>`;
      case "beanie": return `<path d="M 172 44 Q 170 20 190 20 Q 210 20 208 44 Z" fill="${c}"/><rect x="171" y="38" width="38" height="8" rx="3" fill="${d}"/><circle cx="190" cy="18" r="4.5" fill="${shade(c, 0.35)}"/>`;
      case "bucket": return `<path d="M 175 42 Q 175 24 190 24 Q 205 24 205 42 Z" fill="${c}"/><ellipse cx="190" cy="43" rx="27" ry="6" fill="${d}"/><path d="M 175 40 Q 190 44 205 40" stroke="rgba(0,0,0,.25)" stroke-width="2" fill="none"/>`;
      case "sunhat": return `<path d="M 176 42 Q 176 22 190 22 Q 204 22 204 42 Z" fill="${c}"/><ellipse cx="190" cy="42" rx="36" ry="8" fill="${d}"/><rect x="176" y="36" width="28" height="4" fill="${shade(c, 0.5)}"/>`;
      case "headband": return `<path d="M 173 40 Q 190 32 207 40 L 207 46 Q 190 38 173 46 Z" fill="${c}"/>`;
      default: return "";
    }
  }

  /** The whole hiker standing in front of a mountain. */
  function riderSvg(lookIn) {
    const look = withDefaults(lookIn), av = look.avatar, girl = av.gender === "girl";
    const top = itemP("top", look.top), bottom = itemP("bottom", look.bottom), jacket = itemP("jacket", look.jacket), hat = itemP("hat", look.hat);
    const boots = itemP("boots", look.boots), pack = itemP("pack", look.pack), tool = itemP("tool", look.tool), extra = itemP("extra", look.extra);
    const skin = av.skin, skinD = shade(skin, -0.12), uid = "h" + uidCounter++;
    const hasJ = jacket.style !== "none", J = jacket.c, Jd = hasJ ? shade(J, -0.3) : "";
    let s = `<defs><linearGradient id="${uid}s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#7dd3fc"/><stop offset="1" stop-color="#e0f2fe"/></linearGradient></defs>`;
    s += `<rect width="380" height="220" fill="url(#${uid}s)"/><circle cx="318" cy="38" r="15" fill="#fde68a" opacity=".9"/>`;
    s += `<path d="M -10 200 L 70 70 L 112 132 L 150 92 L 215 200 Z" fill="#94a3b8"/><path d="M 70 70 L 52 100 L 66 94 L 76 102 L 86 92 Z" fill="#f8fafc"/>`;
    s += `<path d="M 150 200 L 252 54 L 300 124 L 332 90 L 400 200 Z" fill="#64748b"/><path d="M 252 54 L 232 84 L 246 78 L 256 88 L 266 76 Z" fill="#f8fafc"/>`;
    s += `<path d="M 0 192 Q 100 180 190 192 Q 290 204 380 190 L 380 220 L 0 220 Z" fill="#4d7c3a"/><ellipse cx="190" cy="199" rx="52" ry="6" fill="rgba(0,0,0,.28)"/>`;
    const sw = girl ? 46 : 54, hipw = girl ? 52 : 50, L = 190 - sw / 2, R = 190 + sw / 2, hipL = 190 - hipw / 2, hipR = 190 + hipw / 2;
    const torso = girl
      ? `M ${L} 78 Q ${L} 70 ${L + 8} 70 L ${R - 8} 70 Q ${R} 70 ${R} 78 L ${R - 6} 100 L ${hipR} 126 L ${hipL} 126 L ${L + 6} 100 Z`
      : `M ${L} 78 Q ${L} 70 ${L + 9} 70 L ${R - 9} 70 Q ${R} 70 ${R} 78 L ${hipR} 126 L ${hipL} 126 Z`;
    // backpack (behind the body)
    if (pack.style === "day") s += `<rect x="${L - 5}" y="64" width="${sw + 10}" height="58" rx="13" fill="${pack.c}"/><rect x="${L + 6}" y="104" width="${sw - 12}" height="14" rx="4" fill="${shade(pack.c, -0.25)}"/>`;
    if (pack.style === "trekpack") s += `<rect x="${L - 12}" y="50" width="${sw + 24}" height="82" rx="16" fill="${pack.c}"/><rect x="${L - 8}" y="46" width="${sw + 16}" height="14" rx="7" fill="${shade(pack.c, -0.22)}"/><rect x="${L - 4}" y="98" width="${sw + 8}" height="22" rx="6" fill="${shade(pack.c, -0.2)}"/><rect x="${L - 18}" y="70" width="10" height="34" rx="5" fill="#1f2937"/><rect x="${R + 8}" y="70" width="10" height="34" rx="5" fill="#1f2937"/>`;
    if (pack.style === "hydration") s += `<rect x="${L + 2}" y="64" width="${sw - 4}" height="56" rx="14" fill="${pack.c}"/><rect x="${L + 14}" y="72" width="${sw - 28}" height="38" rx="8" fill="${shade(pack.c, -0.25)}"/>`;
    if (extra.style === "flag") s += `<line x1="${R + 2}" y1="76" x2="${R + 12}" y2="30" stroke="#6b7280" stroke-width="3" stroke-linecap="round"/><path d="M ${R + 12} 30 L ${R + 36} 38 L ${R + 11} 48 Z" fill="${extra.c}"/>`;
    if (extra.style === "bottle" && pack.style !== "none") s += `<rect x="${R + 4}" y="92" width="10" height="26" rx="4" fill="${extra.c}"/><rect x="${R + 6}" y="88" width="6" height="6" rx="2" fill="#1f2937"/>`;
    // legs
    const legW = girl ? 15 : 17, lx = 178, rx = 202, hy = 124, ay = 186;
    const leg = (x0, x1, len, col, w) => `<line x1="${x0}" y1="${hy}" x2="${x1}" y2="${len}" stroke="${col}" stroke-width="${w}" stroke-linecap="round"/>`;
    const ll = (x, xe) => { // one leg, depending on the pants style
      const b = bottom, c = b.c;
      if (b.style === "shorts" || b.style === "gshorts" || b.style === "skort") return leg(x, xe, ay, skin, legW - 2) + leg(x, x + (xe - x) * 0.4, 156, c, legW + 3);
      if (b.style === "capri") return leg(x, xe, ay, skin, legW - 3) + leg(x, x + (xe - x) * 0.8, 172, c, legW);
      if (b.style === "leggings") return leg(x, xe, ay, c, legW);
      if (b.style === "joggers") return leg(x, xe, ay, c, legW + 1) + leg(xe, xe, ay, shade(c, -0.25), legW + 3);
      return leg(x, xe, ay, c, legW + 2) + `<rect x="${xe - 8}" y="144" width="7" height="9" rx="2" fill="${shade(c, -0.2)}"/>`; // cargo / trek pants
    };
    s += ll(lx, lx - 2) + ll(rx, rx + 2);
    if (bottom.style === "skort") s += `<path d="M ${hipL} 122 L ${hipR} 122 L ${hipR + 8} 150 L ${hipL - 8} 150 Z" fill="${bottom.c}"/><path d="M ${hipL - 4} 142 L ${hipR + 4} 142" stroke="rgba(0,0,0,.18)" stroke-width="2"/>`;
    if (["shorts", "gshorts", "cargo", "trek", "joggers", "capri", "leggings", "skort"].includes(bottom.style)) s += `<rect x="${hipL}" y="118" width="${hipw}" height="8" rx="3" fill="${shade(bottom.c, -0.2)}"/>`;
    // boots
    const bt = (x) => {
      const c = boots.c, d = shade(c, -0.3);
      if (boots.style === "trail") return `<path d="M ${x - 10} 200 L ${x - 10} 190 Q ${x} 183 ${x + 10} 190 L ${x + 13} 200 Z" fill="${c}"/><rect x="${x - 12}" y="198" width="26" height="4" rx="2" fill="#f3f4f6"/><path d="M ${x - 8} 193 L ${x + 9} 193" stroke="${shade(c, 0.5)}" stroke-width="2"/>`;
      if (boots.style === "sneaker") return `<path d="M ${x - 10} 200 L ${x - 10} 189 Q ${x} 184 ${x + 10} 190 L ${x + 14} 200 Z" fill="${c}"/><rect x="${x - 12}" y="198" width="28" height="5" rx="2.5" fill="#f9fafb"/><path d="M ${x - 6} 190 L ${x + 6} 192" stroke="rgba(255,255,255,.7)" stroke-width="2"/>`;
      if (boots.style === "hightop") return `<path d="M ${x - 10} 200 L ${x - 10} 178 Q ${x} 175 ${x + 9} 178 L ${x + 14} 200 Z" fill="${c}"/><rect x="${x - 12}" y="198" width="28" height="5" rx="2.5" fill="#f9fafb"/><path d="M ${x - 6} 182 L ${x + 6} 182 M ${x - 6} 188 L ${x + 6} 188" stroke="rgba(255,255,255,.75)" stroke-width="2"/>`;
      return `<path d="M ${x - 10} 200 L ${x - 10} 174 Q ${x} 171 ${x + 10} 174 L ${x + 14} 200 Z" fill="${c}"/><rect x="${x - 12}" y="197" width="28" height="6" rx="3" fill="${d}"/><path d="M ${x - 6} 178 L ${x + 6} 178 M ${x - 6} 184 L ${x + 6} 184" stroke="${shade(c, 0.5)}" stroke-width="2"/><rect x="${x - 10}" y="172" width="20" height="4" rx="2" fill="${d}"/>`;
    };
    s += bt(176) + bt(204);
    // arms: [shoulder -> hand], sleeve colour depends on top / jacket
    const tp = top, sleeved = ["tee", "fitted", "polo", "sports"].includes(tp.style), longs = ["long", "hoodie"].includes(tp.style);
    const armW = girl ? 11 : 13, sL = { x: L + 3, y: 77 }, sR = { x: R - 3, y: 77 };
    const poleHands = tool.style === "poles" || tool.style === "stick" || tool.style === "iceaxe";
    const hL = { x: L - 6, y: 118 }, hR = { x: R + 6, y: 118 };
    const arm = (a, h) => {
      const mid = { x: a.x + (h.x - a.x) * 0.5, y: a.y + (h.y - a.y) * 0.5 }, full = hasJ && jacket.style !== "vest";
      let o = `<line x1="${a.x}" y1="${a.y}" x2="${h.x}" y2="${h.y}" stroke="${skin}" stroke-width="${armW - 2}" stroke-linecap="round"/>`;
      if (full) o += `<line x1="${a.x}" y1="${a.y}" x2="${h.x}" y2="${h.y}" stroke="${J}" stroke-width="${armW + 2}" stroke-linecap="round"/><line x1="${h.x}" y1="${h.y - 4}" x2="${h.x}" y2="${h.y - 1}" stroke="${Jd}" stroke-width="${armW + 3}"/>`;
      else if (longs) o += `<line x1="${a.x}" y1="${a.y}" x2="${h.x}" y2="${h.y - 2}" stroke="${tp.c}" stroke-width="${armW + 1}" stroke-linecap="round"/>`;
      else if (sleeved) o += `<line x1="${a.x}" y1="${a.y}" x2="${mid.x}" y2="${mid.y - 8}" stroke="${tp.c}" stroke-width="${armW + 2}" stroke-linecap="round"/>`;
      return o + `<circle cx="${h.x}" cy="${h.y + 2}" r="${armW / 2 + 0.5}" fill="${skin}"/>`;
    };
    if (poleHands) { // arms slightly forward holding the tool
      const gy = 198;
      if (tool.style === "poles") s += `<line x1="${hL.x}" y1="112" x2="${hL.x - 14}" y2="${gy}" stroke="${tool.c}" stroke-width="3.5" stroke-linecap="round"/><line x1="${hR.x}" y1="112" x2="${hR.x + 14}" y2="${gy}" stroke="${tool.c}" stroke-width="3.5" stroke-linecap="round"/><circle cx="${hL.x}" cy="108" r="3" fill="#1f2937"/><circle cx="${hR.x}" cy="108" r="3" fill="#1f2937"/>`;
      if (tool.style === "stick") s += `<line x1="${hR.x}" y1="82" x2="${hR.x + 6}" y2="${gy}" stroke="${tool.c}" stroke-width="5" stroke-linecap="round"/>`;
      if (tool.style === "iceaxe") s += `<line x1="${hR.x}" y1="96" x2="${hR.x + 5}" y2="${gy}" stroke="#9ca3af" stroke-width="4" stroke-linecap="round"/><path d="M ${hR.x - 10} 94 Q ${hR.x} 86 ${hR.x + 12} 94 L ${hR.x + 9} 98 Q ${hR.x} 92 ${hR.x - 7} 98 Z" fill="${tool.c}" stroke="#374151" stroke-width="1"/><rect x="${hR.x - 2}" y="188" width="4" height="10" fill="${tool.c}"/>`;
    }
    s += arm(sL, hL) + arm(sR, hR);
    // torso (top), then jacket on top
    s += `<path d="${torso}" fill="${tp.c}"/>`;
    if (tp.style === "polo") s += `<path d="M 182 70 L 190 82 L 198 70 Z" fill="${shade(tp.c, -0.25)}"/><circle cx="190" cy="86" r="1.5" fill="rgba(0,0,0,.4)"/>`;
    if (tp.style === "hoodie") s += `<path d="M 176 70 Q 190 84 204 70 Q 190 64 176 70 Z" fill="${shade(tp.c, -0.25)}"/><line x1="187" y1="80" x2="187" y2="96" stroke="#e5e7eb" stroke-width="1.5"/><line x1="193" y1="80" x2="193" y2="96" stroke="#e5e7eb" stroke-width="1.5"/>`;
    if (tp.style === "sports" || tp.style === "racer") s += `<path d="M ${L + 2} 100 Q 190 108 ${R - 2} 100" stroke="${shade(tp.c, 0.55)}" stroke-width="3" fill="none"/>`;
    if (tp.style === "tank" || tp.style === "racer") { s += `<rect x="${L + 1}" y="70" width="9" height="20" fill="${skin}"/><rect x="${R - 10}" y="70" width="9" height="20" fill="${skin}"/>`; s += `<path d="M ${L + 10} 70 L ${L + 12} 90 L ${R - 12} 90 L ${R - 10} 70 Q 190 82 ${L + 10} 70 Z" fill="${tp.c}" opacity="0"/>`; }
    if (hasJ) {
      const full = jacket.style === "rain" || jacket.style === "puffer";
      const open = jacket.style === "vest" ? 14 : full ? 0 : 12;
      const left = `M ${L - 2} 78 Q ${L - 2} 69 ${L + 8} 69 L ${190 - open / 2} 69 L ${190 - open / 2} ${hipL < 0 ? 0 : 128} L ${hipL - 1} 128 Z`;
      const right = `M ${R + 2} 78 Q ${R + 2} 69 ${R - 8} 69 L ${190 + open / 2} 69 L ${190 + open / 2} 128 L ${hipR + 1} 128 Z`;
      s += open ? `<path d="${left}" fill="${J}"/><path d="${right}" fill="${J}"/>` : `<path d="M ${L - 2} 78 Q ${L - 2} 69 ${L + 8} 69 L ${R - 8} 69 Q ${R + 2} 69 ${R + 2} 78 L ${hipR + 1} 128 L ${hipL - 1} 128 Z" fill="${J}"/><line x1="190" y1="70" x2="190" y2="128" stroke="${Jd}" stroke-width="2"/>`;
      if (jacket.style === "puffer") for (const y of [84, 98, 112]) s += `<line x1="${L}" y1="${y}" x2="${R}" y2="${y}" stroke="${Jd}" stroke-width="2" opacity=".7"/>`;
      if (jacket.style === "fleece") s += `<line x1="190" y1="70" x2="190" y2="96" stroke="#e5e7eb" stroke-width="2"/><rect x="${L + 4}" y="100" width="12" height="8" rx="2" fill="${Jd}"/>`;
      if (jacket.style === "rain") s += `<path d="M 170 70 Q 190 58 210 70 L 206 74 Q 190 66 174 74 Z" fill="${Jd}"/>`;
      if (jacket.style === "wind") s += `<path d="M ${L} 112 L ${R} 112" stroke="rgba(255,255,255,.5)" stroke-width="2.5"/>`;
    }
    // pack straps and chest gear
    if (pack.style === "day" || pack.style === "trekpack" || pack.style === "hydration") s += `<path d="M ${L + 8} 70 L ${L + 6} 104" stroke="${shade(pack.c, -0.35)}" stroke-width="6" stroke-linecap="round"/><path d="M ${R - 8} 70 L ${R - 6} 104" stroke="${shade(pack.c, -0.35)}" stroke-width="6" stroke-linecap="round"/>`;
    if (pack.style === "trekpack") s += `<line x1="${L + 6}" y1="98" x2="${R - 6}" y2="98" stroke="#1f2937" stroke-width="3"/>`;
    if (pack.style === "sling") s += `<path d="M ${L + 6} 70 L ${hipR - 4} 122" stroke="${shade(pack.c, -0.3)}" stroke-width="6" stroke-linecap="round"/><rect x="${hipR - 12}" y="108" width="24" height="20" rx="6" fill="${pack.c}"/>`;
    if (extra.style === "camera") s += `<path d="M 176 70 L 188 98 M 204 70 L 192 98" stroke="#111827" stroke-width="2.5"/><rect x="178" y="96" width="24" height="16" rx="3" fill="#111827"/><circle cx="190" cy="104" r="5.5" fill="#374151" stroke="#9ca3af" stroke-width="1.5"/><circle cx="190" cy="104" r="2" fill="#93c5fd"/>`;
    if (extra.style === "binoculars") s += `<path d="M 178 70 L 183 98 M 202 70 L 197 98" stroke="#111827" stroke-width="2.5"/><circle cx="183" cy="104" r="7" fill="${extra.c}" stroke="#111827" stroke-width="2"/><circle cx="197" cy="104" r="7" fill="${extra.c}" stroke="#111827" stroke-width="2"/><circle cx="183" cy="104" r="3" fill="#93c5fd"/><circle cx="197" cy="104" r="3" fill="#93c5fd"/>`;
    if (extra.style === "compass") s += `<path d="M 184 70 L 190 100 M 196 70 L 190 100" stroke="#6b7280" stroke-width="1.5"/><circle cx="190" cy="104" r="6.5" fill="${extra.c}" stroke="#e5e7eb" stroke-width="1.5"/><path d="M 190 99 L 192 104 L 190 109 L 188 104 Z" fill="#fff"/>`;
    // neck, head, face
    s += `<rect x="184" y="62" width="12" height="12" rx="4" fill="${skinD}"/>`;
    s += hairBack(av.hairStyle, av.hairColor, girl);
    s += `<ellipse cx="190" cy="48" rx="16" ry="19" fill="${skin}"/>`;
    s += `<ellipse cx="174.5" cy="50" rx="2.6" ry="4" fill="${skin}"/><ellipse cx="205.5" cy="50" rx="2.6" ry="4" fill="${skin}"/>`;
    if (av.shades) s += `<rect x="177" y="44" width="11" height="7" rx="3" fill="#111827"/><rect x="192" y="44" width="11" height="7" rx="3" fill="#111827"/><line x1="188" y1="47" x2="192" y2="47" stroke="#111827" stroke-width="1.5"/>`;
    else s += `<ellipse cx="183" cy="48" rx="1.8" ry="2.4" fill="#1f2937"/><ellipse cx="197" cy="48" rx="1.8" ry="2.4" fill="#1f2937"/>`;
    s += `<path d="M 184 57 Q 190 62 196 57" stroke="#7c2d12" stroke-width="2" fill="none" stroke-linecap="round"/>`;
    s += hairFront(av.hairStyle, av.hairColor);
    s += hatSvg(hat);
    if (extra.style === "headlamp") s += `<path d="M 173 40 Q 190 34 207 40" stroke="#111827" stroke-width="4" fill="none"/><rect x="184" y="34" width="12" height="9" rx="3" fill="#374151"/><circle cx="190" cy="38.5" r="3.4" fill="${extra.c}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 220" role="img" aria-label="Your hiker">${s}</svg>`;
  }

  let avCounter = 0;
  /** Round profile picture: head, hair, hat and the colours of the top and jacket the hiker wears. Takes a look (or nothing). */
  function avatarSvg(lookIn) {
    const look = withDefaults(lookIn), a = look.avatar, id = "av" + (avCounter++), girl = a.gender === "girl";
    const top = itemP("top", look.top), jacket = itemP("jacket", look.jacket), hat = itemP("hat", look.hat);
    const grad = { dawn: ["#f97316", "#ec4899"], sky: ["#22d3ee", "#2563eb"], dusk: ["#312e81", "#0f172a"] }[a.bg];
    const bgFill = grad ? `url(#${id}b)` : a.bg;
    const defs = `<clipPath id="${id}c"><circle cx="50" cy="50" r="50"/></clipPath>` + (grad ? `<linearGradient id="${id}b" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${grad[0]}"/><stop offset="1" stop-color="${grad[1]}"/></linearGradient>` : "");
    const body = jacket.style !== "none" ? jacket.c : top.c;
    let g = `<rect width="100" height="100" fill="${bgFill}"/>`;
    g += `<path d="M -4 100 Q 6 70 34 66 L 66 66 Q 94 70 104 100 Z" fill="${body}"/>`;
    if (jacket.style !== "none") g += `<path d="M 40 66 L 50 84 L 60 66 Z" fill="${top.c}"/>`;
    g += `<rect x="43" y="52" width="14" height="18" rx="5" fill="${shade(a.skin, -0.12)}"/>`;
    const hb = { long: `<path d="M 28 46 Q 26 14 50 12 Q 74 14 72 46 L 76 84 Q 50 92 24 84 Z" fill="${a.hairColor}"/>`, bob: `<path d="M 29 46 Q 26 14 50 12 Q 74 14 71 46 L 73 66 Q 50 74 27 66 Z" fill="${a.hairColor}"/>`, ponytail: `<path d="M 68 24 Q 94 26 88 58 Q 82 70 76 60 Q 84 44 66 36 Z" fill="${a.hairColor}"/>`, braid: `<path d="M 29 46 Q 26 14 50 12 Q 74 14 71 46 Z" fill="${a.hairColor}"/>` }[a.hairStyle];
    if (hb) g += hb;
    g += `<ellipse cx="50" cy="42" rx="19" ry="22" fill="${a.skin}"/><ellipse cx="30.5" cy="44" rx="3" ry="4.5" fill="${a.skin}"/><ellipse cx="69.5" cy="44" rx="3" ry="4.5" fill="${a.skin}"/>`;
    const hf = { buzz: `<path d="M 32 40 Q 32 18 50 18 Q 68 18 68 40 Q 50 30 32 40 Z" fill="${a.hairColor}" opacity=".85"/>`, wavy: `<path d="M 30 42 Q 26 12 50 12 Q 76 12 70 42 Q 66 28 56 28 Q 50 32 44 28 Q 34 30 30 42 Z" fill="${a.hairColor}"/><circle cx="31" cy="40" r="5" fill="${a.hairColor}"/><circle cx="69" cy="40" r="5" fill="${a.hairColor}"/>`, spiky: `<path d="M 31 40 L 28 20 L 38 26 L 42 12 L 50 22 L 58 12 L 62 26 L 72 20 L 69 40 Q 50 28 31 40 Z" fill="${a.hairColor}"/>` }[a.hairStyle] || `<path d="M 31 42 Q 28 12 50 12 Q 72 12 69 42 Q 62 26 50 28 Q 38 26 31 42 Z" fill="${a.hairColor}"/>`;
    if (a.hairStyle === "bun") g += `<circle cx="50" cy="8" r="10" fill="${a.hairColor}"/>`;
    g += hf;
    if (a.shades) g += `<rect x="35" y="39" width="13" height="8" rx="3.5" fill="#111827"/><rect x="52" y="39" width="13" height="8" rx="3.5" fill="#111827"/><line x1="48" y1="42" x2="52" y2="42" stroke="#111827" stroke-width="2"/>`;
    else g += `<ellipse cx="42" cy="43" rx="2.2" ry="2.8" fill="#1f2937"/><ellipse cx="58" cy="43" rx="2.2" ry="2.8" fill="#1f2937"/>`;
    g += `<path d="M 43 54 Q 50 60 57 54" stroke="#7c2d12" stroke-width="2.2" fill="none" stroke-linecap="round"/>`;
    // hat, scaled from the full figure's drawing (it is centred on x=190, y~40 there)
    const h = hatSvg(hat);
    if (h) g += `<g transform="translate(50 29) scale(1.19) translate(-190 -42)">${h}</g>`;
    if (a.badge) g += `<circle cx="80" cy="80" r="13" fill="#0b1326" stroke="#fff" stroke-width="2.5"/><text x="80" y="86" text-anchor="middle" font-size="16">${a.badge}</text>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" role="img" aria-label="Profile picture"><defs>${defs}</defs><g clip-path="url(#${id}c)">${g}</g></svg>`;
  }

  const brands = () => [];
  const api = { SLOTS, GENDERS, ITEMS, itemsFor, brands, AVATAR, DEFAULT_AVATAR, cleanAvatar, avatarSvg, unlocks, STARTERS, DEFAULT_LOOK, find, unlockRide, isUnlocked, validateLook, withDefaults, riderSvg, hikerSvg: riderSvg };
  if (typeof module !== "undefined" && module.exports) module.exports = api; else root.RC_ITEMS = api;
})(typeof self !== "undefined" ? self : this);
