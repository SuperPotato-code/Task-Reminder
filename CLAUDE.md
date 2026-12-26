# Standing instructions from the owner

## Releasing
When a change is ready and the tests pass, push it and publish the release yourself (run the **Release** workflow on
`main`), without asking first.

## Backup branches
- **Before changing `main`**, push its current state to a new `backup/...` branch.
- **After each release**, make `backup/v<version>`.
- **Never delete or overwrite a backup branch.**

A name that cannot clash before a change: `backup/main-YYYY-MM-DD-<short commit id>`.
