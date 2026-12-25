import { conditionOf, isHibernated, isReplicaCluster } from "../clusters/clusters";
import type {
  BackupLike,
  BackupMethod,
  ClusterLike,
  Condition,
  ObjectStoreLike,
  ScheduledBackupLike,
} from "../shared/types";
import { ago, formatAge, type Tone, type Verdict } from "../shared/verdict";

export const BARMAN_PLUGIN = "barman-cloud.cloudnative-pg.io";

const HOUR_MS = 60 * 60 * 1000;

/** Without an active schedule to go by, a backup this old has missed a day. */
export const STALE_AFTER_MS = 25 * HOUR_MS;

/** How often the most frequent active schedule runs, from its last and next run. */
export function scheduleInterval(schedules: ScheduledBackupLike[]): number | undefined {
  const intervals = schedules
    .filter((schedule) => !schedule.spec.suspend)
    .map(
      (schedule) =>
        Date.parse(schedule.status?.nextScheduleTime ?? "") -
        Date.parse(schedule.status?.lastScheduleTime ?? ""),
    )
    .filter((ms) => ms > 0);

  return intervals.length > 0 ? Math.min(...intervals) : undefined;
}

/** One missed run, with room for the backup to take its time: a daily schedule gives 25h. */
export function staleAfter(interval: number | undefined): number {
  return interval === undefined ? STALE_AFTER_MS : interval + Math.max(HOUR_MS, interval / 24);
}

export interface BackupConfig {
  method?: BackupMethod;
  plugin?: string;
  /** The ObjectStore the plugin archives to. */
  objectStore?: string;
  /** The plugin's name for the cluster in the object store, when not the cluster's own. */
  serverName?: string;
  archivesWal: boolean;
}

export function backupConfig(cluster: ClusterLike): BackupConfig {
  const archiver = cluster.spec.plugins?.find(
    (plugin) => plugin.enabled !== false && plugin.isWALArchiver,
  );

  if (archiver) {
    return {
      method: "plugin",
      plugin: archiver.name,
      objectStore:
        archiver.name === BARMAN_PLUGIN ? archiver.parameters?.barmanObjectName : undefined,
      serverName: archiver.name === BARMAN_PLUGIN ? archiver.parameters?.serverName : undefined,
      archivesWal: true,
    };
  }

  if (cluster.spec.backup?.barmanObjectStore) {
    return { method: "barmanObjectStore", archivesWal: true };
  }

  if (cluster.spec.backup?.volumeSnapshot) return { method: "volumeSnapshot", archivesWal: false };

  return { archivesWal: false };
}

export function belongsTo(
  object: { getNs(): string | undefined; spec: { cluster: { name: string } } },
  cluster: ClusterLike,
): boolean {
  return object.getNs() === cluster.getNs() && object.spec.cluster.name === cluster.getName();
}

function latest(...times: (string | undefined)[]): string | undefined {
  return times
    .filter((time): time is string => Boolean(time))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];
}

export function backupTime(backup: BackupLike): string {
  return (
    backup.status?.stoppedAt ??
    backup.status?.reconciliationTerminatedAt ??
    backup.status?.startedAt ??
    backup.metadata.creationTimestamp ??
    ""
  );
}

export function backupsNewestFirst(backups: BackupLike[]): BackupLike[] {
  return [...backups].sort((a, b) => Date.parse(backupTime(b)) - Date.parse(backupTime(a)));
}

// Without an archiver the condition still reads "working"; it means nothing then.
function archivingState(
  config: BackupConfig,
  condition: Condition | undefined,
): "working" | "failing" | undefined {
  if (!config.archivesWal) return undefined;
  if (condition?.status === "False") return "failing";

  return condition?.status === "True" ? "working" : undefined;
}

export const RESTORE_CHECK = "freelens-addons.dev/restore-check";

export function restoreCheck(backup: BackupLike): string {
  const stamp = backup.metadata.annotations?.[RESTORE_CHECK]?.split("/");
  const [uid, id, outcome, checkedAt] = stamp ?? [];
  if (
    backup.status?.phase !== "completed" ||
    !backup.metadata.uid ||
    !backup.status.backupId ||
    uid !== backup.metadata.uid ||
    id !== backup.status.backupId ||
    !Number.isFinite(Date.parse(checkedAt ?? ""))
  ) {
    return "No restore result recorded";
  }

  if (outcome === "passed") return `SQL restore check passed · ${checkedAt}`;
  if (outcome === "failed") return `Restore check failed · ${checkedAt}`;

  return "No restore result recorded";
}

