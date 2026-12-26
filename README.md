# Simple Sync

Simple Sync is a design for observing local folders and optionally syncing them to encrypted vaults. Two executable TLA+ models cover local identity and filesystem observation.

## Run the model checks

With Java 21, curl and shasum installed, run the following from a checkout.

```sh
./check
```

The script downloads TLA+ tools 1.8.0 from the official release, verifies the download against a pinned SHA-256 digest, and caches it outside the checkout. Set `TLA_JAR` to use an existing tools jar. TLC runs in a temporary directory. For a failing check, its console output includes the counterexample.

The default run checks two expected counterexamples, then verifies both models. Use `./check --traces` to see why the stronger claims fail.

- [Identity](spec/identity.md) tracks files and directories across complete snapshots.
- [Observation](spec/observation.md) models interrupted scans, concurrent writes and lost notifications. It shows why an apparently empty scan can be misleading.

The project has no daemon or sync server yet.
