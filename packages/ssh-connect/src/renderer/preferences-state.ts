import {
  type ConnectionStatus,
  catalogName,
  type SavedProfile,
  shortContext,
} from "../common/profiles";

export const disconnected: ConnectionStatus = { phase: "disconnected" };

export const phases = {
  connected: { label: "Connected", tone: "ok" },
  connecting: { label: "Connecting", tone: "info" },
  disconnected: { label: "Disconnected", tone: "neutral" },
  failed: { label: "Failed", tone: "critical" },
} as const;

export function profileKey({ destination, kubeconfig, context }: SavedProfile): string {
  return JSON.stringify([destination, kubeconfig, context]);
}

export function profileLabel({ context, destination, name }: SavedProfile): string {
  return catalogName(context, destination, name);
}

export function withProfile(
  saved: SavedProfile[],
  entry: SavedProfile,
  replaced = profileKey(entry),
): SavedProfile[] {
  const key = profileKey(entry);
  const position = saved.findIndex((item) => profileKey(item) === replaced);
  const next = saved.map((item, index) => (index === position ? entry : item));
  if (position < 0) next.push(entry);
  return next.filter((item) => item === entry || profileKey(item) !== key);
}

export async function readStatuses(
  saved: SavedProfile[],
  signal: Pick<AbortSignal, "aborted">,
  ask: (entry: SavedProfile) => Promise<ConnectionStatus>,
): Promise<Record<string, ConnectionStatus> | undefined> {
  const statuses = await Promise.all(
    saved.map(async (entry) => [profileKey(entry), await ask(entry).catch(() => disconnected)]),
  );
  return signal.aborted ? undefined : Object.fromEntries(statuses);
}

export function contextAfterDiscovery(names: string[], selected: string) {
  return {
    context: names.includes(selected) ? selected : (names[0] ?? ""),
    message: names.length ? "" : "The remote kubeconfig has no contexts.",
  };
}

export function contextOptions(names: string[]) {
  return names.map((value) => {
    const label = shortContext(value);
    const unique = names.filter((name) => shortContext(name) === label).length === 1;
    return { value, label: unique ? label : value };
  });
}

export function sshErrorMessage(error: unknown) {
  const description = error instanceof Error ? error.message : "The SSH operation failed.";
  return description.replace(/^Error invoking remote method .*?: (?:Error: )?/u, "");
}
