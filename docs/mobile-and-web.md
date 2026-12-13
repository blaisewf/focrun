# Mobile and website builds

Controller Studio shares the static Next.js workbench, bundled schemas, and Rust protocol and configuration core across the website and Tauri apps. The website first loads over HTTPS in production and caches its application files for offline use. The Tauri apps package those files with the app.

## Connection paths

| Surface | Connection path | Notes |
| --- | --- | --- |
| Website (Desktop & Mobile) | **Web Serial** (desktop Chromium), **Web Bluetooth** (desktop Chromium, **Android Chrome**, and **iPhone Bluefy**), and **WebSocket Bridge** (`ws://`/`wss://`, works on **iPhone Safari** and every browser). Full offline configuration, log analysis, firmware staging, DBC decoding, and `.vescpkg` tools work offline via Service Worker. | Tap **Share → Add to Home Screen** on iPhone Safari or **Install app** on Android Chrome to run full-screen like a native app. |
| Android app | Native TCP/UDP full-duplex transport (`controller_exchange`/`controller_collect`) plus bundled WebAssembly core. | Physical LAN/BLE/USB host qualification tracked in [roadmap](../ROADMAP.md). |
| iPhone app | Native TCP/UDP full-duplex transport with iOS Local Network usage description plus serialized local WebAssembly runtime. | Physical LAN/BLE/signing qualification tracked in [roadmap](../ROADMAP.md). |

Browser permission availability comes from [Web Serial](https://developer.mozilla.org/en-US/docs/Web/API/Web_Serial_API) and [Web Bluetooth](https://developer.mozilla.org/en-US/docs/Web/API/Web_Bluetooth_API). Native integration targets [Android USB host](https://developer.android.com/develop/connectivity/usb/host), [Android local network permissions](https://developer.android.com/privacy-and-security/local-network-permission), [Apple Local Network privacy](https://developer.apple.com/documentation/technotes/tn3179-understanding-local-network-privacy), and [Core Bluetooth](https://developer.apple.com/documentation/corebluetooth).

The browser and supported native webviews run the WASM session in a module worker. The iPhone app uses the same serialized session within the WebView, with assets loaded from the app bundle. This covers WebKit's limitation on workers loaded from a custom URL scheme. Long session operations such as parsing large logs need device performance measurements on this path. [WebKit custom-scheme worker issue](https://bugs.webkit.org/show_bug.cgi?id=206741).

Keep native BLE and Android USB adapters behind the existing framed device-link interface. Use the same Rust decoder and read-command allowlist on every transport. Check real-device reads first, with route-specific tests for permission prompts, unplugging, reconnect, sleep and resume, and multiple CAN targets. Configuration and firmware mutations stay available in the simulator while physical routes are qualified.

## Website

Build from the repository root with the usual Rust and web prerequisites.

```sh
npm --prefix apps/workbench ci
npm --prefix apps/workbench run build
```

Serve `apps/workbench/out` over HTTPS (Vercel, GitHub Pages, Cloudflare Pages, Netlify, or local HTTPS). For **Vercel**, import the repository root directly—[vercel.json](../vercel.json) and [vercel-build.sh](../apps/workbench/scripts/vercel-build.sh) automatically install the minimal Rust/WASM toolchain, download digest-verified `wasm-bindgen 0.2.130`, build `apps/workbench/out`, and configure PWA/WASM headers. For subpath hosting (such as `https://<user>.github.io/controller-studio/`), set `NEXT_PUBLIC_BASE_PATH=/controller-studio` when running `npm --prefix apps/workbench run build`, or trigger the [Deploy web app (GitHub Pages)](../.github/workflows/pages.yml) workflow. No server API is needed. Use **Add to Home Screen** (iPhone Safari) or **Install app** (Android Chrome) to install as a full-screen offline PWA. [Web app installation requirements](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable).

## Android development preview

Follow the [Tauri mobile prerequisites](https://v2.tauri.app/start/prerequisites/#android). The preview workflow uses JDK 21, Android SDK 37, and NDK 29.0.14206865 with Tauri 2.13. Set `JAVA_HOME`, `ANDROID_HOME`, and `NDK_HOME` to those installations.

```sh
rustup target add aarch64-linux-android x86_64-linux-android
cd apps/workbench
npm ci
npm run tauri -- android init --ci --skip-targets-install
npm run tauri -- android build --ci --debug --apk --target aarch64 x86_64 -- --locked
```

The debug APK is intended for sideloading to ARM64 Android phones or an x86-64 emulator. A Play Store build needs release signing and an Android App Bundle. [Tauri Google Play packaging](https://v2.tauri.app/distribute/google-play/).

### Check the Android app in an emulator

Start an Android 16 x86-64 emulator with Android System WebView. Use `adb devices` to find its serial and install the debug APK on that emulator. Start the CLI simulator from the repository root in a separate terminal.

```sh
cargo run --locked -p controller-cli -- simulate
```

Run the smoke test from the repository root with the emulator serial and the path to the downloaded or locally built debug APK.

```sh
adb -s emulator-5554 install -r ./controller-studio-android-debug.apk
npm --prefix apps/workbench run test:android -- emulator-5554
```

The test restarts the app, checks the bundled dashboard at phone width, moves the virtual throttle and reads the CLI simulator's identity over native TCP. The Android emulator routes `10.0.2.2` to the host's loopback interface. [Android Emulator network addresses](https://developer.android.com/studio/run/emulator-networking-address).

## iPhone development preview

Use macOS with Xcode and the [Tauri iOS prerequisites](https://v2.tauri.app/start/prerequisites/#ios). From the repository root:

```sh
rustup target add aarch64-apple-ios
cd apps/workbench
npm ci
npm run tauri -- ios init --ci --skip-targets-install
npm run tauri -- ios build --ci --no-sign --archive-only -- --locked
```

This produces an unsigned Xcode archive and an unsigned `.ipa` (`controller-studio-iphone-unsigned.ipa`) for sideloading tools (AltStore, SideStore, Sideloadly, TrollStore) or Xcode re-signing. Direct Safari OTA installation (`itms-services://`) or TestFlight distribution requires an Apple-signed `.ipa` with a matching Ad-Hoc, Enterprise, or App Store provisioning profile. [Tauri App Store packaging](https://v2.tauri.app/distribute/app-store/).

The [native mobile preview workflow](../.github/workflows/mobile-preview.yml) runs manually and keeps these artifacts separate from the desktop and web release. The verified Android artifact contains ARM64 and x86-64 libraries and passes Android signature verification. The iPhone job uploads both `iphone-unsigned-ipa` (`controller-studio-iphone-unsigned.ipa`) and `iphone-unsigned-archive` (`controller-studio-iphone-unsigned.zip`), targeting iOS 15.0+ with the Local Network usage description. [Android build](https://github.com/blaisewf/controller-studio/actions/runs/48677143396/job/149618081988), [iPhone build](https://github.com/blaisewf/controller-studio/actions/runs/48676786715/job/149616844079).

Android and iPhone lifecycle and hardware checks remain on the [roadmap](../ROADMAP.md).
