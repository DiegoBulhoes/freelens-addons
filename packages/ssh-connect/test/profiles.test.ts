import { describe, expect, it } from "vitest";
import { catalogName, readContext, readName, readProfile } from "../src/common/profiles";

const profile = { destination: "lab", kubeconfig: "/etc/kube/config" };

describe("saved SSH profiles", () => {
  it.each(["lab", "dev@node-1.example.test", "[::1]", "dev@2001:db8::1"])(
    "preserves the destination %s and defaults to agent disabled",
    (destination) => {
      expect(readProfile({ ...profile, destination, identityFile: "" })).toEqual({
        ...profile,
        destination,
        identityFile: undefined,
        useAgent: false,
      });
    },
  );

  it("preserves a selected identity and an explicitly enabled agent", () => {
    const selected = { ...profile, identityFile: "~/Keys/lab key", useAgent: true };
    expect(readProfile(selected)).toEqual(selected);
    expect(readProfile({ ...profile, useAgent: "true" }).useAgent).toBe(false);
  });

  it.each([null, undefined, "lab"])("requires a profile object", (value) => {
    expect(() => readProfile(value)).toThrow("Enter an SSH destination");
  });

  it.each(["", "-x", "bad host", "a".repeat(256), 1])(
    "rejects an invalid destination",
    (destination) => {
      expect(() => readProfile({ ...profile, destination })).toThrow("Enter an OpenSSH alias");
    },
  );

  it.each(["relative", "", "/bad\npath", "/" + "x".repeat(4096)])(
    "requires a bounded absolute kubeconfig path",
    (kubeconfig) => {
      expect(() => readProfile({ ...profile, kubeconfig })).toThrow("absolute remote kubeconfig");
    },
  );

  it.each([{}, "bad\x7fpath", "\n"])("rejects invalid identity paths", (identityFile) => {
    expect(() => readProfile({ ...profile, identityFile })).toThrow("local SSH identity");
  });

  it("allows spaces in context names and enforces the length boundary", () => {
    expect(readContext("local test cluster")).toBe("local test cluster");
    expect(readContext("a".repeat(4096))).toHaveLength(4096);
    expect(() => readContext("a".repeat(4097))).toThrow("Select a Kubernetes context");
    expect(() => readContext("")).toThrow("Select a Kubernetes context");
  });

  it("treats a blank catalog name as none and rejects one that is too long or not text", () => {
    expect(readName(undefined)).toBeUndefined();
    expect(readName("")).toBeUndefined();
    expect(readName("  ")).toBeUndefined();
    expect(readName(" Testing ")).toBe("Testing");
    for (const name of ["a".repeat(256), "bad\nname", 1])
      expect(() => readName(name)).toThrow("up to 255 characters");
  });

  it.each([
    ["arn:aws:eks:us-east-1:000000000000:cluster/testing", "testing · lab"],
    ["arn:aws-us-gov:eks:us-gov-west-1:000000000000:cluster/testing", "testing · lab"],
    ["team/testing", "team/testing · lab"],
  ])("names the cluster %s in the catalog as %s", (context, expected) => {
    expect(catalogName(context, "lab")).toBe(expected);
    expect(catalogName(context, "lab", "Chosen")).toBe("Chosen");
  });
});
