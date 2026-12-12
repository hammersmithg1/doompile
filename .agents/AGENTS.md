# Doompile

Work from the project repository. Use the pinned Node version through mise and install dependencies with npm ci. Keep generated exports in sync with npm run shared:generate. The generated design assets are required inputs.

The product lives in packages/app: one React Native interface for web, iOS and macOS, with one Tiptap editor in packages/editor. Keep platform hosts thin. The only browser extension is the iOS Safari search redirect in apps/ios/GigaSearch, with provider selection in the app settings. Desktop browser extensions, the web search-install demo, and the previous browser capture and Share/Action extensions are removed.

- Use the task/review cycle below. Before an application release, ./infra/ops check (or the equivalent hosted npm run verify) must pass for the candidate. Browser changes also require npm run verify:ui; native workflows test the affected iOS and macOS targets. Count successful CI results instead of duplicating them locally.
- Complete a [design review](../docs/design/system.md#дизайн-ревью) before merging or releasing any visible change, including fixes, copy, gestures and motion. Open and inspect captures of the actual candidate on every affected surface. For motion, inspect the intermediate frames. Fix visual defects, review fresh captures and report the reviewed states and evidence. Passing automated tests does not complete the review.
- Keep experiments on staging. Use immutable release snapshots and verify the selected image before promoting it. Retain verified backups and roll back application images separately from databases.
- Read instance settings from environment variables and local operator instructions. Load credentials through the configured secret provider. Keep operator addresses, identities, credentials, runtime data and backups outside tracked files.
- Preserve installed client paths. The web entry at /doompile rewrites to the application. API, OAuth, note links and assets retain their origin paths.
- Keep Next development servers, SQLite, object storage and Caddy administration private. During diagnostics, redact credentials and note contents.
- Hosted Actions jobs verify and build releases. The delivery server pulls receipts for its configured main branch. Preserve native symbols and manifests. Publish the immutable Mac ZIP before the signed appcast and verify release availability.

See docs/server-operations.md and docs/apple-signing-setup.md.

## Task, review, release

1. Finish the requested change as one working candidate. During implementation, use focused checks for the behavior being edited. Keep draft commits local or on the feature branch without starting full workflows.
2. Review the whole candidate and record all findings before fixing them. For visible changes, inspect actual captures on the affected surfaces, including intermediate motion frames. Fix a blocking failure immediately only when it prevents the review from continuing.
3. Apply the findings as one batch. Recheck the affected behavior and review fresh captures of changed states. Repeat the cycle if concrete findings remain; run wider checks when shared code or a regression justifies them.
4. Release the reviewed candidate. Use the required CI checks once per candidate, preserve their results, and reuse them during packaging. Build one final staging snapshot, verify it, then promote that image. Report actual web/native availability.

Once the reviewed release candidate has an exact `main` SHA and hosted run, prepare one immutable staging image in parallel with final hosted CI. Run its API checks, restart that same image, verify persistence, retain a verified backup, and remove only the probe's own fixtures. Pause automatic receipt processing before final receipts arrive and resume it after promotion. Promote only after all required gates for that same SHA pass, a fresh remote `main` check still matches, and the verified image digest is unchanged. If release source or build inputs change, select a new candidate and image; never relabel the old image for another source SHA.

Do not run the full suite, rebuild every native target, deploy staging, or cancel an active CI run after each small fix. Finish the review pass and the correction batch first. An unchanged application remains covered by its successful checks when only instructions, the review report or other documentation change.

Full candidate CI is explicit: dispatch the Doompile workflow for the ready branch, or mark a pull request ready for review. A normal push to a feature branch does not start it. After a correction batch, dispatch one new review run if its results are needed. Main keeps its release validation gate; do not add another local copy of those checks. The Mac packaging job reuses its successful validation job from the same main run.

Use the short feedback loop by default for UI work: a private live web preview while editing, then `scripts/native-preview.py` for the affected Apple platform and scenario; see [native preview](../docs/native-preview.md). It bundles current JS/editor sources, reuses the verified native shell and collects actual native captures. Do not start full native builds or release workflows after each layout, copy or animation edit. Native input changes invalidate the shell; finish that change batch before building it once. For a reviewed shell needed on `main`, use `--export-shell` and an explicit successful `--seed-run` to transfer it instead of compiling identical native inputs again. These focused checks do not replace the ready candidate's required validation, design review or release gates.

Use the default lightweight native-preview evidence for routine review: captures, video, test.log and provenance. Request `--full-diagnostics` only when the omitted build or device diagnostics are needed. Preserve the exported shell artifacts for Actions seed transfer; visual review does not require downloading them to the devbox.

`native-preview.py` covers iOS and macOS. For Watch, use the targeted `watch_only=true` workflow and collect `watch-recording-evidence` with `scripts/watch-evidence.py`, selecting the exact run and commit. The collector verifies the attempt, SHA and ZIP CRC. Download the full Watch archive only for missing diagnostics; preserve the producer's `diagnosticsOnly` and `releaseProof` flags.

Freeze live UI inputs during automated interaction and motion captures; hot reload can interrupt the state being measured. Give parallel agents separate test configurations and output directories, and serialize browser-heavy review passes on a small devbox.

Focused UI tests must create and clean up their own required data. Run them against an isolated empty dataset so existing preview notes cannot hide dependencies between tests.

When correcting a UI test driver, replay the failing sequence and its preceding states in the focused preview, including hot theme changes and app restarts when relevant. Check the actual caret, bounds and pixel-crop dimensions before interpreting a failure. For a black or blank capture, compare the original file's SHA and decoded pixels before deciding to run another check. Set a scenario's time allowance from measured execution time within the existing overall cap.

Choose one affected preview scenario for the normal short loop: `daily` (the default), `editor`, `navigation`, or iOS-only `task`. Run the native-input probe with `--platform ios --scenario task`. Use `--scenario both` explicitly for broader Daily and Editor coverage; cold XCTest startup can exhaust the overall cap even when app and runner compilation are skipped. Do not raise that cap or rebuild an unchanged app to compensate.

When native input changes are limited to `apps/native/PreviewTests.swift`, `apps/native/NotesTests.swift`, and/or the exact runner-only codec fixture `apps/native/fixtures/browser-compat.mp4`, use `--runner-seed-key` with a compatible prior cache key. The preview compiles only the selected PreviewTests runner and its fixture; NotesTests is excluded from that build. It preserves the app and frameworks; review `runner-refresh.json` and the native captures. A mismatched seed must fail before app compilation. Do not turn a test-selector or fixture correction into a full app rebuild. Export the refreshed shell for a later explicit `--seed-run` transfer to `main`.

Instruction/documentation-only changes do not build or release the application. For workflow changes, run actionlint and relevant infrastructure tests. Changes limited to workflow triggers or validation reuse can be committed with [skip ci] after those checks; changes to app inputs, compilation, signing or delivery still require their affected build/integration checks.
