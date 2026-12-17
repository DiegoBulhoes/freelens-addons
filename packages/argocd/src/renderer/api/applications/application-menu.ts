import type { RevisionHistory } from "../shared/types";
import {
  autoSyncOf,
  autoSyncToResume,
  isSyncRunning,
  operationInProgress,
  rollbackTargetsOf,
} from "../writes/patches";
import type { Application } from "./application";
import { getCompareUrl } from "./insights";

export const MAX_ROLLBACK_TARGETS = 3;

export type ApplicationMenuEntry =
  | {
      kind:
        | "logs"
        | "refresh"
        | "hard-refresh"
        | "copy-sync"
        | "copy-patch"
        | "copy-summary"
        | "pin"
        | "resume-auto-sync"
        | "sync"
        | "terminate";
    }
  | { kind: "compare"; url: string }
  | { kind: "rollback"; deploy: RevisionHistory & { id: number } };

/** Writes after Pin and roll back last, as design.md puts destructive items last. */
export function applicationMenuEntries(
  application: Application,
  { toolbar = false }: { toolbar?: boolean } = {},
): ApplicationMenuEntry[] {
  const entries: ApplicationMenuEntry[] = [
    { kind: "logs" },
    { kind: "refresh" },
    { kind: "hard-refresh" },
  ];
  const compareUrl = getCompareUrl(application);
  const busy = operationInProgress(application);

  if (compareUrl) entries.push({ kind: "compare", url: compareUrl });

  entries.push(
    { kind: "copy-sync" },
    { kind: "copy-patch" },
    { kind: "copy-summary" },
    { kind: "pin" },
  );

  if (autoSyncToResume(application)) entries.push({ kind: "resume-auto-sync" });
  if (!busy) entries.push({ kind: "sync" });
  if (isSyncRunning(application)) entries.push({ kind: "terminate" });
  if (!busy) {
    // The toolbar shows icons only, so several roll backs there look the same.
    for (const deploy of rollbackTargetsOf(application, toolbar ? 1 : MAX_ROLLBACK_TARGETS)) {
      entries.push({ kind: "rollback", deploy });
    }
  }

  return entries;
}

/** Names the target: the toolbar shows every roll back as the same icon. As planRollback, only an automated sync that is on gets turned off. */
export function rollbackTooltip(
  application: Application,
  deployId: number,
  revision: string,
): string {
  const target = `Rolls back to #${deployId} (${revision}): syncs its revisions and sources`;

  return autoSyncOf(application) ? `${target}, and turns automated sync off` : target;
}
