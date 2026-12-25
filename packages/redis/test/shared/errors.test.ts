import { describe, expect, it } from "vitest";
import { reasonOf } from "../../src/renderer/api/shared/errors";

describe("reasonOf", () => {
  it("preserves the reason from a Kubernetes Status returned by Freelens", () => {
    const status = { kind: "Status", code: 403, message: "Forbidden to list pods" };

    expect(reasonOf(status)).toBe(status.message);
  });

  it("preserves native errors and string rejections", () => {
    expect(reasonOf(new Error("Connection closed"))).toBe("Connection closed");
    expect(reasonOf("Request aborted")).toBe("Request aborted");
  });

  it("handles a missing reason", () => {
    expect(reasonOf(null)).toBe("null");
  });
});
