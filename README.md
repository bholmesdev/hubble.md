# Simple Sync

Simple Sync is a design for observing local folders and optionally syncing them to encrypted vaults. The first executable component is a TLA+ model of how a local observer recognizes files and directories across scans.

## Run the identity checks

With Java 21, curl and shasum installed, run the following from a checkout.

```sh
./check
```

The script downloads TLA+ tools 1.8.0 from the official release, verifies the download against a pinned SHA-256 digest, and caches it outside the checkout. Set `TLA_JAR` to use an existing tools jar. TLC runs in a temporary directory. For a failing check, its console output includes the counterexample.

Start with [the identity rules](spec/identity.md), then read [the model](spec/Identity.tla) and [its bounds](spec/Identity.cfg). The project has no daemon or sync server yet.
