# Doompile for iOS

The iPhone app runs the same React Native components and controller as web and macOS. The native host manages the atomic cache, Keychain session, offline Tiptap editor in WKWebView, microphone, Watch transfers, system photo picker, Home Screen actions and local alerts. The existing `app.doompile` identity and signing team are retained. The only browser extension embedded in the app is the Safari search extension in `GigaSearch`, which shares the selected search provider through `group.app.doompile`. The [Share extension](Share/ShareViewController.swift) writes a URL, text or one re-encoded image to an account-bound local queue. The app acknowledges the item only after committing its daily block on disk. The extension has no session or Keychain entitlement.

From a Mac with Xcode 26 and CocoaPods, run from the repository root:

```sh
mise exec -- npm ci
mise exec -- python3 apps/native/prepare.py ios
open apps/ios/Doompile.xcworkspace
```

Set `DOOMPILE_PUBLIC_URL` before preparation. Browser device approval uses the existing account, while notes and unsent edits are cached locally. UI validation uses a separate local review namespace and does not change server notes.

The hosted iOS workflow compiles and tests the actual bundled app, uploads light/dark empty/list/editor captures as `ios-notes-review`, then signs and uploads main releases to the existing TestFlight app. [Manual signing](../../docs/apple-signing-setup.md) requires profiles for the phone, Watch app, Watch widget, Share and Safari. `apps/ios/scripts/testflight.sh` keeps temporary signing inputs isolated and preserves IPA and dSYMs with source manifests.
