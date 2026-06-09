/**
 * Journald reader (SPEC SS2.3, SS6).
 *
 * Spawns `journalctl --follow --output=json`, parses each JSON line,
 * normalises the entry into the common LogEntry format, and delivers
 * it via the onEntry callback.
 *
 * Also exports a LogRingBuffer for cursor-based SSE replay (SPEC SS3.3).
 *
 * Pure-Node implementation: child_process.spawn for the journal reader,
 * no native addons, no FFI.
 */

import { spawn as nodeSpawn, type ChildProcess } from "node:child_process";

/** Spawn function compatible with node:child_process.spawn — injectable for tests. */
export type SpawnFn = (
  command: string,
  args: readonly string[],
  options: Parameters<typeof nodeSpawn>[2],
) => ChildProcess;

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

/** Normalised log entry delivered to clients (SPEC SS6). */
export interface LogEntry {
  ts: string;
  service: string;
  level: string;
  msg: string;
  container: string;
  cursor: string;
  fields: Record<string, unknown>;
}

/** Options for the journal reader. */
export interface JournalReaderOptions {
  /** Override journal directory (maps to journalctl --directory). */
  journalPath?: string;
  /** ISO timestamp or duration (5m, 1h, 30s) for --since. */
  since?: string;
  /** Callback for each normalised log entry. */
  onEntry: (entry: LogEntry) => void;
  /** Callback on reader error. */
  onError?: (err: Error) => void;
  /** Callback when the reader process exits. */
  onClose?: (code: number | null) => void;
  /**
   * Callback invoked when the reader schedules a respawn after an unexpected
   * child exit (SPEC §SS2.5). `attempt` is 1 for the first restart, doubling
   * delay on each subsequent failure. Use this to emit a structured log line
   * without going through the onError channel.
   */
  onRestart?: (attempt: number, delayMs: number) => void;
  /**
   * Injectable spawn function. Defaults to `node:child_process.spawn`.
   * Tests substitute this to simulate child lifecycles without touching the
   * real journalctl binary.
   */
  spawn?: SpawnFn;
}

/** Handle returned by createJournalReader. */
export interface JournalReader {
  /** Stop the journalctl child process. */
  stop(): void;
  /** Whether the reader is currently running. */
  readonly running: boolean;
}

// ---------------------------------------------------------------------------
// Container-name -> service mapping (SPEC SS2.4)
// ---------------------------------------------------------------------------

/**
 * Strip the `eloquent-` prefix and trailing `-N` replica suffix.
 *
 *   eloquent-complete-1  -> complete
 *   eloquent-caddy-1     -> caddy
 *   other-thing          -> other-thing  (returned as-is)
 */
export function containerToService(containerName: string): string {
  const match = containerName.match(/^eloquent-(.+?)-\d+$/);
  return match ? match[1] : containerName;
}

// ---------------------------------------------------------------------------
// Level normalisation (SPEC SS6.1)
// ---------------------------------------------------------------------------

const PINO_LEVELS: Record<number, string> = {
  10: "trace",
  20: "debug",
  30: "info",
  40: "warn",
  50: "error",
  60: "fatal",
};

/** Map a pino numeric level to its string name. */
export function normalizePinoLevel(level: number): string {
  return PINO_LEVELS[level] ?? "info";
}

/** Map a journald PRIORITY (syslog 0-7) to a normalised level string. */
export function normalizeJournaldPriority(priority: number): string {
  if (priority <= 3) return "error";
  if (priority === 4) return "warn";
  if (priority <= 6) return "info";
  return "debug";
}

/** Text-heuristic fallback: scan the message for ERROR/WARN patterns. */
function levelFromText(msg: string): string {
  const upper = msg.toUpperCase();
  if (upper.includes("ERROR") || upper.includes("ERR")) return "error";
  if (upper.includes("WARN") || upper.includes("WRN")) return "warn";
  return "info";
}

/**
 * Normalise a level from all available sources (pino numeric, journald
 * PRIORITY, text heuristic).  Pino takes precedence.
 */
export function normalizeLevel(
  pinoLevel: number | undefined,
  journaldPriority: number | undefined,
  message: string,
): string {
  if (pinoLevel !== undefined && PINO_LEVELS[pinoLevel] !== undefined) {
    return normalizePinoLevel(pinoLevel);
  }
  if (journaldPriority !== undefined) {
    return normalizeJournaldPriority(journaldPriority);
  }
  return levelFromText(message);
}

// ---------------------------------------------------------------------------
// Timestamp helpers
// ---------------------------------------------------------------------------

/**
 * Convert journald __REALTIME_TIMESTAMP (microseconds since epoch as a
 * string) to an ISO 8601 string.
 */
