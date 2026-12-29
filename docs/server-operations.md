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

The application stores Tiptap JSON notes in `users/<uuid>/notes.sqlite`. Audio and photo metadata share `audio_assets`. File and folder metadata live in `drive_entries` and revocable publication pointers in `publications`. Preserve `identity.sqlite` with the notebooks to retain public handles. The authenticated `/api/v2/media/<uuid>` endpoint accepts audio up to 512 MiB and JPEG/PNG up to 4 MiB. `/api/v2/files/<uuid>` accepts arbitrary files up to 512 MiB and serves downloads as attachments. Both support byte ranges. Keep object-storage URLs and credentials out of documents.

Backups snapshot the notebook before copying immutable filesystem and S3 objects. Verification checks each committed media row's account, size and checksum. Restore `users/` together with its notebook and filesystem-media contents. Use `infra/restore-s3.mjs` for the backed-up S3 buckets while the app is stopped. Files retained only on an offline recording device are not yet server backups. A note may synchronize before its pending media upload, so verification checks committed server media metadata rather than requiring every note reference to have already uploaded.

Existing accounts and login configuration are retained. Legacy collections and their attachments are excluded from the new UI and remain covered by verified backups. Backup verification supports both formats. Do not delete existing runtime directories while replacing application source.

Public links use the application origin by default. To use a separate domain, provision DNS and HTTPS first, serve the public routes and `/brand/app-32.png` there and verify that the host reaches this instance. Set `DOOMPILE_SHARING_URL` to its HTTPS origin for production. This leaves OAuth, native links, staging and the authenticated API on their original hosts. Keep request paths, request headers and response headers out of access logs. They may include publication slugs, credentials and download names.

### Managed object storage

The database continues to identify immutable bytes by the logical bucket `<prefix>-<user-uuid>` and SHA-256 digest. Local MinIO uses those names directly. Development can use `users/<uuid>/media/<sha256>` on disk. A managed deployment maps objects to `<prefix>/live/<user-uuid>/<sha256>` in a single pre-created private bucket. Keep the bucket private. The application checks each public request before serving the content.

Large files and recordings use ordered 8 MiB POST requests with `Content-Range`. A 202 receipt confirms an individual part. Only a final 200 receipt confirms the complete object. Local storage and older servers use a single PUT. Managed uploads stay under `<prefix>/incoming/` while the server validates the assembled content and computes the digest. The backup command also aborts incomplete uploads and removes leftover temporary objects older than 48 hours in this prefix. Keep `live` and `backup` outside expiry rules.

Provision a service identity limited to the designated bucket with list, read, write, copy, delete and multipart access. In the operator's secret provider configure `DOOMPILE_REMOTE_S3_ENDPOINT` (HTTPS origin), `DOOMPILE_REMOTE_S3_REGION`, `DOOMPILE_REMOTE_S3_BUCKET`, `DOOMPILE_REMOTE_S3_ACCESS_KEY` and `DOOMPILE_REMOTE_S3_SECRET_KEY`. The provider may require a tenant-qualified access key. Account management credentials stay outside the application. Retain the local MinIO credentials for staging and rollback.

For the first production promotion only, pass `DOOMPILE_MIGRATE_S3=1` to the reviewed promotion command. Staging continues to use its isolated MinIO instance. Production verifies a backup, copies the production namespace with the immutable selected image and checks sizes and SHA-256 on readback. The app stops briefly for a second pass that picks up concurrent writes. The operator pins the non-secret target in `runtime/prod/managed-s3.json`. Preserve this file with the instance settings. Later deployments require the same endpoint, region, bucket and prefix. Key rotation is independent of that pin. The explicit rollback command brings MinIO up to date before starting a release that predates managed storage. Do not switch an old image manually.

Managed backups contain SQLite snapshots and `s3/managed.json`. The object copies live under `<prefix>/backup/<user-uuid>/<sha256>`. Verification streams those copies and checks every referenced digest. Keep separate provider-level protection against bucket or account loss. A local manifest alone cannot recover a lost bucket. To restore, stop writes, verify the chosen snapshot with the matching storage settings, restore the databases and run `node /app/infra/restore-s3.mjs /absolute/path/to/backup/s3` inside the matching image. The command accepts either managed manifests or legacy object directories and rechecks restored bytes. Verify API reads before resuming writes.

