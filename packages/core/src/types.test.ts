import { describe, expect, it } from "vitest";
import { isTerminalState, MODULE_STATES, TERMINAL_STATES } from "./types.js";

describe("module states", () => {
  it("marks only terminal states as terminal", () => {
    for (const state of MODULE_STATES) {
      expect(isTerminalState(state)).toBe((TERMINAL_STATES as readonly string[]).includes(state));
    }
    expect(isTerminalState("migrating")).toBe(false);
    expect(isTerminalState("merged")).toBe(true);
  });
});
