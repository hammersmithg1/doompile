# Optional GigaChat desktop search extension

The demo uses native browser search-engine registration first. Providers with
supported query URLs work without an extension. This optional helper adds
automatic query submission for GigaChat where no native query URL is available.

The Chromium and Firefox packages are optional GigaChat hand-off helpers. Default
search selection uses the browser's native OpenSearch/manual settings, without an
extension. The helper does not register or override a search provider and never
intercepts Google, Yandex or other ordinary search pages.

The native search URL configured by the user is
`https://doompile.space/giga_defaultsearch_demo/search#q={searchTerms}`.
The search term remains in the URL fragment. Two narrowly scoped DNR rules route
this owned gateway to the extension's local page before the gateway request;
query-string URLs are also supported for ordinary HTML search forms. The local
page saves a per-tab, expiring transfer in `storage.session`, then navigates to
GigaChat. The existing Safari `handoff.js` is copied without modifications and
submits through GigaChat's own form, preserving the transfer across Sber OAuth.

No native messaging, broad host permissions, background server or API credentials
are needed. The only host permissions are Doompile and GigaChat. A manual search
engine installation without this companion extension can open GigaChat, but a
website cannot submit text into a different origin; the demo must disclose that
limitation.

## Build

```sh
mise exec -- node apps/browser-extensions/build.mjs
mise exec -- node apps/browser-extensions/build.mjs --public-dir apps/web/public/downloads/extensions
```

The first command writes unpacked folders, unsigned source ZIPs and `manifest.json`
to `.build/browser-extensions`. The optional public directory receives only ZIPs
and their metadata. The metadata marks the archives `signed: false` and
`normalInstall: false`: these are test/source packages, not published store addons.

For local Chromium testing, enable Developer mode at `chrome://extensions` and
load `.build/browser-extensions/chromium`. For temporary Firefox testing, load
`.build/browser-extensions/firefox/manifest.json` from `about:debugging`.

## Ordinary-user distribution

- Chrome on Windows/macOS: publish the optional helper ZIP to Chrome Web Store, then link the demo
  button to the real listing. The website handles native search setup separately;
  installing the helper never changes the default search provider.
  A local CRX or a website cannot replace that normal installation flow.
- Yandex Browser: its official help supports Chrome Web Store extensions and
  manual default-engine registration. Before advertising automatic override,
  verify that flow in the target release; Chromium compatibility alone is not
  evidence that Yandex applies the default-search setting. Unpublished addons
  may be disabled again by Protect on browser restart.
- Firefox: distribute a Mozilla-signed XPI or AMO listing. A self-hosted signed
  XPI can be linked directly by the demo and use Firefox's install/default-search
  confirmation. A ZIP from this build is not signed and is not an ordinary-user
  installable XPI.

The `data-doompile-agentic-search` DOM attribute and
`doompile-agentic-search-ready` event signal that the addon is installed on the
demo page. They do not prove which engine the user currently selected.

## Focused check

```sh
mise exec -- node --test apps/browser-extensions/test/*.test.mjs
```

The tests exercise the real background source with browser API doubles; real
Chromium DNR/fragment/OAuth-hand-off evidence is retained in the task's private
proof directory. No test result should be described as a Firefox/Yandex browser
result unless it was run in that browser.
