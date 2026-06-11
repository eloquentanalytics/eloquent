/**
 * Minimal fake for a postgres.js Sql tagged-template client.
 *
 * Usage:
 *   const { sql, calls, setRows } = createFakeSql();
 *   setRows([{ id: "1", key_hash: "abc", ... }]);
 *   const rows = await sql`SELECT ... WHERE key_hash = ${hash}`;
 *
 * The callable records (strings, values) pairs and returns the next
 * canned row array from the queue (or the default [] if nothing queued).
 */

export interface SqlCall {
  strings: readonly string[];
  values: unknown[];
}

export interface FakeSql {
  /** Tagged-template call — returns Promise<any[]>. */
  (strings: TemplateStringsArray, ...values: unknown[]): Promise<unknown[]>;
  /** Enqueue a specific row array for the next call. */
  enqueue(rows: unknown[]): void;
  /** Set a default row array returned when the queue is empty. */
  setDefault(rows: unknown[]): void;
  /** All calls made so far. */
  calls: SqlCall[];
  /** Reset calls and queue. */
  reset(): void;
}

export function createFakeSql(): FakeSql {
  const calls: SqlCall[] = [];
  const queue: unknown[][] = [];
  let defaultRows: unknown[] = [];

  const sql = function (
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<unknown[]> {
    calls.push({ strings: strings as readonly string[], values });
    const next = queue.shift();
    return Promise.resolve(next ?? defaultRows);
  } as FakeSql;

  sql.enqueue = (rows: unknown[]) => void queue.push(rows);
  sql.setDefault = (rows: unknown[]) => { defaultRows = rows; };
  sql.calls = calls;
  sql.reset = () => {
    calls.length = 0;
    queue.length = 0;
    defaultRows = [];
  };

  return sql;
}
