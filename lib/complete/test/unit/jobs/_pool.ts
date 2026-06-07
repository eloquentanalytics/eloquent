/**
 * Mock pg.Pool / pg.PoolClient used by the jobs/* unit tests.
 *
 * The src code under test (src/jobs.ts after task 34) wraps each
 * state-change operation in a runInTx() that calls
 * `pool.connect()` → BEGIN → ...queries... → COMMIT → client.release().
 * So the mock here exposes both flavours: a top-level `query()` (matches
 * the pre-task-34 surface) AND a `connect()` that returns a client whose
 * `query()` forwards into the same recording.
 *
 * Tests assert against `pool.calls` (every text+values pair the src
 * issued, in order). BEGIN / COMMIT / ROLLBACK calls are recorded
 * alongside data queries so audit-vs-state-change ordering can be
 * checked.
 */
export interface CapturedQuery {
  text: string;
  values: readonly unknown[];
}

export type QueryResponder = (q: CapturedQuery) => {
  rows: unknown[];
  rowCount?: number;
};

export class CapturingPool {
  readonly calls: CapturedQuery[] = [];
  readonly clientsReleased: number[] = [];
  private readonly responder: QueryResponder;

  constructor(responder?: QueryResponder) {
    this.responder = responder ?? (() => ({ rows: [], rowCount: 0 }));
  }

  async query(text: string, values: readonly unknown[] = []) {
    const q: CapturedQuery = { text, values };
    this.calls.push(q);
    return this.responder(q);
  }

  async connect() {
    const self = this;
    let released = false;
    return {
      async query(text: string, values: readonly unknown[] = []) {
        return self.query(text, values);
      },
      release() {
        if (!released) {
          released = true;
          self.clientsReleased.push(self.calls.length);
        }
      },
    };
  }

  /** First captured query whose SQL contains every fragment in `needles`. */
  findQuery(...needles: string[]): CapturedQuery | undefined {
    return this.calls.find((q) => needles.every((n) => q.text.includes(n)));
  }

  /**
   * Regex-based finder. More tolerant than findQuery because src SQL
   * uses variable column-alignment whitespace.
   */
  findQueryRegex(...patterns: RegExp[]): CapturedQuery | undefined {
    return this.calls.find((q) => patterns.every((p) => p.test(q.text)));
  }

  /** All captured queries matching every regex. */
  findAllQueriesRegex(...patterns: RegExp[]): CapturedQuery[] {
    return this.calls.filter((q) => patterns.every((p) => p.test(q.text)));
  }

  /** Index of the first query matching the regex, or -1. */
  indexOfRegex(pattern: RegExp): number {
    return this.calls.findIndex((q) => pattern.test(q.text));
  }
}
