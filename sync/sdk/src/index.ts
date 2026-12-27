import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createConnection, Socket } from "node:net";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

export type { PathChange } from "./view.js";
export { FolderView } from "./view.js";

export interface FolderInfo {
  persistent: boolean;
  id: string;
  path: string;
  status:
    | "initializing"
    | "available"
    | "incomplete"
    | "unavailable"
    | "mismatch";
  sequence: number;
}

export interface FolderNode {
  id: string;
  parentId: string | null;
  name: string;
  kind: "file" | "directory";
  size: number;
  /** Null for directories and cloud files whose content is unavailable locally. */
  digest: string | null;
}

export type Change =
  | { type: "deleted"; id: string }
  | { type: "created" | "modified" | "moved" | "renamed"; node: FolderNode };
export interface Batch {
  sequence: number;
  changes: Change[];
}
export interface Snapshot {
  folder: FolderInfo;
  nodes: FolderNode[];
}
export type Replay =
  | { type: "events"; folder: FolderInfo; batches: Batch[] }
  | { type: "resyncRequired"; folder: FolderInfo };
type Status = { type: "status"; folder: FolderInfo };
export type Update =
  | Status
  | ({ type: "snapshot" } & Snapshot)
  | ({ type: "batch"; folder: FolderInfo } & Batch);

/** Share one owner across the app's connections and release it at quit. */
export class DaemonOwner {
  private readonly children = new Set<ChildProcess>();
  private released = false;
  get closed() {
    return this.released;
  }

  /** @internal */
  track(child: ChildProcess) {
    if (child.stdin instanceof Socket) child.stdin.unref();
    this.children.add(child);
    child.once("close", () => this.children.delete(child));
  }

  /** Returns immediately if no helper was launched. Shared helpers may outlive the app. */
  release(): Promise<void> | undefined {
    this.released = true;
    if (!this.children.size) return;
    return new Promise<void>((resolve) => {
      // Keep Node alive until the last unref'ed child closes or the grace
      // period expires for a daemon that other clients still need.
      const timer = setTimeout(resolve, 3000);
      for (const child of this.children) {
        child.once("close", () => {
          if (this.children.size === 0) {
            clearTimeout(timer);
            resolve();
          }
        });
        child.stdin?.destroy();
      }
    });
  }
}

export interface ConnectOptions {
  owner?: DaemonOwner;
  stateDir?: string;
  /** Explicitly opt into launching a trusted bundled executable when absent. */
  binary?: string | (() => string);
}
export interface SubscribeOptions {
  after?: number;
  signal?: AbortSignal;
  /** Retry transport failures from the last consumed batch. Defaults to true. */
  reconnect?: boolean;
}
export interface DaemonInfo {
  pid: number;
  version: number;
  release: string;
  schema: number;
  observers: number;
}
export class ProtocolError extends Error {}

type Command = { op: string; [key: string]: unknown };
type Request = <T>(command: Command, signal?: AbortSignal) => AsyncGenerator<T>;

function retryable(error: unknown) {
  return [
    "ENOENT",
    "ECONNREFUSED",
    "ECONNRESET",
    "EPIPE",
    "ETIMEDOUT",
    "ERR_STREAM_PREMATURE_CLOSE",
    "EBUSY",
  ].includes((error as NodeJS.ErrnoException)?.code ?? "");
}

function disconnected() {
  return Object.assign(new Error("Hubble Sync daemon disconnected"), {
    code: "ECONNRESET",
  });
}

