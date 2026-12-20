# Server operations

Set the public HTTPS origins before deploying. The site is available at /doompile. Native clients use the origin, without /doompile. Keep staging on a separate origin with independent SQLite, S3 data, downloads and backups.

| Setting | Purpose |
| --- | --- |
| DOOMPILE_PROD_URL | Production origin |
| DOOMPILE_STAGING_URL | Staging origin |
| DOOMPILE_ADMIN_EMAIL | Optional verified account to grant administration |
| DOOMPILE_APPLE_APP_IDS | Comma-separated Apple team and bundle identifiers for Universal Links |
| DOOMPILE_YANDEX_CLIENT_ID / DOOMPILE_YANDEX_CLIENT_SECRET | Yandex sign-in |
| DOOMPILE_GOOGLE_CLIENT_ID / DOOMPILE_GOOGLE_CLIENT_SECRET | Optional Google sign-in |
| DOOMPILE_S3_ACCESS_KEY / DOOMPILE_S3_SECRET_KEY | Object-storage credentials |
| DOOMPILE_S3_ENDPOINT / DOOMPILE_S3_REGION / DOOMPILE_S3_BUCKET_PREFIX | Private media storage. Compose supplies the endpoint and prefix |
| DOOMPILE_STORAGE | Optional `filesystem` for local media storage. Filesystem is also used when no S3 endpoint is configured |
| DOOMPILE_DELIVERY_REPOSITORY / DOOMPILE_DELIVERY_REPOSITORY_ID | Trusted GitHub owner/repository and its numeric ID |
| DOOMPILE_DELIVERY_IDENTITY | Private age identity for receiving native archives |

Supply these values through the process environment or a secret provider. On a setec installation, use the delivery server's device scope for its instance settings and runtime credentials. The optional private .agents/local/instance.json accepts the origins, administrator, Apple app IDs and repository identity. Keep credentials in the secret provider. An existing agent_secrets.py wrapper is picked up by infra/ops, or can be selected with DOOMPILE_SECRETS_WRAPPER.

Register each deployment's OAuth callback at its provider. Keep the browser, iOS and macOS pointed at the intended origin. Configure signed Apple builds with DOOMPILE_PUBLIC_URL. See [authentication](authentication.md) and [Apple signing](apple-signing-setup.md).

When moving the same instance to another public origin, set DOOMPILE_PUBLIC_URL to the new origin and DOOMPILE_PREVIOUS_PUBLIC_URL to the old one in the Apple builds. Keep the previous origin in build settings so clients continue to use their existing on-device account storage. Update DOOMPILE_MACOS_UPDATE_FEED_URL to the new origin with the same feed path and signing key.

Keep `/notes/<uuid>` and `/.well-known/apple-app-site-association` for installed note links. Both `/doompile/downloads/macos` and `/downloads/macos` serve existing updaters. The notebook API is `/api/v2/notes`. Retain the application bundle identifiers and Sparkle key.

Use the pinned Node version, Docker Compose and rsync. These are individual operator commands. Run rollback only for an incident.

~~~sh
mise exec -- npm ci
./infra/ops check
./infra/ops deploy staging
./infra/ops status staging
./infra/ops promote
./infra/ops status prod
./infra/ops backup prod
./infra/ops rollback prod
~~~

Use ./infra/ops edge to validate and apply the Caddy configuration for the configured origins. App and S3 ports bind to loopback. The app retains its data when containers change. A production deployment backs up and verifies SQLite and S3. Rollback selects the saved app image. Restore data separately from a verified backup while the app is stopped.

Release snapshots and manifests live under releases/. Durable data, downloads, diagnostics, edge state and backups live under runtime/. To build from another checkout, pass its path via --source and set DOOMPILE_PROJECT_ROOT to the deployment root. A release ID can be deployed with ./infra/ops deploy prod --release RELEASE.

## Reviewed main release

1. Confirm the exact remote main SHA and its hosted run. Pause the automatic receipt timer before the receipts arrive and check that no receiver is running.
2. While validation runs, deploy one immutable staging snapshot of that SHA. Record the source, release ID and image digest. Use isolated test credentials and fixtures. Verify the API, restart the same image, verify persistence and keep a verified backup. Remove only the probe's own data.
3. Require all five checks (core, browser, iOS, macOS and Watch) for that SHA. Check the current remote main and the running staging image digest again. Promote the tested release. If a build input or release source changes, start a new candidate. Never relabel a previous image.
4. Verify production health, image identity, backup and receipt state. Resume the receiver after promotion and check the new TestFlight build and signed Mac download. On failure, retain diagnostic evidence and avoid releasing an unverified candidate.

## Automatic delivery

For an explicitly iOS-only release, start the **head commit** subject of the push to main with `[testflight-only] ` (including the space). All five checks and the usual TestFlight signing and availability checks still run. The push skips Mac publication and the web delivery receipt. Verify the staging image without promoting it. Before resuming receipt processing, check that only the iOS receipt is pending for this commit. Verify the archived iOS symbols and availability in App Store Connect. Keep the existing web and Mac releases in place. A later normal application push follows the full procedure above. Manual web delivery remains a separate explicit action.

