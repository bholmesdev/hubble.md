# From observations to a published Folder

[Publication.tla](Publication.tla) begins with a complete observation projected onto logical node IDs. The checked configuration has two IDs, two nonempty values per ID, three committed changes and a two-batch replay window. The model keeps full history as a test oracle. The CLI retains only the latest index and the last 128 batches.

## Deletion evidence

One apparent disappearance can be a [torn scan](observation.md). The observer computes which previously indexed IDs are missing. If there are any, it takes a fresh observation against the **same committed index**. The sets of missing IDs must agree exactly. Commit the second result, including any other edits. On disagreement, interruption or root failure, discard both candidates. A validated scan requires two traversals in the CLI, so a deletion can cost four.

This is a local policy. Two observations can both be wrong under sustained concurrent moves. Hubble Sync cannot infer that every apparent deletion was intended by a user. No operation here deletes a user's file or propagates a deletion to another device.

## Publication and replay

| TLC property | Contract |
| --- | --- |
| TwoSamples | Every committed deletion has matching first-sample evidence. |
| Atomic | Public node changes and their new sequence commit together under a valid root. No-op observations add no batches. |
| Replay | Every retained delta reconstructs its successor. The subscriber's view agrees with its cursor even during publication and log eviction. |
| CatchUp | With a finite number of writes, a reader that continues making progress eventually catches up. |

An interrupted observer can lose all pending work. Committed history survives. Reader scheduling is independent of publication. If the cursor is too old, the model abstracts an explicit snapshot refresh into one step. The CLI reports `resyncRequired` so the caller can perform that refresh. Status messages are advisory and outside the replay log.

## Competing observers

[Registry.tla](Registry.tla) models two workers and two overlapping roots with an alias, up to three registrations and two commits per registration. A scan holds a ticket with a registration ID and generation. Forgetting a Folder retires its ID. The SQLite writer checks the generation under a write lock before updating nodes. Generation advances even when the public sequence does not, including status changes.

- **Distinct** gives active roots separate identities. Alias resolution is an input assumption.
- **Isolation** allows a transition to change at most one registration.
- **FreshCommit** requires the finishing worker to own a ticket for the current registration and generation.

## What the checks cover

These are finite abstractions checked separately. The identity example exporter connects one of them directly to Rust. The other models have matching implementation tests, without a formal refinement proof. Atomic storage, reliable identity evidence, filesystem access, and the race between a last root check and the SQLite commit are outside TLC. No model proves end-to-end correctness across all four layers.
