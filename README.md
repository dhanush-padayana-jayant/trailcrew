# TrailCrew 🥾

A live app for hiking groups. Create a hike, share the code, and everyone sees each other on a topographic map in real time. Search a mountain and the app tells you the walking distance, climb, time and steps to reach the top.

TrailCrew is built on the same code as RideCrew (the motorcycle version): the live map, group call, photo album, friends, profiles and security are the same, with hiking added on top.

**Features**
- **Summit planner**: search a mountain by name (peaks from OpenStreetMap are listed first, marked ⛰️), or pick any spot on the map. From where you stand the app shows **walking distance, time to reach, time back down, total climb, summit height, estimated steps, a difficulty level and your arrival time**.
  - Distance: a foot route from the free public OSRM foot server (`routing.openstreetmap.de`), or straight line x 1.4 if no route is found.
  - Height and climb: [Open-Meteo](https://open-meteo.com) elevation, sampled along the route. Small bumps under 3 m are ignored.
  - Time: **Naismith's rule**, 5 km/h plus 1 hour for every 600 m climbed. Going down is taken as about 1.5 times faster than the climb. It is a rule of thumb for a fit walker with a light pack, not a promise: your pace, the weather and the trail change it.
  - Steps are **estimated** from distance at a 0.75 m stride. They are not read from a pedometer.
- **Calories and water**: the planner shows roughly how many kcal the walk burns (about 0.75 kcal per kg per km, plus about 0.94 kcal per kg for each 100 m climbed) and about 0.5 L of water per hour. Set your weight in Profile (65 kg is assumed). Your profile and your friends' pages show total calories from your finished hikes (distance only, climb is not recorded). All rough estimates.
- **Live location** of every hiker, with the name under the marker, on **OpenTopoMap** (contours and trails) by day and a darkened map at night
- **Route and navigation** on foot: route line, Start for follow mode with next-turn banner, off-route re-routing and optional voice
- **Now playing**: type a song, or connect Spotify (see below)
- **Photos and videos** shared into the hike's gallery, deleted 24 hours later
- **Group voice call** (WebRTC)
- **Hike cards**: tap 🏁 to finish and everyone gets a shareable 1080x1920 card with route, distance, time, estimated steps and pace, plus a group card
- **Hike history**, friends and invites, **profile pages**
- **Hiker profile**: pick **boy or girl**, skin tone, hair style (different styles for each) and hair colour. Dress your hiker from 8 slots: tops, pants, jacket, hat, boots, backpack, poles and tools, and gear. There are 338 items in many colours, some only for boys (tank tops, joggers, shorts) and some only for girls (fitted and racerback tops, leggings, skorts, capri pants, sun hat, headband). Gear includes trekking poles, an ice axe, a camera, binoculars, a headlamp, a water bottle, a compass and a summit flag. Every slot has free starter items and each hike you finish unlocks one more (boys have 236 to earn, girls 276). Your profile picture shows your head, hair, hat and top or jacket, with a badge.
- **Steps** are shown live in the hike, on the cards, on your profile and on your friends' pages. They are summed over all the hikes you finished.

## What counts as a hike
A hike counts (history, unlocks, profile) when you finish it with 🏁 while logged in **and walked at least 1 km** (change it with `MIN_HIKE_KM`). Walking-speed handling: readings under 0.5 m/s count as standing still, and anything above 12 m/s (43 km/h) is treated as a GPS glitch.

## How it works
A zero-dependency Node.js server (`server.js`) holds hikes in memory and talks to browsers over a hand-written WebSocket. The front end (`public/`) is plain JavaScript with [Leaflet](https://leafletjs.com). `public/items.js` (the hiker catalog and drawing) and `public/hike.js` (the planning maths) are shared with the tests.

Accounts, friends and history use the same storage as RideCrew: the server's own disk by default, or a free [Supabase](https://supabase.com) project (run `supabase/schema.sql`, then set `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` in Render). **Use a separate Supabase project and Render service from RideCrew** so the two apps do not share accounts and data. Internal names such as `rides` and `rider` in the API and database are unchanged; only the text people see says hike and hiker.

## Run locally
```bash
node server.js     # Node 20+, nothing to install
npm test           # 49 server, storage and item tests
python3 e2e/e2e.py && python3 e2e/e2e_accounts.py   # browser tests (Playwright)
```
GPS and the microphone need HTTPS (or localhost), so deploy it for real use.

## Deploy (Render)
1. New → Web Service → connect this repo; `render.yaml` sets the start command.
2. Optional: add `SUPABASE_URL` and `SUPABASE_SERVICE_KEY` so accounts survive restarts.
3. Open the `https://….onrender.com` URL on your phone and start a hike.

## Settings (environment variables)
| Variable | Default | What it does |
|---|---|---|
| `MIN_HIKE_KM` | 1 | Distance a hiker must walk for the hike to count. |
| `MAX_UPLOAD_MB` | 150 | Largest photo or video. |
| `MAX_MEDIA_PER_ROOM` | 400 | Files per hike. |
| `SPOTIFY_CLIENT_ID` | none | Turns on Connect Spotify (redirect URI `https://YOUR-APP.onrender.com/`). |
| `SESSION_SECRET` | automatic | Signs logins. |
| `CONTACT_EMAIL` | none | Shown on the privacy page. |
| `ANDROID_PACKAGE`, `ANDROID_SHA256` | none | For the Google Play wrapper (`/.well-known/assetlinks.json`). |

## Honest limitations
- **Not tested on real phones or with the real services.** The automated tests use stand-ins for the map, Photon search, Open-Meteo elevation and the foot router. The numbers in the summit planner are estimates and have not been compared with real hikes.
- The free foot router and elevation service are public demo services with no guarantee; if they fail the card shows rougher numbers or says it could not plan.
- Many mountains are only partly in OpenStreetMap; the start of the route is your current position, so a summit far away gives a long distance and an unrealistic time. Trails that are not mapped may not be found.
- Steps are estimated from distance, not counted. Elevation gain on the finished hike cards is not recorded (phone altitude is unreliable).
- The clothing and gear are drawn as simple cartoon shapes; brand names are not used.
- Group voice uses Google's STUN server and no TURN relay, so some networks will not connect. Positions are only recorded while the app is open.
- Hikes are held in memory; a server restart ends them. Free hosts sleep when idle.
- Mountain areas often have no mobile signal. Do not depend on this app alone for navigation or emergencies.

## Safety
Check the weather, carry water and a paper or offline map, and tell someone your plan. Stop before using your phone on rough ground.

## Security and Play Store
See [SECURITY.md](SECURITY.md) and [android/PLAY_STORE.md](android/PLAY_STORE.md). Pages: `/privacy`, `/terms`, `/delete-account`.

Licence: MIT.