async function* frames<T>(
  state: string,
  command: Command,
  signal: AbortSignal,
): AsyncGenerator<T> {
  signal.throwIfAborted();
  const info = await stat(state);
  if (
    process.platform !== "win32" &&
    (info.uid !== process.getuid?.() || (info.mode & 0o077) !== 0)
  ) {
    throw new ProtocolError(
      "Expected a private Hubble Sync state directory owned by this user",
    );
  }
  signal.throwIfAborted();
  const endpoint =
    process.platform === "win32"
      ? readFileSync(join(state, "ss.pipe"), "utf8").trim()
      : join(state, "ss.sock");
  const socket = createConnection({ path: endpoint, signal });
  socket.setEncoding("utf8");
  // The daemon sends a blank line every five seconds to idle subscribers.
  socket.setTimeout(command.op === "watch" ? 30_000 : 120_000, () =>
    socket.destroy(
      Object.assign(new Error("Daemon timed out"), { code: "ETIMEDOUT" }),
    ),
  );
  try {
    socket.write(`${JSON.stringify({ version: 1, command })}\n`);
    // A large Folder snapshot spans thousands of chunks. Search only the
    // incoming chunk for delimiters and join a complete frame once.
    const pending: string[] = [];
    for await (const chunk of socket) {
      let start = 0;
      while (true) {
        const end = chunk.indexOf("\n", start);
        if (end < 0) {
          if (start < chunk.length) pending.push(chunk.slice(start));
          break;
        }
        pending.push(chunk.slice(start, end));
        const line = pending.join("");
        pending.length = 0;
        start = end + 1;
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.version !== 1)
          throw new ProtocolError(
            `Incompatible Hubble Sync daemon protocol ${msg.version}. Expected 1. Update and restart Hubble Sync.`,
          );
        if (msg.error) throw new ProtocolError(msg.error);
        // A new daemon may own the socket when a subscription reconnects.
        // Pre-unification alpha daemons can hydrate cloud files on macOS.
        if (
          typeof msg.release !== "string" ||
          !/^\d+\.\d+\.\d+$/.test(msg.release) ||
          msg.schema !== 2
        )
          throw new ProtocolError(
            `Incompatible Hubble Sync daemon (release ${msg.release ?? "unknown"}, schema ${msg.schema ?? "unknown"}). Update and restart Hubble. Expected a Hubble release with schema 2.`,
          );
        if (!("result" in msg))
          throw new ProtocolError("Malformed Hubble Sync response");
        yield msg.result as T;
      }
    }
    throw disconnected();
  } catch (error) {
    // A killed Windows daemon leaves ss.pipe behind. Node then reports
    // ENOENT for the missing pipe, which must not look like an idle exit.
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "ENOENT"
    ) {
      throw Object.assign(error as Error, { code: "ECONNREFUSED" });
    }
    throw error;
  } finally {
    socket.destroy();
  }
}

async function first<T>(input: AsyncGenerator<T>): Promise<T> {
  for await (const result of input) return result;
  throw disconnected();
}

// Match the CLI so a pre-rename daemon and its index remain discoverable.
function defaultStateDir() {
  const current = join(homedir(), ".hubble-sync");
  const legacy = join(homedir(), ".simple-sync");
  return !existsSync(current) && existsSync(legacy) ? legacy : current;
}

export class HubbleSync {
  private readonly controller = new AbortController();
  private readonly request: Request;

  private constructor(
    readonly stateDir: string,
    private readonly binary: ConnectOptions["binary"],
    private readonly owner: DaemonOwner | undefined,
  ) {
    this.request = (command, signal) =>
      this.send(
        command,
        signal
          ? AbortSignal.any([signal, this.controller.signal])
          : this.controller.signal,
      );
  }

