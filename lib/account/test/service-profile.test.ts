/**
 * service-profile.test.ts — Verify that the AccountServiceProfile advertises
 * the correct interface per SPEC §13.3 ("The agent interface is `/`").
 *
 * Confirms that the profile summary does NOT reference a nonexistent `/agents`
 * path, which is forbidden by the spec.
 */

import { describe, it, expect } from "vitest";
import { accountServiceProfile } from "../src/web/profile.js";

describe("accountServiceProfile", () => {
  it("summary must not advertise a /agents path (SPEC §13.3)", () => {
    // §13.3: "The agent interface is `/` itself. There is no `/agents` route,
    // no `/agents` → `/?view=agent` redirect, and no `/agents` alias."
    expect(accountServiceProfile.summary).not.toContain("/agents");
  });
});
