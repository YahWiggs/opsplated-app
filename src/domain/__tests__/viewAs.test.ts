import { describe, expect, it } from "vitest";
import { viewAsCookie, viewAsTarget, viewOnlyReturn } from "../viewAs";

describe("view as employee", () => {
  it("only counts for the owner who started it", () => {
    const c = viewAsCookie("owner-1", "casey");
    expect(viewAsTarget(c, "owner-1")).toBe("casey");
    expect(viewAsTarget(c, "morgan")).toBeNull();
    for (const bad of [undefined, "", "owner-1", "owner-1:", "owner-1:casey:x"]) expect(viewAsTarget(bad, "owner-1")).toBeNull();
  });

  it("sends a blocked change back to its page, and never off the site", () => {
    expect(viewOnlyReturn("https://opsplated.com/l/abc/schedule?week=2026-12-21", "opsplated.com", "/l/abc")).toBe("/l/abc/schedule?week=2026-12-21&viewonly=1");
    for (const r of [null, "nonsense", "https://evil.test/l/abc", "https://opsplated.com/account"]) expect(viewOnlyReturn(r, "opsplated.com", "/l/abc")).toBe("/l/abc?viewonly=1");
  });
});
