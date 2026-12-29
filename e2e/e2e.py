import subprocess, time, os, sys, struct, zlib
from playwright.sync_api import sync_playwright, expect

PORT = 3111
env = dict(os.environ, PORT=str(PORT), UPLOAD_DIR="/tmp/ride_e2e_uploads", SPOTIFY_CLIENT_ID="testclient")
srv = subprocess.Popen(["node", "../server.js"], env=env, cwd=os.path.dirname(os.path.abspath(__file__)))
time.sleep(1)
BASE = f"http://127.0.0.1:{PORT}"
STUB = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "leaflet_stub.js")).read()

def png_bytes():
    def chunk(t, d): c = struct.pack(">I", len(d)) + t + d; return c + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    raw = b"".join(b"\x00" + bytes([255, 100, 0]) * 8 for _ in range(8))
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 8, 8, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")

OSRM_MOCK = {"code": "Ok", "routes": [{"distance": 52000, "duration": 4200, "geometry": {"type": "LineString", "coordinates": [[77.59, 12.97], [77.60, 13.10], [77.65, 13.25], [77.68, 13.37]]},
  "legs": [{"steps": [
    {"distance": 15000, "duration": 1200, "name": "Ring Road", "maneuver": {"type": "depart", "location": [77.59, 12.97]}},
    {"distance": 25000, "duration": 2000, "name": "NH 44", "maneuver": {"type": "turn", "modifier": "right", "location": [77.60, 13.10]}},
    {"distance": 12000, "duration": 1000, "name": "Hill Road", "maneuver": {"type": "turn", "modifier": "left", "location": [77.65, 13.25]}},
    {"distance": 0, "duration": 0, "name": "", "maneuver": {"type": "arrive", "location": [77.68, 13.37]}}]}]}]}

SEEN = []
def setup(ctx):
    def route(r):
        u = r.request.url
        if u.endswith("leaflet.js"): r.fulfill(body=STUB, content_type="text/javascript")
        elif "leaflet.css" in u: r.fulfill(body="", content_type="text/css")
        elif "photon.komoot.io" in u and "osm_tag=natural:peak" in u:
            SEEN.append(u)
            r.fulfill(json={"features": [{"geometry": {"coordinates": [77.68, 13.37]}, "properties": {"name": "Nandi Hills", "osm_key": "natural", "osm_value": "peak", "district": "Chikkaballapur", "state": "Karnataka", "country": "India"}}]},
                      headers={"Access-Control-Allow-Origin": "*"})
        elif "api.open-meteo.com/v1/elevation" in u:
            from urllib.parse import urlparse, parse_qs
            n = len(parse_qs(urlparse(u).query)["latitude"][0].split(","))
            r.fulfill(json={"elevation": [900 + i * 120 for i in range(n)]}, headers={"Access-Control-Allow-Origin": "*"})
        elif "photon.komoot.io" in u:
            SEEN.append(u)
            r.fulfill(json={"features": [{"geometry": {"coordinates": [77.68, 13.37]}, "properties": {"name": "Nandi Hills", "district": "Chikkaballapur", "state": "Karnataka", "country": "India"}},
                                        {"geometry": {"coordinates": [77.70, 13.00]}, "properties": {"name": "Nandi Cafe", "street": "Old Madras Rd", "city": "Bengaluru", "state": "Karnataka", "country": "India"}}]},
                      headers={"Access-Control-Allow-Origin": "*"})
        elif "accounts.spotify.com/authorize" in u:
            from urllib.parse import urlparse, parse_qs
            q = parse_qs(urlparse(u).query); SEEN.append(u)
            r.fulfill(status=302, headers={"Location": q["redirect_uri"][0] + "?code=abc123&state=" + q["state"][0]})
        elif "accounts.spotify.com/api/token" in u:
            r.fulfill(json={"access_token": "tok", "refresh_token": "ref", "expires_in": 3600}, headers={"Access-Control-Allow-Origin": "*"})
        elif "api.spotify.com/v1/me/player/currently-playing" in u:
            if r.request.method == "OPTIONS": r.fulfill(status=204, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "authorization", "Access-Control-Allow-Methods": "GET"})
            else: r.fulfill(json={"is_playing": True, "currently_playing_type": "track", "item": {"name": "Tum Hi Ho", "artists": [{"name": "Arijit Singh"}]}}, headers={"Access-Control-Allow-Origin": "*"})
        elif "itunes.apple.com" in u:
            r.fulfill(json={"results": [{"trackName": "Kesariya", "artistName": "Arijit Singh", "collectionName": "Brahmastra", "artworkUrl60": ""}]}, headers={"Access-Control-Allow-Origin": "*"})
        elif "nominatim" in u:
            r.fulfill(json=[{"display_name": "Nandi Hills, Karnataka, India", "lat": "13.37", "lon": "77.68"}],
                      headers={"Access-Control-Allow-Origin": "*"})
        elif "routing.openstreetmap.de" in u:
            r.fulfill(json=OSRM_MOCK, headers={"Access-Control-Allow-Origin": "*"})
        else: r.continue_()
    ctx.route("**/*", route)

results = []
def check(name, cond):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name)