function realtimeToISO(us: string): string {
  const ms = Math.floor(Number(us) / 1000);
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// Journal-line parser
// ---------------------------------------------------------------------------

/** Fields stripped from the pino object before placing into `fields`. */
const PINO_META_KEYS = new Set([
  "level",
  "time",
  "msg",
  "pid",
  "hostname",
  "service",
  "v",
]);

/**
 * Parse a single JSON line emitted by `journalctl --output=json` and
 * return a normalised LogEntry, or null if the line should be skipped
 * (e.g. non-Docker entries without CONTAINER_NAME).
 */
export function parseJournalLine(line: string): LogEntry | null {
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }

  const containerName = raw.CONTAINER_NAME as string | undefined;
  if (!containerName) return null;

  const messageRaw = (raw.MESSAGE ?? "") as string;
  const realtimeTimestamp = raw.__REALTIME_TIMESTAMP as string | undefined;
  const cursor = (raw.__CURSOR ?? "") as string;
  const priority =
    raw.PRIORITY !== undefined ? Number(raw.PRIORITY) : undefined;

  const service = containerToService(containerName);

  // Try to parse MESSAGE as pino JSON
  let pino: Record<string, unknown> | null = null;
  try {
    const parsed = JSON.parse(messageRaw) as Record<string, unknown>;
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "level" in parsed &&
      "msg" in parsed
    ) {
      pino = parsed;
    }
  } catch {
    // not pino JSON — fall through to plain-text path
  }

  if (pino) {
    // -- Pino path --

    // Timestamp: prefer pino `time`, fall back to journald, fall back to now.
    let ts: string;
    if (typeof pino.time === "string") {
      ts = pino.time;
    } else if (typeof pino.time === "number") {
      ts = new Date(pino.time).toISOString();
    } else if (realtimeTimestamp) {
      ts = realtimeToISO(realtimeTimestamp);
    } else {
      ts = new Date().toISOString();
    }

    const level = normalizeLevel(
      typeof pino.level === "number" ? pino.level : undefined,
      priority,
      String(pino.msg ?? ""),
    );

    const msg = String(pino.msg ?? "");

    // Build fields: everything from the pino object minus meta keys.
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(pino)) {
      if (!PINO_META_KEYS.has(k)) {
        fields[k] = v;
      }
    }

    return {
      ts,
      service,
      level,
      msg,
      container: containerName,
      cursor,
      fields,
    };
  }

  // -- Non-pino path (Caddy, Redis, etc.) --

  const ts = realtimeTimestamp
    ? realtimeToISO(realtimeTimestamp)
    : new Date().toISOString();

  const level = normalizeLevel(undefined, priority, messageRaw);

  return {
    ts,
    service,
    level,
    msg: messageRaw,
    container: containerName,
    cursor,
    fields: {},
  };
}

// ---------------------------------------------------------------------------
// Journal reader
// ---------------------------------------------------------------------------

/**
 * Spawn `journalctl --follow --output=json` and stream normalised log
 * entries.
 *
 * If journalctl is not available (e.g. dev mode on macOS), the spawn
 * will fail and onError is called.  The returned reader reports
 * `running === false`.
 *
 * Auto-restart (SPEC §SS2.5): when the spawned child exits for any reason
 * other than an explicit `stop()`, the reader respawns after an exponential
 * backoff (250ms, doubling, capped at 10s). The backoff resets to 250ms once
 * a respawned child successfully produces stdout data. Use `onRestart` for
 * structured operator logs; `onClose` still fires on every exit so existing
 * call sites see the same event stream.
 */
