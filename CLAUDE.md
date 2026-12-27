# Standing instructions from the owner

## Releasing
When a change is ready and the tests pass, push it and publish the release yourself (run the **Release** workflow on
`main`), without asking first.

## Backup branches (changed 27 December 2026)
- **Keep backups of the last two versions only**: `backup/v<latest>` and `backup/v<previous>`.
- **After each release**, make `backup/v<version>`. Older `backup/...` branches go.
- Claude's cloud sessions are refused when they delete branches (403). Don't work around that: after a release, name
  the old backup branch for the owner to delete on GitHub.
- **Before changing `main`**, its state must be in a backup. Right after a release `backup/v<latest>` is that backup;
  if `main` holds work that isn't released yet, push it to `backup/main-YYYY-MM-DD-<short commit id>` first (after that
  release it can go).
- Never move or overwrite the two that are kept.