Finish the task, review the candidate, collect findings, apply one correction batch and review the changed states before release. Use focused local checks while developing. Do not rebuild/deploy staging or restart the full native workflows for every edit. Successful checks remain valid when their inputs are unchanged; documentation and review-report edits do not require new application builds.

Feature-branch pushes do not start the full Doompile workflow. Start one ready-candidate review with `gh workflow run web.yml --ref BRANCH`, or open a non-draft pull request / mark it ready for review. Subsequent correction pushes do not start another review automatically: dispatch once after the complete batch is ready. Main application pushes retain five validation jobs before release: shared verification, browser UI, iOS, macOS and Watch. iOS and Mac packaging reuse their successful native validation jobs from the same main run. Standalone native workflow dispatches still perform validation. The iOS filter is for unsigned tests. Only the parent workflow can request reuse. For a notarized Mac release the unsigned app, both architectures and the update delivery test have already passed on this commit. Packaging produces a separate signed archive and its own symbols. Ad hoc distribution still needs a local copy of the universal app. A new run leaves an active validation or release running. For a focused Watch-only build and actual UI check, dispatch `gh workflow run web.yml --ref BRANCH -f watch_only=true`; this skips the four other jobs and cannot publish an application.

Documentation and agent instructions are filtered out of automatic application CI. A push to main that changes only the manual native preview workflow, its workflow test or `PreviewTests.swift` also leaves the deployed release in place. Validate those changes with actionlint, the affected infrastructure tests and the selected native preview before merging. A mixed push containing any application change or `NotesTests.swift` still runs the full pipeline. Ready pull requests keep their full checks. For CI maintenance limited to triggers or validation reuse, run actionlint and relevant infrastructure tests and use a `[skip ci]` commit to avoid an unrelated application release. Build/signing/delivery changes require the affected integration checks.

Use standard GitHub-hosted runners for validation, builds and signing. The web workflow emits a delivery receipt after all five validation jobs pass. Signed native jobs upload encrypted release files and symbols and emit their own receipts. A server-side timer reads completed GitHub runs for the configured repository and current main commit. It verifies the artifact digest and receipt, deploys the checked source and archives the native release. An unsuccessful native delivery is retried independently of web deployment.

Set DOOMPILE_DEPLOY_ENABLED to true in repository variables to enable web delivery. Configure the native release flags separately. Set DOOMPILE_DELIVERY_RECIPIENT to the public age key matching the receiver identity. Keep the private identity on the receiver, in its secret provider.

Use Python 3.12+, Git, gh and age on the receiver. Grant the receiver GitHub Contents and Actions read access. Install infra/pull-releases, pull_releases.py, instance.py, apple_links.py, preserve_native_artifacts.py and publish_macos_update.py into a private operator directory. The example systemd units use /srv/projects/doompile and .agents/local/ci-delivery. Adjust both paths for your installation. Run the installed command with --root PROJECT_ROOT --dry-run before enabling doompile-release-pull.timer. Stop the timer during a manual rollback if another verified release is pending.

The receiver stores checked binaries and symbols under runtime/diagnostics/native. Mac publication validates the manifest and writes the ZIP before replacing appcast.xml. The release service can fetch through ordinary outbound HTTPS. Keep production hosts unregistered as GitHub Actions runners for a public repository.

## Diagnostics

Use ./infra/ops status, logs and traces for the relevant environment. Bound telemetry queries and redact account credentials and note contents. Verify the running image using /api/health and verify backups using infra/verify-backup.mjs.

## Doompile 2 notebook

The application stores Tiptap JSON notes in `users/<uuid>/notes.sqlite`. Audio and photo metadata share the existing `audio_assets` table. Immutable objects use SHA-256 keys in the existing private `<bucket-prefix>-<user-uuid>` S3 bucket, or `users/<uuid>/media/<sha256>` with filesystem storage. The authenticated `/api/v2/media/<uuid>` endpoint accepts audio up to 512 MiB and JPEG/PNG up to 4 MiB. It serves byte ranges for playback. Keep object-storage URLs and credentials out of documents.

Backups snapshot the notebook before copying immutable filesystem and S3 objects. Verification checks each committed media row's account, size and checksum. Restore `users/` together with its notebook and filesystem-media contents. Use `infra/restore-s3.mjs` for the backed-up S3 buckets while the app is stopped. Files retained only on an offline recording device are not yet server backups. A note may synchronize before its pending media upload, so verification checks committed server media metadata rather than requiring every note reference to have already uploaded.

Existing accounts and login configuration are retained. Legacy collections and their attachments are excluded from the new UI and remain covered by verified backups. Backup verification supports both formats. Do not delete existing runtime directories while replacing application source.
