export interface SshProfile {
  destination: string;
  identityFile?: string;
  kubeconfig: string;
  useAgent: boolean;
}

export interface ConnectionStatus {
  phase: "connecting" | "connected" | "disconnected" | "failed";
  message?: string;
}

/** The catalog's kind for a saved connection. */
export const CONNECTIONS = { group: "ssh-connect.freelens-addons", kind: "SSHConnection" } as const;

/** The context of a cluster listed while its connection is down. */
export const OFFLINE_CONTEXT = "ssh-connect-offline";

export const channels = {
  load: "ssh-connect:load",
  save: "ssh-connect:save",
  contexts: "ssh-connect:contexts",
  connect: "ssh-connect:connect",
  disconnect: "ssh-connect:disconnect",
  status: "ssh-connect:status",
};

function validText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= 4096 &&
    Array.from(value).every((char) => char.charCodeAt(0) >= 32 && char.charCodeAt(0) !== 127)
  );
}

export function readProfile(value: unknown): SshProfile {
  if (!value || typeof value !== "object")
    throw new Error("Enter an SSH destination and remote kubeconfig path.");
  const { destination, identityFile, kubeconfig, useAgent } = value as Partial<SshProfile>;
  if (
    typeof destination !== "string" ||
    destination.length > 255 ||
    !/^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*|\[[0-9a-fA-F:]+\]|[0-9a-fA-F]*:[0-9a-fA-F:]+)$/u.test(
      destination,
    )
  ) {
    throw new Error("Enter an OpenSSH alias or user@host.");
  }
  if (!validText(kubeconfig) || !kubeconfig.startsWith("/")) {
    throw new Error("Enter an absolute remote kubeconfig path.");
  }
  if (identityFile !== undefined && identityFile !== "" && !validText(identityFile)) {
    throw new Error("Enter the path to an existing local SSH identity.");
  }
  return {
    destination,
    identityFile: identityFile || undefined,
    kubeconfig,
    useAgent: useAgent === true,
  };
}

export function readContext(value: unknown): string {
  if (!validText(value)) throw new Error("Select a Kubernetes context.");
  return value;
}

export function readName(value: unknown): string | undefined {
  if (value === undefined || value === "") return undefined;
  if (!validText(value) || value.length > 255) {
    throw new Error("Enter a name of up to 255 characters.");
  }
  return value.trim() || undefined;
}

// "aws eks update-kubeconfig" names a context after the cluster's ARN.
export function shortContext(context: string): string {
  return /^arn:aws[a-z-]*:eks:[^:]*:\d*:cluster\/(.+)$/u.exec(context)?.[1] ?? context;
}

export function catalogName(context: string, destination: string, name?: string): string {
  return name ?? `${shortContext(context)} · ${destination}`;
}

export type SavedProfile = Pick<SshProfile, "destination" | "kubeconfig"> & {
  context: string;
  name?: string;
};

// The form's identity and agent choices are never saved.
export function savedProfile(profile: unknown, context: unknown, name: unknown): SavedProfile {
  const { destination, kubeconfig } = readProfile(profile);
  return { destination, kubeconfig, context: readContext(context), name: readName(name) };
}

export function readSavedProfiles(value: string | null): SavedProfile[] {
  try {
    const raw: unknown = JSON.parse(value ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.map((item) => savedProfile(item, item.context, item.name));
  } catch {
    return [];
  }
}
