# Doompile for macOS

The Mac app hosts the common React Native components and controller using the matching Microsoft React Native macOS runtime. It uses the same offline Tiptap editor in WKWebView, atomic cache storage and Keychain session storage as iOS. The original `app.doompile.macos` bundle identity, app icon, Sparkle 2.10 runtime and signed update channel are preserved. Browser extensions and the experimental search-setup deep link are not bundled with the Mac app. The Safari search extension is retained only in the iOS app.

On a Mac with Xcode 26 and CocoaPods:

```sh
mise exec -- npm ci
mise exec -- npm run macos:build
```

Set `DOOMPILE_PUBLIC_URL`, `DOOMPILE_MACOS_UPDATE_FEED_URL` and `DOOMPILE_MACOS_UPDATE_PUBLIC_KEY` before building for an installed update channel. The private key remains in setec. CI compiles the actual app, checks create/edit/relaunch/delete/undo, and preserves light/dark screenshots in `macos-notes-review`.

Main releases keep the increasing build numbers and existing signed Sparkle appcast. Personal ZIPs are signed with the existing update key; Developer ID/notarized downloads remain available through the separate release input. Delivery publishes the immutable ZIP before the appcast and preserves symbols and manifests.