try:
    with sync_playwright() as p:
        b = p.chromium.launch(args=["--use-fake-ui-for-media-stream", "--use-fake-device-for-media-stream"])
        def new_ctx(lat, lng):
            c = b.new_context(bypass_csp=True, viewport={"width": 390, "height": 800}, geolocation={"latitude": lat, "longitude": lng},
                              permissions=["geolocation", "microphone"])
            setup(c); return c
        c1, c2 = new_ctx(12.97, 77.59), new_ctx(12.99, 77.62)
        a, r = c1.new_page(), c2.new_page()
        errs = []
        for pg in (a, r): pg.on("pageerror", lambda e: errs.append(str(e)))

        a.goto(BASE); a.fill("#name", "Asha"); a.fill("#rideName", "Sunday ride"); a.click("#createBtn")
        a.wait_for_selector("#ride:not(.hidden)")
        code = a.inner_text("#rideCode"); check("create ride gives a 6-char code", len(code) == 6)
        check("ride title shown", "Sunday ride" in a.inner_text("#rideTitle") or a.wait_for_function("document.getElementById('rideTitle').textContent.includes('Sunday')"))

        r.goto(f"{BASE}/r/{code}")
        check("invite link prefills code", r.input_value("#code") == code)
        r.fill("#name", "Ravi"); r.click("#joinBtn"); r.wait_for_selector("#ride:not(.hidden)")

        a.wait_for_function("document.querySelectorAll('#riderList li').length === 2")
        check("host sees both riders", "Ravi" in a.inner_text("#riderList"))
        r.wait_for_function("document.querySelectorAll('.stub-marker').length === 2")
        check("joiner sees 2 map markers", True)
        tags = r.eval_on_selector_all(".stub-marker .tag", "els => els.map(e => e.textContent)")
        check("markers carry rider names", sorted(tags) == ["Asha", "Ravi"])

        a.click("#destBtn"); a.type("#destQuery", "nandi", delay=60)
        a.wait_for_selector("#destResults li.place")
        check("place suggestions appear while typing, without pressing Search", a.eval_on_selector_all("#destResults li.place", "e => e.length") == 2)
        check("suggestions are biased to where the rider is (Bengaluru), not a far country", any("lat=12.97" in u and "lon=77.59" in u for u in SEEN))
        check("each suggestion shows its distance from me", "km" in a.inner_text("#destResults li.place >> nth=0"))
        check("a mountain result is marked with a peak icon and listed first", "⛰️" in a.inner_text("#destResults li.place >> nth=0") and "Nandi Hills" in a.inner_text("#destResults li.place >> nth=0"))
        a.click("#destResults li >> nth=0")
        a.wait_for_function("document.getElementById('destInfo').textContent.includes('Time to reach')", timeout=15000)
        plan = a.inner_text("#destInfo")
        check("summit planner shows distance, time up and down, climb and level", all(k in plan for k in ["Walking distance", "52 km", "Time to reach", "Back down", "Climb", "Summit height", "Level"]))
        check("summit planner estimates steps from the distance", "69,333" in plan)
        check("summit planner shows calories and water", "Calories" in plan and "kcal" in plan and "Water" in plan)
        check("summit planner uses Naismith's rule for the time", "h" in a.inner_text("#destInfo") and "Naismith" in plan)
        check("the destination is shown as a mountain", "⛰️" in a.inner_text("#destLabel"))
        a.screenshot(path="/home/claude/trail_planner.png")
        a.fill("#songInput", ""); a.type("#songInput", "kesar", delay=60)
        a.wait_for_selector("#songResults li.place")
        check("song suggestions appear while typing", "Kesariya" in a.inner_text("#songResults") and "Arijit Singh" in a.inner_text("#songResults"))
        a.screenshot(path="/home/claude/ride_suggest.png")
        a.click("#songResults li >> nth=0")
        r.wait_for_function("document.getElementById('riderList').textContent.includes('Kesariya')")
        check("picking a song shares it with the group", True)
        r.wait_for_selector("#spotifyBtn:visible")
        check("Connect Spotify button shows when the server has a Spotify client id", "Connect Spotify" in r.inner_text("#spotifyBtn"))
        r.click("#spotifyBtn")
        r.wait_for_url("**/r/**", timeout=20000); r.wait_for_load_state("load")
        r.wait_for_function("document.getElementById('spotifyBtn').textContent.includes('connected')", timeout=25000)
        check("returning from Spotify login connects the account (code exchanged, no secret in the page)", any("code_challenge=" in u and "client_id=testclient" in u and "code_challenge_method=S256" in u for u in SEEN))
        a.wait_for_function("document.getElementById('riderList').textContent.includes('Tum Hi Ho')", timeout=30000)
        check("what Ravi plays on Spotify shows under his name for the other rider", "Tum Hi Ho – Arijit Singh" in a.inner_text("#riderList"))
        a.screenshot(path="/home/claude/ride_spotify.png")
        r.wait_for_function("document.getElementById('destLabel').textContent.includes('Nandi')")
        check("destination syncs to other rider", True)
        r.wait_for_function("document.getElementById('riderList').textContent.includes('to go')")
        check("distance to destination shown", "km" in r.inner_text("#riderList"))

        a.wait_for_function("!document.getElementById('navBar').classList.contains('hidden')")
        check("route summary shows time and distance", "min" in a.inner_text("#navEta") and "km" in a.inner_text("#navEta"))
        check("route line drawn on map", a.evaluate("window.__routePts") == 4)
        a.click("#navStart")
        a.wait_for_function("document.getElementById('navText').textContent.includes('NH 44')")
        check("navigation banner shows next turn", "right" in a.inner_text("#navText").lower() and "km" in a.inner_text("#navDist"))
        check("riders still live during navigation", a.evaluate("document.querySelectorAll('.stub-marker').length") >= 2)
        a.click("#fitBtn"); a.click("#navStop")
        check("exit navigation hides banner", a.evaluate("document.getElementById('navBanner').classList.contains('hidden')"))

        r.fill("#songInput", "Test song - Test artist"); r.click("#songBtn")
        a.wait_for_function("document.getElementById('riderList').textContent.includes('Test song')")
        check("now-playing syncs", True)

        r.reload(); r.wait_for_selector("#ride:not(.hidden)")
        r.wait_for_function("document.querySelectorAll('#riderList li').length === 2")
        check("reloading the app puts the rider straight back in the ride", r.inner_text("#rideCode") == code)
        a.wait_for_function("document.querySelectorAll('#riderList li.offline').length === 0")
        check("same rider identity kept (still 2 riders, not 3)", a.eval_on_selector_all("#riderList li", "e => e.length") == 2)
        r.click("button[data-tab=media]")
        r.set_input_files("#fileInput", files=[{"name": "ride.png", "mimeType": "image/png", "buffer": png_bytes()}])
        a.click("button[data-tab=media]")
        a.wait_for_function("document.querySelectorAll('#gallery .item').length === 1")
        check("uploaded photo appears for everyone", True)
        loaded = a.eval_on_selector("#gallery img", "i => new Promise(res => i.complete ? res(i.naturalWidth) : i.onload = () => res(i.naturalWidth))")
        check("photo downloads and decodes", loaded == 8)

        a.click("button[data-tab=call]"); r.click("button[data-tab=call]")
        a.click("#callBtn"); r.wait_for_function("document.getElementById('callBtn').textContent.includes('Join call')")
        check("other rider is told a call is running", True)
        r.click("#callBtn")
        a.wait_for_function("[...document.querySelectorAll('#callList li')].some(li => li.textContent.includes('Ravi') && li.textContent.includes('Connected'))", timeout=15000)
        r.wait_for_function("[...document.querySelectorAll('#callList li')].some(li => li.textContent.includes('Asha') && li.textContent.includes('Connected'))", timeout=15000)
        check("two riders connected by WebRTC voice", True)
        a.screenshot(path="/tmp/ride_call.png")
        a.click("button[data-tab=riders]")
        a.screenshot(path="/tmp/ride_riders.png")
        r.click("#callBtn")
        a.wait_for_function("document.querySelectorAll('#callList li').length === 1")
        check("leaving the call updates the roster", True)

        # walk a short stretch (~11 m every 2.3 s) so the server records a track, then finish the ride
        for i in range(1, 7):
            c1.set_geolocation({"latitude": 12.97 + i * 0.0001, "longitude": 77.59}); time.sleep(2.3)
        a.once("dialog", lambda d: d.accept()); a.click("#finishBtn")
        for pg in (a, r): pg.wait_for_selector("#summary:not(.hidden)")
        check("ride cards appear for every rider when the ride is finished", True)
        chips = a.eval_on_selector_all("#sumChips button", "els => els.map(e => e.textContent)")
        check("group card plus one card per rider", chips[0].endswith("Group") and any("Asha" in c for c in chips) and any("Ravi" in c for c in chips))
        a.click("#sumChips button >> nth=0")
        with a.expect_download() as d1: a.click("#sumDl")
        gp = "/tmp/ride_group_card.png"; d1.value.save_as(gp)
        check("group card downloads as a 1080x1920 PNG", d1.value.suggested_filename == "trailcrew-group.png" and open(gp, "rb").read(24)[16:24] == struct.pack(">II", 1080, 1920))
        a.click("#sumChips button:has-text('Asha') >> nth=0")
        with a.expect_download() as d2: a.click("#sumDl")
        d2.value.save_as("/tmp/ride_rider_card.png")
        check("rider card downloads separately", d2.value.suggested_filename == "trailcrew-Asha_R.png".replace("Asha_R", "Asha"))
        a.screenshot(path="/tmp/ride_summary.png")
        r.reload(); r.wait_for_selector("#summary:not(.hidden)")
        check("reopening the app after the ride still shows the cards", True)

        c2.close()
        a.wait_for_function("document.getElementById('riderList').textContent.includes('Offline')", timeout=10000)
        check("rider shows offline after disconnect", True)

        h = c1.new_page(); h.goto(BASE); h.screenshot(path="/tmp/ride_home.png")
        check("no uncaught page errors", not errs or print(errs))
        b.close()
finally:
    srv.terminate()

print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
