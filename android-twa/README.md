# BELANJA Android TWA

Android Trusted Web Activity project configuration for BELANJA.

- App name: BELANJA
- Android application ID: `com.sentralogis.belanja`
- Verified web origin: `https://belanja.sentralogis.com`
- Start URL: `/dashboard`
- Web manifest: `https://belanja.sentralogis.com/manifest.webmanifest`
- Launcher icon source: `https://belanja.sentralogis.com/logo_belanja.png`

## Current status

This folder documents the Android build workflow. The native Android project and APK have
not yet been generated. Do not add an APK download button to the login page until a signed
APK has been built, installed, and verified.

## Build prerequisites

1. A workstation with Node.js, Java JDK, and Android SDK / Build Tools installed.
2. Bubblewrap CLI: `npm i -g @bubblewrap/cli`.
3. The production web origin must serve the PWA manifest and icon over HTTPS.
4. Generate the signing key locally and keep the keystore and passwords private.
5. The SHA-256 certificate fingerprint must be published in
   `public/.well-known/assetlinks.json` before TWA fullscreen verification can succeed.

## Generate the Android project

From the repository root, after the production web manifest and icon have been checked:

```bash
bubblewrap doctor
bubblewrap init --manifest ./twa-manifest.json
```

Review the generated project before building. Use the same signing key for every future
release of this package ID.

## Signing key safety

The keystore (default path: `android.keystore`) and all passwords/private credentials
must remain outside Git and must never be uploaded to chat. Back up the keystore securely.
Losing it can prevent updates to the same Android application identity.

## Build

After the signing key and Android SDK are configured:

```bash
bubblewrap build
```

Test the resulting APK on a physical Android device before publishing or exposing a download
link. Confirm the app opens the correct BELANJA domain and that Digital Asset Links verification
succeeds (fullscreen, without browser address bar).
