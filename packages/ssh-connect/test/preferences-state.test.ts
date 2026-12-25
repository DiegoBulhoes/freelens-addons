import { expect, it } from "vitest";
import { readSavedProfiles, savedProfile } from "../src/common/profiles";
import {
  contextAfterDiscovery,
  contextOptions,
  profileKey,
  profileLabel,
  readStatuses,
  sshErrorMessage,
  withProfile,
} from "../src/renderer/preferences-state";

const saved = { destination: "lab", kubeconfig: "/etc/kube/config", context: "development" };
const profile = { ...saved, identityFile: "~/keys/local key", useAgent: true };

it("restores just the saved address and context from an older profile with authentication settings", () => {
  expect(readSavedProfiles(JSON.stringify([profile]))).toEqual([saved]);
});

it.each([null, "{", "{}", "[null]", '[{"destination":"lab","kubeconfig":"/config"}]'])(
  "recovers from missing or malformed persisted data (%j)",
  (value) => expect(readSavedProfiles(value)).toEqual([]),
);

it("restores the saved name and keeps an older profile without one", () => {
  const [named, unnamed] = readSavedProfiles(
    JSON.stringify([{ ...saved, name: "Testing" }, saved]),
  );
  expect(named && profileLabel(named)).toBe("Testing");
  expect(unnamed && profileLabel(unnamed)).toBe("development · lab");
});

it("saves the address and name without the authentication choices", () => {
  expect(savedProfile(profile, saved.context, "Testing")).toEqual({ ...saved, name: "Testing" });
  expect(() => savedProfile(profile, "", "")).toThrow("Select a Kubernetes context");
});

it("adds a new connection last and updates an existing one in place", () => {
  const other = { ...saved, destination: "other-host" };
  const renamed = { ...saved, name: "Testing" };
  expect(withProfile([saved], other)).toEqual([saved, other]);
  expect(withProfile([saved, other], renamed)).toEqual([renamed, other]);
});

it("replaces an edited address and drops the duplicate it now matches", () => {
  const other = { ...saved, destination: "other-host" };
  const moved = { ...saved, context: "staging" };
  expect(withProfile([saved, other], moved, profileKey(saved))).toEqual([moved, other]);
  expect(withProfile([saved, other], { ...other }, profileKey(saved))).toEqual([other]);
});

it("preserves an available context and selects the first result when the old context is absent", () => {
  expect(contextAfterDiscovery(["staging", "development"], "development")).toEqual({
    context: "development",
    message: "",
  });
  expect(contextAfterDiscovery(["staging", "development"], "production")).toEqual({
    context: "staging",
    message: "",
  });
});

it("clears the context and explains when the remote kubeconfig has no contexts", () => {
  expect(contextAfterDiscovery([], "development")).toEqual({
    context: "",
    message: "The remote kubeconfig has no contexts.",
  });
});

it("shows the remote failure without the IPC wrapper and falls back for a non-Error rejection", () => {
  expect(
    sshErrorMessage(
      new Error("Error invoking remote method 'ssh-connect:connect': Error: Host key unavailable."),
    ),
  ).toBe("Host key unavailable.");
  expect(sshErrorMessage(new Error("The SSH operation timed out."))).toBe(
    "The SSH operation timed out.",
  );
  expect(sshErrorMessage("Unexpected response")).toBe("The SSH operation failed.");
});

it("reads each saved connection's status and treats a failed request as disconnected", async () => {
  const other = { ...saved, destination: "other-host" };
  const { signal } = new AbortController();
  const statuses = await readStatuses([saved, other], signal, async (entry) => {
    if (entry === other) throw new Error("no answer");
    return { phase: "connected" };
  });
  expect(statuses).toEqual({
    [profileKey(saved)]: { phase: "connected" },
    [profileKey(other)]: { phase: "disconnected" },
  });
});

it("ignores the statuses of a cancelled refresh", async () => {
  const previous = new AbortController();
  const statuses = readStatuses([saved], previous.signal, async () => ({ phase: "connected" }));
  previous.abort();
  await expect(statuses).resolves.toBeUndefined();
});

it("shortens an EKS context in the selector unless two contexts would look the same", () => {
  const testing = "arn:aws:eks:us-east-1:000000000000:cluster/testing";
  const production = "arn:aws:eks:us-east-1:000000000000:cluster/production";
  expect(contextOptions([testing, production, "testing"])).toEqual([
    { value: testing, label: testing },
    { value: production, label: "production" },
    { value: "testing", label: "testing" },
  ]);
});
