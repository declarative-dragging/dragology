import { describe, expect, it } from "vitest";
import { DragSpecBuilder, DragSpecMethods } from "./lib";

describe("public entry point", () => {
  it("exports DragSpecBuilder as a real constructor, not just a type", () => {
    // Issue #7: lib.ts re-exported this `export type`-only, so it type-checked
    // but was `undefined` at runtime - `new DragSpecBuilder(state)` crashed for
    // any consumer following the README's own example.
    expect(typeof DragSpecBuilder).toBe("function");
    const builder = new DragSpecBuilder({ x: 1 });
    expect(builder.state).toEqual({ x: 1 });
  });

  it("exports DragSpecMethods as a real class too, for the same reason", () => {
    expect(typeof DragSpecMethods).toBe("function");
  });
});
