import type { InteractionTrace } from "./trace.js";

/**
 * Fixed-size ring buffer holding the most recent failure traces in memory.
 * Thread-safe for single-threaded Node.js (no concurrent writes).
 */
export class TraceBuffer {
  private readonly traces: InteractionTrace[];
  private readonly maxSize: number;
  private writeIndex = 0;
  private count = 0;

  constructor(maxSize = 50) {
    this.maxSize = maxSize;
    this.traces = new Array(maxSize);
  }

  /** Add a trace to the buffer, evicting the oldest if full */
  push(trace: InteractionTrace): void {
    this.traces[this.writeIndex] = trace;
    this.writeIndex = (this.writeIndex + 1) % this.maxSize;
    if (this.count < this.maxSize) this.count++;
  }

  /** Get all traces, newest first */
  getAll(): InteractionTrace[] {
    if (this.count === 0) return [];
    const result: InteractionTrace[] = [];
    // Read backwards from most recent write position
    for (let i = 0; i < this.count; i++) {
      const idx = (this.writeIndex - 1 - i + this.maxSize) % this.maxSize;
      result.push(this.traces[idx]);
    }
    return result;
  }

  /** Find a trace by correlation ID */
  get(correlationId: string): InteractionTrace | undefined {
    for (let i = 0; i < this.count; i++) {
      const idx = (this.writeIndex - 1 - i + this.maxSize) % this.maxSize;
      if (this.traces[idx].correlationId === correlationId) {
        return this.traces[idx];
      }
    }
    return undefined;
  }

  get size(): number {
    return this.count;
  }
}