export function createJournalReader(
  options: JournalReaderOptions,
): JournalReader {
  const args = ["--follow", "--output=json", "--no-pager"];

  if (options.journalPath) {
    args.push(`--directory=${options.journalPath}`);
  }

  if (options.since) {
    args.push(`--since=${options.since}`);
  }

  const spawnFn: SpawnFn = options.spawn ?? nodeSpawn;

  // Mutable state shared between start() and the returned handle.
  let child: ChildProcess | null = null;
  let isRunning = false;
  let shouldRestart = true;
  let attempt = 0;
  let respawnTimer: ReturnType<typeof setTimeout> | null = null;
  // Line-splitting buffer for stdout — per-spawn, so a partial line from a
  // dead child cannot poison the next respawn's parser.
  let buffer = "";

  function start(): void {
    buffer = "";

    let spawned: ChildProcess;
    try {
      spawned = spawnFn("journalctl", args, {
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      isRunning = false;
      options.onError?.(
        err instanceof Error
          ? err
          : new Error(`Failed to spawn journalctl: ${err}`),
      );
      scheduleRestart(null);
      return;
    }

    child = spawned;
    isRunning = true;

    // Handle spawn errors (e.g. ENOENT when journalctl is not on PATH).
    spawned.on("error", (err) => {
      isRunning = false;
      options.onError?.(err);
    });

    spawned.stdout!.on("data", (chunk: Buffer) => {
      // Reset backoff on successful read — once we've seen output from this
      // spawn, treat it as healthy.
      attempt = 0;

      buffer += chunk.toString("utf8");

      let newlineIdx: number;
      while ((newlineIdx = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIdx).trim();
        buffer = buffer.slice(newlineIdx + 1);

        if (line.length === 0) continue;

        const entry = parseJournalLine(line);
        if (entry) {
          options.onEntry(entry);
        }
      }
    });

    // Collect stderr for error reporting but do not treat every line as fatal.
    spawned.stderr!.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text.length > 0) {
        options.onError?.(new Error(`journalctl stderr: ${text}`));
      }
    });

    spawned.on("close", (code) => {
      isRunning = false;
      options.onClose?.(code);
      scheduleRestart(code);
    });
  }

  function scheduleRestart(code: number | null): void {
    if (!shouldRestart) return;

    attempt += 1;
    const delay = Math.min(250 * 2 ** (attempt - 1), 10_000);

    options.onRestart?.(attempt, delay);
    // Also emit through onError so existing log sinks surface the restart
    // even when the caller hasn't wired up onRestart yet.
    options.onError?.(
      new Error(
        `journalctl exited (code=${code}); restarting in ${delay}ms (attempt ${attempt})`,
      ),
    );

    respawnTimer = setTimeout(() => {
      respawnTimer = null;
      if (!shouldRestart) return;
      start();
    }, delay);

    // Don't keep the event loop alive solely for the respawn timer — if the
    // process is shutting down, let it exit.
    if (typeof respawnTimer.unref === "function") {
      respawnTimer.unref();
    }
  }

  start();

  return {
    stop() {
      shouldRestart = false;
      if (respawnTimer) {
        clearTimeout(respawnTimer);
        respawnTimer = null;
      }
      if (child && isRunning) {
        child.kill("SIGTERM");
        isRunning = false;
      }
    },
    get running() {
      return isRunning;
    },
  };
}

// ---------------------------------------------------------------------------
// Ring buffer for SSE cursor-based replay (SPEC SS3.3, SS9)
// ---------------------------------------------------------------------------

/**
 * Fixed-capacity circular buffer that stores the most recent LogEntry
 * objects and supports cursor-based replay.
 *
 * When the buffer wraps, the oldest entries are silently evicted.
 * `since(cursor)` returns everything after the given cursor; if the
 * cursor has been evicted, it returns an empty array and the client
 * should fall back to live-only streaming.
 */
export class LogRingBuffer {
  private entries: (LogEntry | undefined)[];
  private head = 0; // next write position
  private count = 0; // number of entries currently stored
  private capacity: number;

  constructor(capacity = 1000) {
    this.capacity = capacity;
    this.entries = new Array<LogEntry | undefined>(capacity);
  }

  /** Append an entry to the buffer. */
  push(entry: LogEntry): void {
    this.entries[this.head] = entry;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) {
      this.count++;
    }
  }

  /**
   * Return all entries stored after the one with the given cursor.
   *
   * If the cursor is not found (evicted or unknown), returns an empty
   * array -- the caller should treat this as "start from live".
   */
  since(cursor: string): LogEntry[] {
    if (this.count === 0) return [];

    // Walk the buffer in insertion order to find the cursor.
    const start = this.count < this.capacity ? 0 : this.head;
    let foundIdx = -1;

    for (let i = 0; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      if (this.entries[idx]?.cursor === cursor) {
        foundIdx = i;
        break;
      }
    }

    if (foundIdx === -1) return [];

    // Return everything *after* the found cursor.
    const result: LogEntry[] = [];
    for (let i = foundIdx + 1; i < this.count; i++) {
      const idx = (start + i) % this.capacity;
      const entry = this.entries[idx];
      if (entry) result.push(entry);
    }
    return result;
  }

  /** Return the N most recent entries in chronological order. */
  recent(n: number): LogEntry[] {
    const take = Math.min(n, this.count);
    if (take === 0) return [];

    const result: LogEntry[] = [];
    // The most recent entry is at head - 1 (wrapping).
    // We want the last `take` entries in chronological order,
    // so start at head - take and walk forward.
    const startOffset = this.count - take;
    const base = this.count < this.capacity ? 0 : this.head;

    for (let i = 0; i < take; i++) {
      const idx = (base + startOffset + i) % this.capacity;
      const entry = this.entries[idx];
      if (entry) result.push(entry);
    }
    return result;
  }
}