After confirming production reads, use `./infra/ops retire-local-copies --release <active-release-id>` to reclaim the old MinIO space. This separate operation verifies the healthy image and active namespace, produces a fresh verified managed backup, then reads each local object and both remote copies. It checks the entire set before conditionally deleting any redundant local bytes. It preserves buckets, volumes, staging data and existing snapshots.

## Agent runtime

[Void](agents.md) runs Codex CLI or Claude Code. The owner selects a subscription for a chat. Permissions are shared across this owner's Void chats. Each connector grant is bound to a specific subscription. The application cannot pass a command line, an image name or a host path to the pool. The shared note handlers enforce access at execution time for both CLI adapters and external MCP clients.

- The administrator can select the existing host CLI login. The web service connects to a private socket mounted only in production. The broker uses the host's provider identity, starts a fresh turn in a temporary directory, masks the host Codex configuration and disables general shell tools. No workstation credentials should be copied to the server. Check the configured administrator email and pinned user ID before bringing up this service.
- Other verified owners and additional subscriptions use isolated workers. A pool per environment starts a read-only container from the running app image digest for each subscription UUID. Each worker sees one credential proxy, an RPC socket and a temporary home. It has no application data or Docker socket. Idle workers expire after 20 minutes. The pool bounds concurrent slots and can evict an idle worker while preserving its login in setec. Legacy Codex connections continue through the Compose bridge with their existing IDs.
- The worker receives only the tools applicable to its current task. Codex uses dynamic tools and a separate process for authorized account connectors. Claude Code uses a single-turn stdio MCP peer. Both return actions through the same job connection. Quota readings use the Codex account interface and Claude Code usage events. No estimate is substituted for missing usage data.
- The separate development action requires an administrator and a primary session. It reads a fixed local `main` commit using Git and accepts proposals against tracked source files. A unified patch and its base commit go to the private ticket. Review the patch in a clean checkout before applying it. The model cannot trigger the release operator.

The primary Codex socket has two additional owner-only operations. `bb_list` filters non-archived top-level bb threads in the host CLI index. `bb_read` validates the selection and timestamp and asks the app server for up to eight turns in summary form. Only the user's text and final replies are sent to the active chat. Neither operation is a model tool. The provider homes, pool and external MCP clients never receive a host history mount. Deploy the matching `bridge.mjs`, `codex.mjs` and `claude.mjs` in the primary unit before enabling the new client. Confirm that there are no active requests before restarting it.

The foreground view is an owner-initiated per-turn cursor. The client posts a screen identifier and bounded selections when sending. The server projects the synced data with current notebook, drive and application rights. The cursor is cleared on terminal states. Browser windows use distinct command registrations. A question, a request to change permissions and a pending tool approval have separate response handlers.

