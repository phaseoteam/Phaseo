# Phaseo nightly builds

App nightlies checks main at minutes 08 and 38 UTC. GitHub can delay scheduled runs. Each app has its own six-hour cooldown from its most recent published nightly. After that, the planner compares the tagged source with the current commit. It skips Markdown and unrelated changes. Shared dependencies, packaging files and the workspace lockfile can trigger both apps. The first run builds both. A failed build leaves the previous release as the comparison point.

In Actions, choose **App nightlies > Run workflow** on main to force desktop, Android or both. Set the Actions variable `PAUSE_NIGHTLY` to `true` to stop scheduled and manual releases. The pause is checked again when the publish job starts. Cancel any already-running publish job separately. Same-repository PRs changing the workflow run packaging checks without publishing or receiving signing credentials.

Find builds under GitHub Releases by the `desktop-v` or `android-v` prefix and `-nightly.YYYYMMDD.RUN` suffix. Each prerelease includes SHA256SUMS. Nightlies install separately from stable. They do not update automatically.

- Windows x64 ships a per-user installer (Phaseo-Nightly-Windows-x64-Setup.exe), portable ZIP and MSIX. The installer adds a Start menu shortcut and supports removal in Windows Settings. Run a newer installer to update. Windows may warn that the publisher is unknown. The MSIX requires signing before normal installation.
- macOS Apple silicon ships an unsigned DMG and ZIP. Gatekeeper may block them.
- Linux x64 ships a Debian package.
- Android ships a standalone APK for arm64 and x86_64. Install the signed release APK for updates. CI preview APKs use a debug key and must be uninstalled before switching. Firebase and Expo have separate Android app registrations for `app.phaseo.client.nightly` and `app.phaseo.client` using the same FCM project. Enable notifications in each installation independently. Rules and quiet hours apply to the account.

Before Android distribution, allow exactly `phaseo-nightly://auth/callback` alongside `phaseo://auth/callback` in Supabase Authentication > URL Configuration. Verify that signing in through a browser returns to the nightly app. To pair a computer, scan its QR code inside Nightly or paste the pairing link there. Opening a `phaseo://pair` link externally targets the stable app.

The Android build uses the existing public Supabase URL and anonymous key. Only the publishing job reads `ANDROID_NIGHTLY_SIGNING`, a JSON object with a `keystore` (base64 PKCS12 with a single private key) and `password` (same for store and key). Keep the original key backed up. Replacing it would prevent in-place updates. Never commit the signing material.

Run `node --test .github/scripts/nightly.test.mjs` to check the scheduling policy.