export interface BackupFacts {
  completed?: BackupLike;
  failed?: BackupLike;
  config: BackupConfig;
  lastSuccess?: string;
  lastFailure?: string;
  lastError?: string;
  recoverableFrom?: string;
  archiving?: "working" | "failing";
  archivingMessage?: string;
  schedules: number;
  activeSchedules: number;
  /** How often the most frequent active schedule runs, when it has run. */
  interval?: number;
}

export function backupFacts(
  cluster: ClusterLike,
  backups: BackupLike[],
  schedules: ScheduledBackupLike[],
  objectStores: ObjectStoreLike[],
): BackupFacts {
  const config = backupConfig(cluster);
  const own = backups.filter((backup) => belongsTo(backup, cluster));
  const ownSchedules = schedules.filter((schedule) => belongsTo(schedule, cluster));
  const store = objectStores.find(
    (each) => each.getNs() === cluster.getNs() && each.getName() === config.objectStore,
  );
  const window = store?.status?.serverRecoveryWindow?.[config.serverName ?? cluster.getName()];
  const [completed] = backupsNewestFirst(
    own.filter((backup) => backup.status?.phase === "completed"),
  );
  const [failed] = backupsNewestFirst(own.filter((backup) => backup.status?.phase === "failed"));
  const archiving = conditionOf(cluster, "ContinuousArchiving");

  return {
    config,
    completed,
    failed,
    lastSuccess: latest(
      window?.lastSuccessfulBackupTime,
      cluster.status?.lastSuccessfulBackup,
      completed ? backupTime(completed) : undefined,
    ),
    lastFailure: latest(
      window?.lastFailedBackupTime,
      cluster.status?.lastFailedBackup,
      failed ? backupTime(failed) : undefined,
    ),
    lastError: failed?.status?.error,
    recoverableFrom: window?.firstRecoverabilityPoint ?? cluster.status?.firstRecoverabilityPoint,
    archiving: archivingState(config, archiving),
    archivingMessage: archiving?.status === "False" ? archiving.message : undefined,
    schedules: ownSchedules.length,
    activeSchedules: ownSchedules.filter((schedule) => !schedule.spec.suspend).length,
    interval: scheduleInterval(ownSchedules),
  };
}

export function backupHealth(facts: BackupFacts, cluster: ClusterLike, now: number): Verdict {
  const { config } = facts;

  if (!config.method && !facts.lastSuccess && isReplicaCluster(cluster)) {
    return {
      tone: "info",
      label: "Replica cluster",
      reason: `It replays external cluster ${cluster.spec.replica?.source} and has no backup method of its own; the source's backups restore it.`,
    };
  }

  if (!config.method && !facts.lastSuccess) {
    return {
      tone: "critical",
      label: "No backup",
      reason: "No backup method is configured and no backup has completed. It cannot be restored.",
    };
  }

  if (facts.archiving === "failing" && !isHibernated(cluster)) {
    return {
      tone: "critical",
      label: "Archiving failing",
      reason:
        `WAL is not reaching the object store, so the recovery window stops growing. ${facts.archivingMessage ?? ""}`.trim(),
    };
  }

  const failedLast =
    facts.lastFailure &&
    (!facts.lastSuccess || Date.parse(facts.lastFailure) > Date.parse(facts.lastSuccess));

  if (failedLast) {
    return {
      tone: "critical",
      label: "Last backup failed",
      reason: `Failed ${ago(facts.lastFailure, now)}${facts.lastError ? `: ${facts.lastError}` : ""}.`,
    };
  }

  if (!facts.lastSuccess) {
    return {
      tone: "warning",
      label: "No backup yet",
      reason: "A method is configured, but no backup has completed.",
    };
  }

  const tone: Tone = "ok";
  const since = facts.recoverableFrom ? `, recoverable since ${facts.recoverableFrom}` : "";

  if (now - Date.parse(facts.lastSuccess) > staleAfter(facts.interval)) {
    const every =
      facts.interval === undefined ? "" : `; its schedule runs every ${formatAge(facts.interval)}`;

    return {
      tone: "warning",
      label: "Backup is old",
      reason: `The last backup completed ${ago(facts.lastSuccess, now)}${since}${every}.`,
    };
  }

  if (facts.activeSchedules === 0) {
    return {
      tone: "warning",
      label: "No schedule",
      reason: `The last backup completed ${ago(facts.lastSuccess, now)}, and nothing schedules the next.`,
    };
  }

  return {
    tone,
    label: "Backed up",
    reason: `Last backup ${ago(facts.lastSuccess, now)}${since}.`,
  };
}
