/**
 * reader-logging — journald lifecycle logs route through the configured logger
 * (SPEC §SS2.6, §SS2.1).
 *
 * A spy Logger is injected; calls to makeReaderLogHandlers must route to the
 * logger methods with the exact structured fields — not to console.*.
 */

import { describe, it, expect, vi } from "vitest";
import type { Logger } from "eloquentsurfaces";
import { makeReaderLogHandlers } from "../src/reader-logging.js";

function makeSpyLogger() {
  return {
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
  } as unknown as Logger;
}

describe("makeReaderLogHandlers", () => {
  it("onRestart routes through log.warn with attempt and delay_ms fields", () => {
    const log = makeSpyLogger();
    const handlers = makeReaderLogHandlers(log);
    handlers.onRestart(3, 500);
    expect(log.warn).toHaveBeenCalledWith(
      { attempt: 3, delay_ms: 500 },
      "journald reader restarting",
    );
  });

  it("onError routes through log.error with error field", () => {
    const log = makeSpyLogger();
    const handlers = makeReaderLogHandlers(log);
    handlers.onError(new Error("boom"));
    expect(log.error).toHaveBeenCalledWith(
      { error: "boom" },
      "journald reader error",
    );
  });

  it("onClose routes through log.warn with code field", () => {
    const log = makeSpyLogger();
    const handlers = makeReaderLogHandlers(log);
    handlers.onClose(1);
    expect(log.warn).toHaveBeenCalledWith(
      { code: 1 },
      "journald reader exited",
    );
  });
});