  private async *send<T>(
    command: Command,
    signal: AbortSignal,
  ): AsyncGenerator<T> {
    try {
      yield* frames<T>(this.stateDir, command, signal);
    } catch (error) {
      // Idle exit removes the socket. Only retry a missing endpoint, never
      // a lost response to a command that may already have committed.
      if (!this.binary || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
      signal.throwIfAborted();
      await this.ensureDaemon(signal);
      yield* frames<T>(this.stateDir, command, signal);
    }
  }

  static async connect(options: ConnectOptions = {}): Promise<HubbleSync> {
    const state =
      options.stateDir ??
      process.env.HUBBLE_SYNC_STATE ??
      process.env.SIMPLE_SYNC_STATE;
    const client = new HubbleSync(
      resolve(state ?? defaultStateDir()),
      options.binary,
      options.owner,
    );
    await client.ensureDaemon(client.controller.signal);
    return client;
  }

  private async ensureDaemon(signal: AbortSignal) {
    const probe = () =>
      first(frames<DaemonInfo>(this.stateDir, { op: "daemonStatus" }, signal));
    const binary = this.binary;
    try {
      await probe();
    } catch (error) {
      if (
        !binary ||
        !["ENOENT", "ECONNREFUSED", "EBUSY"].includes(
          (error as NodeJS.ErrnoException).code ?? "",
        )
      )
        throw error;
      if (this.owner?.closed) throw new Error("Daemon owner has been released");
      const child = spawn(
        resolve(typeof binary === "function" ? binary() : binary),
        ["--state", this.stateDir, "daemon"],
        {
          detached: true,
          stdio: this.owner ? ["pipe", "ignore", "ignore"] : "ignore",
          windowsHide: true,
          env: {
            ...process.env,
            HUBBLE_SYNC_OWNER_PIPE: this.owner ? "1" : undefined,
            HUBBLE_SYNC_IDLE_TIMEOUT_SECS:
              process.env.HUBBLE_SYNC_IDLE_TIMEOUT_SECS ?? "60",
          },
        },
      );
      this.owner?.track(child);
      await new Promise<void>((ok, fail) => {
        child.once("error", fail);
        child.once("spawn", () => {
          child.unref();
          ok();
        });
      });
      // Another process may win the daemon lock during simultaneous startup.
      for (let i = 0; ; i++) {
        await sleep(50);
        try {
          await probe();
          break;
        } catch (e) {
          if (i >= 99 || !retryable(e)) throw e;
        }
      }
    }
  }

  status() {
    return first(this.request<DaemonInfo>({ op: "daemonStatus" }));
  }
  listFolders() {
    return first(this.request<FolderInfo[]>({ op: "list" }));
  }

  /** Temporary opens retain the index but only subscriptions keep it live. */
  async openFolder(
    path: string,
    { persistent = true }: { persistent?: boolean } = {},
  ) {
    const info = await first(
      this.request<FolderInfo>({
        op: persistent ? "add" : "openTemporary",
        path: resolve(path),
      }),
    );
    return this.folder(info.id);
  }

  folder(id: string) {
    if (
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id)
    )
      throw new TypeError("Expected a Folder ID returned by the daemon");
    return new Folder(id, this.request, this.controller.signal);
  }
  close() {
    this.controller.abort();
  }
}

export class Folder {
  constructor(
    readonly id: string,
    private request: Request,
    private closed: AbortSignal,
  ) {}
  snapshot(signal?: AbortSignal) {
    return first(
      this.request<Snapshot>({ op: "snapshot", folder: this.id }, signal),
    );
  }
  events(after: number) {
    return first(
      this.request<Replay>({ op: "events", folder: this.id, after }),
    );
  }
  scan() {
    return first(this.request<FolderInfo>({ op: "scan", folder: this.id }));
  }
  resume() {
    return first(this.request<FolderInfo>({ op: "resume", folder: this.id }));
  }

  /** Snapshot followed by gap-free batches. Status never advances the cursor. */
  async *subscribe(options: SubscribeOptions = {}): AsyncGenerator<Update> {
    const signal = options.signal
      ? AbortSignal.any([options.signal, this.closed])
      : this.closed;
    let cursor = options.after;
    let backoff = 100;
    while (!signal.aborted) {
      try {
        for await (const msg of this.request<
          Replay | Status | ({ type: "snapshot" } & Snapshot)
        >(
          {
            op: "watch",
            folder: this.id,
            after: cursor,
            snapshot: cursor === undefined,
          },
          signal,
        )) {
          if (signal.aborted) return;
          backoff = 100;
          if (msg.folder.id !== this.id)
            throw new ProtocolError("Unexpected Folder ID");
          if (msg.type === "snapshot") {
            cursor = msg.folder.sequence;
            yield msg;
            continue;
          }
          if (cursor === undefined)
            throw new ProtocolError("Missing initial snapshot");
          if (msg.type === "resyncRequired") {
            cursor = undefined;
            break;
          }
          if (msg.type === "status") {
            yield msg;
            continue;
          }
          for (const batch of msg.batches) {
            if (signal.aborted) return;
            if (batch.sequence !== cursor + 1)
              throw new ProtocolError("Non-contiguous event stream");
            yield { type: "batch", folder: msg.folder, ...batch };
            cursor = batch.sequence;
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        if (options.reconnect === false || !retryable(error)) throw error;
        try {
          await sleep(backoff, undefined, { signal });
        } catch (cause) {
          if (signal.aborted) return;
          throw cause;
        }
        backoff = Math.min(3000, backoff * 2);
      }
    }
  }
}
