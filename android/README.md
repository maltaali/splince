# Splince for Android

This is a [Trusted Web Activity](https://developer.chrome.com/docs/android/trusted-web-activity): a small
app that shows the web client of one Splince server full screen, using the browser installed on the phone.
It contains no code of its own.

Why not a WebView or a rewrite:

- Notifications and the unread badge use standard web push. No Firebase project and no Google keys are needed.
- The client is updated together with the server. A new APK is only needed when this folder changes.
- Keys and messages stay in the browser's storage for the site, protected by the browser's sandbox.

Clearing the browser's data for the site therefore also removes the messages from the phone.

## Build

An app is tied to one server, because Android checks that app and website belong together.
You need JDK 17 or newer, the Android SDK (platform 37) and Gradle 9.6:

```sh
cd android
gradle assembleRelease -PsplinceUrl=https://splince.example.com
```

The APK is written to `app/build/outputs/apk/release/`. It is signed if these variables are set:
`ANDROID_KEYSTORE_FILE`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.
Create a key once and keep it safe; without it you cannot publish updates:

```sh
keytool -genkeypair -v -keystore splince.jks -alias splince -keyalg RSA -keysize 4096 -validity 10000
```

The release workflow builds the APK in a fork without a local SDK. Set the repository variable
`ANDROID_SPLINCE_URL` and the secrets `ANDROID_KEYSTORE_BASE64` (output of `base64 -w0 splince.jks`),
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` and `ANDROID_KEY_PASSWORD`.

## Link the app to the server

The server must confirm the app's signing key. Print the fingerprint:

```sh
keytool -list -v -keystore splince.jks -alias splince | grep SHA256
```

Put it into the server's `.env` and run `./splincectl start`. Separate several fingerprints with commas.
If you publish through Google Play, use the fingerprint of the Play signing key.

```sh
ANDROID_APP_FINGERPRINTS=AA:BB:CC:...
```

The server then serves `https://splince.example.com/.well-known/assetlinks.json` for the package
`com.maltasphere.splince`. If the app shows an address bar, the fingerprint does not match or the file cannot
be reached. After fixing it, reinstall the app: Android checks the link during installation.
