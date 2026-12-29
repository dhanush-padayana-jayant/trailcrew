# Putting TrailCrew on Google Play (web-app version)

The Play Store app is a thin Android wrapper (a Trusted Web Activity) around the TrailCrew website. It runs your site full screen in Chrome's engine, so every update you push to GitHub reaches users without a new Play release.

## 0. Before you start
- **Play Console account**: one-time US$25, only you can create it: https://play.google.com/console/signup
- **A personal account created after 13 Nov 2023 must run a closed test first**: at least 12 testers opted in for 14 days in a row, then you apply for production. Plan about 3 weeks. (An organisation account is exempt, but needs business verification.)
- **Hosting**: Render's free plan sleeps when idle and takes up to a minute to wake. Users will hate that in an installed app. Move to a paid always-on plan, ideally with your own domain. Pick the final address *before* you build, because the app is tied to it.
- On Render set these: `SESSION_SECRET` (long random text), `SUPABASE_URL`, `SUPABASE_SERVICE_KEY`, `CONTACT_EMAIL` (shown in the privacy policy; Play requires a contact), `ANDROID_PACKAGE` and `ANDROID_SHA256` (step 3).

## 1. Build the Android App Bundle (on your own computer)
You need Node 18+, a JDK 17 and the Android command line tools (Bubblewrap downloads them for you the first time).
```
npm i -g @bubblewrap/cli
mkdir trailcrew-android && cd trailcrew-android
bubblewrap init --manifest=https://YOUR-APP.onrender.com/manifest.webmanifest
```
Answer the prompts (or copy `twa-manifest.json` from this folder first and edit `packageId`, `host` and the URLs). Choose a package name like `com.yourname.trailcrew`: it can never change once published. Let it create a signing key, and **back up `trailcrew-upload.keystore` and its passwords somewhere safe** (not in GitHub).
```
bubblewrap build
```
This makes `app-release-bundle.aab` (upload this to Play) and an `.apk` for testing on your phone.

## 2. Create the app in Play Console
1. All apps → Create app. Name "TrailCrew", App, Free.
2. Turn on **Play App Signing** when asked (default). Upload `app-release-bundle.aab` to **Testing → Closed testing**.
3. Add 12+ testers' Gmail addresses to the closed test and send them the opt-in link. Keep them opted in 14 days.

## 3. Link the app to your website
Play re-signs your bundle, so use *its* fingerprint: Play Console → your app → **Setup → App signing → "App signing key certificate" → SHA-256**. Put that value in Render as `ANDROID_SHA256` and your package name as `ANDROID_PACKAGE`. Check that `https://YOUR-APP.onrender.com/.well-known/assetlinks.json` shows them. (Also add the **upload key** fingerprint, separated by a comma, if you want your own sideloaded test build to open without the browser bar.) Without this link the app shows a Chrome address bar at the top.

## 4. Store listing
Files in `android/store/`:
- `app-icon-512.png` (icon)
- `feature-graphic-1024x500.png`
- `screenshot-1..4-*.png` (1080x1920 phone screenshots). Add 2 or more real ones from your phone showing the live map and the group call; I could not capture the map here because map pictures are not reachable from my environment.

Text you can paste:
- **Short description (80 chars)**: Hike together: live topo map, summit planner, group call and shared photos.
- **Full description**:
  TrailCrew keeps your hiking group together. Start or join a hike with a short code and see everyone live on a topographic map. Search a mountain to see the walking distance, climb, time and estimated steps to the top (Naismith's rule). Talk to the group with a group call, share photos and videos from the trail (kept for 24 hours), and build up your hiker profile: dress your boy or girl hiker in shirts, pants, jackets, hats, boots, backpacks and gear in many colours, finish hikes to unlock more, add friends, and look back at your hike history.
  Safety first: never handle your phone while riding. Mount it and use earphones.
- **Category**: Maps & Navigation (or Travel & Local). **Tags**: navigation, social.
- **Privacy policy URL**: `https://YOUR-APP.onrender.com/privacy`
- **Account deletion URL** (Data safety → account deletion): `https://YOUR-APP.onrender.com/delete-account`
- **Contact email**: the same one as `CONTACT_EMAIL`.

## 5. App content and Data safety form (answers that match what the app does)
- **Ads**: none. **Target audience**: 18+ (or 13+; do not choose children). **App access**: guests can use most features; give reviewers a test account (create one yourself and write its username and password in the "App access" instructions).
- **Data safety → Data collected** (all "encrypted in transit: yes", "you can request deletion: yes"):
  - Location, approximate and precise: collected, **shared** with other hikers in the hike, purpose App functionality, not optional (core feature), not stored after the ride.
  - Personal info: name (display name), user IDs (username): App functionality, Account management.
  - Photos and videos: collected, shared with the hike's hikers, App functionality, deleted after 24 hours.
  - Audio: the group call is peer to peer and not recorded or collected. If the form asks about voice or audio, say it is processed ephemerally and not collected.
  - App activity: hike history (routes, distance, steps, pace): collected, App functionality, kept until account deletion.
  - No data is sold. Third-party services that get data: OpenStreetMap, OSRM, Photon, Apple iTunes Search (search text/area) and optionally Spotify.
- **Permissions the app asks for**: location, microphone, camera/photos (for uploads). Location is foreground only; keep the screen on and the app open while riding.
- **Content rating**: answer the questionnaire honestly (users can interact and share location and media: choose "yes" for user interaction and shares location).

## 6. After the 14-day test
Play Console → Dashboard → **Apply for production**, answer the questions, then create the production release with the same bundle (raise `appVersion` in `twa-manifest.json` and run `bubblewrap update` + `bubblewrap build` for each new release; web-only changes need no new build).

## Things to know
- A web wrapper runs while the app is on screen. Android can pause a wrapped web app in the background, so live location can stop when the screen is off. The **native Android Studio version** we do next solves this with a proper foreground location service.
- Anyone can unzip an APK or AAB. This one contains only a link to your website, plus a signature; there is nothing to steal. See `SECURITY.md` for what protects the accounts and data.
