# Deployment

Use [server operations](server-operations.md) for staging, immutable releases, verified backups and GitHub delivery. Existing instance settings and signing credentials are reused for Doompile 2.

The web entry remains `/doompile`. API and OAuth stay at their origin paths. Native apps connect to the origin without `/doompile`. New notes use `/api/v2/notes`; older note APIs return an upgrade response. New collections are stored in `users/<uuid>/notes.sqlite` independently of the former application.

Preserve `/notes/<uuid>` and `/.well-known/apple-app-site-association` for installed note links. Preserve both `/doompile/downloads/macos` and `/downloads/macos` for installed Mac updaters. Keep the existing bundle identifiers and Sparkle signing key.

The Mac publisher validates the release manifest, publishes the immutable ZIP and only then replaces the signed appcast. Production deployment verifies the selected staging image and backs up databases before promotion. Application rollback and data restore remain separate operations.
