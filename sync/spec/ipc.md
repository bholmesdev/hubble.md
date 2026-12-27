# Local IPC v1

On Unix, connect to `ss.sock` inside the daemon state directory. On Windows, read the named-pipe path from `ss.pipe` in that directory and connect to it. Send a single UTF-8 JSON object followed by LF (64 KiB including LF). Keep the connection open for watch. Each nonblank response line has `version: 1` and either `result` or a terminal `error` string. Successful frames include the Hubble release in `release` and SQLite schema version in `schema`. Ignore blank heartbeats. Each request uses a separate stream. Closing one subscription leaves other readers and the observer running.

```json
{"version":1,"command":{"op":"watch","folder":"<Folder UUID>","after":42}}
```

| Operation | Additional fields | Result |
| --- | --- | --- |
| daemonStatus | none | pid, version, release, schema, observers |
| list | none | array of Folder records |
| add | absolute path in `path` | persistent registration after scan |
| scan, resume | folder | updated Folder |
| snapshot | folder | Folder and node list from one read transaction |
| events | folder, after | ordered replay or resyncRequired |
| watch | folder, optional after | status, events, or terminal resyncRequired |
| forget | folder | forgotten registration ID |

Use Folder IDs to avoid path ambiguity. No cursor means watch from the current head. Subscribe with the snapshot sequence to include concurrent changes. Event results contain a Folder and an array of committed batches with monotonically increasing sequences. The client must advance only through consumed batches. A resyncRequired response means the client needs a fresh snapshot and a new watch from that sequence. For concrete types see [the SDK](../sdk/src/index.ts).

One scanner owns each registration inside the daemon. Subscribers register for wakeups before querying SQLite. Each subscriber gets one pending wakeup, a separate connection and its own cursor. A blocked socket cannot block commit. The server sets a 15-second write timeout and limits concurrent handlers to 128. Reconnect from the last applied sequence after a transport failure.

[Subscriptions.tla](Subscriptions.tla) checks two readers with up to four publications and two retained batches. It allows disconnection during delivery. Bounds, NoGaps and Independent constrain cursor transitions. CatchUp requires a reader that stays connected and makes progress to reach the final head. These are finite protocol checks. Socket framing, OS permissions and runtime scheduling are covered separately by implementation checks.