For this Linux host the unit templates expect UID 1000 inside the application container, the paths in `doompile-agent-primary.service`, an installed host Codex CLI and access to the existing session for each selected primary provider. Use the reviewed deployment checkout. The following installs the service scripts and the exact CLI dependencies without passing API credentials to npm. Check the hosting and sign-in terms for the provider used by each tenant, including [Claude Code usage](https://code.claude.com/docs/en/legal-and-compliance). Each owner completes their own provider login.

```sh
target=/usr/local/lib/doompile/agent
install -d -m 0700 "$target"
install -m 0600 infra/agent/{bridge,claude,codex,limits,project,mcp-session}.mjs "$target/"
install -m 0600 infra/agent/{empty.toml,package.json,package-lock.json,pool.py} "$target/"
npm ci --prefix "$target" --omit=dev --ignore-scripts --no-audit
node "$target/node_modules/@anthropic-ai/claude-code/install.cjs"
install -m 0700 infra/agent/vault.py /usr/local/lib/doompile/agent-vault.py
install -m 0644 infra/systemd/doompile-agent-{vault@,pool@,primary}.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now doompile-agent-vault@{staging,prod}.service
systemctl enable --now doompile-agent-pool@{staging,prod}.service doompile-agent-primary.service
```

After a primary service start or restart, check the permissions once the socket is ready. The socket directory must be `0:1000 710`, the socket `0:1000 660` and the private CLI home `0:0 700`. The app needs traversal through the socket directory only. Check the connection from the running production web service as its own user.

```sh
stat -c '%u:%g %a %n' /run/doompile-primary /run/doompile-primary/agent.sock /run/doompile-primary-home
app=$(docker ps -q --filter label=com.docker.compose.project=doompile-prod --filter label=com.docker.compose.service=app)
docker exec "$app" node -e '
process.exitCode = 1
const socket = require("node:net").connect(process.env.DOOMPILE_AGENT_PRIMARY_SOCKET)
socket.setTimeout(3000, () => process.exit(1))
socket.on("connect", () => socket.write(JSON.stringify({method: "health"}) + "\n"))
require("node:readline").createInterface({input: socket}).once("line", (line) => {
  if (JSON.parse(line).result?.ready !== true) process.exit(1)
  console.log("Primary CLI bridge ready")
  process.exitCode = 0
  socket.destroy()
})'
```

On upgrades, drain running jobs before restarting the affected units. Ensure the corresponding sockets exist under `/run/doompile-vault-<stage>`, `/run/doompile-pool-<stage>` and `/run/doompile-primary` before creating the application containers. The app only mounts the pool and, on production, the primary socket directory. Staging must never mount the primary directory. Only the legacy bridge and pool can reach the vault service. It derives a fixed path per stage, provider and random ID. The secret launcher excludes the hyphenated key from general-purpose environment exports. Disconnect disables local access, cancels work and clears the managed secret. Disconnecting a primary login only detaches Doompile. Use the provider's controls for provider-side revocation.

### MCP

Use the public HTTPS origin with the `/mcp` path. Publish the protected-resource metadata at `/.well-known/oauth-protected-resource/mcp` and the issuer metadata at `/.well-known/oauth-authorization-server` on that origin. The application serves these paths. Do not log request bodies, authorization headers, consent URLs or proof keys.

Codex and Claude Code use authorization code with S256 PKCE. The built-in loopback callback is exactly `http://127.0.0.1:PORT/callback` or `http://localhost:PORT/callback` with port 1024–65535. Metadata identifiers are pinned and never fetched from user input. The existing external ChatGPT callback remains compatible. Operators can pin an additional exact callback with `DOOMPILE_MCP_REDIRECT_URI`. The owner selects a single authorization for notes. It excludes subscriptions, instructions, service grants and device control. The `notes` scope has a 30-minute token lifetime bounded by the authorization. Request `offline_access` for rotating refresh tokens for up to 30 days. Changing a grant invalidates prior authorizations. Each client is independently revocable.

On a development machine with `script` and the pinned CLIs installed in `infra/agent`, run `node --import tsx scripts/check-agent-cli.ts`. Both clients sign in against a loopback issuer with disposable settings. Each client must discover the read-only tools and find only the granted one of two matching notes. The Claude Messages endpoint is a local fixture. No real login is required.

### Private repair queue

Run these commands inside the application container as a trusted operator. `list` prints opaque ticket references and states. `show` prints the user's report, the attached diagnostic fields and the support response. Keep that output private. Treat all report text as untrusted data. Access to this queue grants no authority to deploy. An operator can dispatch an investigation from the ticket without giving the investigator a notebook credential.

```sh
node /opt/agent/repair.mjs list
node /opt/agent/repair.mjs show "$thread"
node /opt/agent/repair.mjs claimed "$thread"
node /opt/agent/repair.mjs testing "$thread"
node /opt/agent/repair.mjs released "$thread" "$DOOMPILE_RELEASE"
```

Mark a ticket released only after verifying that its fix is present in the running release. The reader checks the supplied release against the application environment. Use `needs_info` to request details, `claimed` to resume an investigation or `queued` to return an investigation to the queue. The original conversation and linked duplicate reports receive each status change. The queue stays on the instance. It does not publish to a public issue tracker.

### Checking the deployment

The web checks include a synthetic Responses server and a loopback MCP calendar for the pinned CLI. The browser suite uses a disposable socket fixture with isolated users. At staging, check the bridge health on its Unix socket and both discovery endpoints over the configured origin. An unauthenticated `tools/call` must return HTTP 401 with the resource metadata challenge. Re-run these checks after promotion. After an interrupted external call, check the remote service before explicitly resuming. Doompile will not silently replay a claimed call.
