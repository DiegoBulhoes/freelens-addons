const SOURCE = "Freelens Prometheus";
const BYTES = 1024 ** 2;

interface Reading {
  metric: string;
  unit: string;
  source: string;
  target: string;
  observedAt: number;
  value: number;
}

interface Snapshot {
  at: number;
  readings: Reading[];
}
const METRICS: Record<string, [label: string, unit: string, divisor?: number]> = {
  rx: ["Network received", "MiB/s"],
  tx: ["Network sent", "MiB/s"],
  cpu: ["CPU usage", "mCPU", 0.001],
  mem: ["Memory working set", "MiB"],
  read: ["Container disk read", "MiB/s"],
  write: ["Container disk write", "MiB/s"],
  used: ["Volume used", "MiB"],
  capacity: ["Volume capacity", "MiB"],
  free: ["Volume available", "MiB"],
};

const matcher = (names: string[]) =>
  JSON.stringify(names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"));

export function historyQuery(namespace: string, pods: string[], claims: string[]): string {
  const scope = `namespace=${JSON.stringify(namespace)}`;
  const pod = `${scope},pod=~${matcher(pods)}`;
  const container = `${pod},container!="",container!="POD",image!=""`;
  const network = `${pod},interface!="lo"`;
  const claim = `${scope},persistentvolumeclaim=~${matcher(claims)}`;
  const sum = (group: string, sample: string) => `sum by(cluster,${group})(${sample})`;
  const rate = (metric: string, scope: string) => `rate(${metric}{${scope}}[2m])`;
  const entries = [
    ...(pods.length
      ? [
          ["rx", sum("pod", rate("container_network_receive_bytes_total", network))],
          ["tx", sum("pod", rate("container_network_transmit_bytes_total", network))],
          ["cpu", sum("pod,container", rate("container_cpu_usage_seconds_total", container))],
          ["mem", sum("pod,container", `container_memory_working_set_bytes{${container}}`)],
          ["read", sum("pod,container", rate("container_fs_reads_bytes_total", container))],
          ["write", sum("pod,container", rate("container_fs_writes_bytes_total", container))],
        ]
      : []),
    ...(claims.length
      ? [
          [
            "used",
            `max by(cluster,persistentvolumeclaim)(kubelet_volume_stats_used_bytes{${claim}})`,
          ],
          [
            "capacity",
            `max by(cluster,persistentvolumeclaim)(kubelet_volume_stats_capacity_bytes{${claim}})`,
          ],
          [
            "free",
            `max by(cluster,persistentvolumeclaim)(kubelet_volume_stats_available_bytes{${claim}})`,
          ],
        ]
      : []),
  ];
  return entries
    .map(([id, query]) => `label_replace(${query},"addon_metric","${id}","__name__",".*")`)
    .join(" or ");
}

interface Entry {
  metric: Record<string, string | undefined>;
  values?: [number, string | number][];
}

export function historySamples(entries: Entry[], end: number): Snapshot[] {
  if (new Set(entries.map(({ metric }) => metric.cluster ?? "")).size > 1) return [];
  const frames = new Map<number, Reading[]>();
  for (const { metric, values } of entries) {
    const target =
      metric.persistentvolumeclaim ??
      (metric.container ? `${metric.pod} / ${metric.container}` : metric.pod);
    const label = METRICS[metric.addon_metric ?? ""];
    if (!target || !Array.isArray(label)) continue;
    for (const [timestamp, raw] of values ?? []) {
      const at = timestamp * 1000;
      if (typeof raw !== "number" && (typeof raw !== "string" || !raw.trim())) continue;
      const value = Number(raw);
      if (!Number.isFinite(at) || !Number.isFinite(value) || at > end || at < end - 3_600_000)
        continue;
      const readings = frames.get(at) ?? [];
      readings.push({
        metric: label[0],
        unit: label[1],
        source: SOURCE,
        target,
        observedAt: at,
        value: value / (label[2] ?? BYTES),
      });
      frames.set(at, readings);
    }
  }
  return [...frames].sort(([a], [b]) => a - b).map(([at, readings]) => ({ at, readings }));
}

type HistoryFailure = "timeout" | "denied" | "unavailable";

export type HistoryResult =
  | { status: "ready" | "empty"; samples: Snapshot[]; checkedAt: number }
  | { status: HistoryFailure | "pending" };

export interface HistoryView {
  status: HistoryResult["status"] | "loading" | "idle";
  samples: Snapshot[];
  checkedAt?: number;
}

export function resolveHistory(previous: HistoryView, result: HistoryResult): HistoryView {
  if ("samples" in result) return result;
  if (result.status === "denied") return { status: "denied", samples: [] };
  return { ...previous, status: result.status };
}

function historyFailure(error: unknown): HistoryFailure {
  const data = error && typeof error === "object" ? error : {};
  const messages = [
    "message" in data ? data.message : error,
    "error" in data ? data.error : undefined,
    "errorType" in data ? data.errorType : undefined,
  ];
  const message = messages.map(String).join(" ");
  const status = "status" in data ? data.status : undefined;
  const code = "statusCode" in data ? data.statusCode : undefined;
  if (
    status === 401 ||
    status === 403 ||
    code === 401 ||
    code === 403 ||
    /\b(401|403)\b|forbidden|unauthorized|access denied/i.test(message)
  )
    return "denied";
  if (/timed out|timeout/i.test(message)) return "timeout";
  return "unavailable";
}

interface Reply {
  status?: string;
  data?: { result?: Entry[] };
}

interface HistoryRequest {
  result: Promise<HistoryResult>;
  onLateDenial: (listener: () => void) => () => void;
}

function completedRequest(result: HistoryResult): HistoryRequest {
  const done = Promise.resolve(result);
  return { result: done, onLateDenial: () => () => undefined };
}

export function createHistoryReader(
  requestMetrics: (
    query: string,
    options: { start: number; end: number; step: number; namespace: string },
  ) => Promise<Reply>,
) {
  const pending = new Map<string, { query: string; request: HistoryRequest }>();

  return function readHistory(
    namespace: string,
    pods: string[],
    claims: string[],
    now: number,
    resource = "",
  ): HistoryRequest {
    if (!namespace || (!pods.length && !claims.length)) {
      return completedRequest({ status: "empty", samples: [], checkedAt: now });
    }
    const query = historyQuery(namespace, pods, claims);
    const key = JSON.stringify([namespace, resource || query]);
    const inFlight = pending.get(key);
    if (inFlight) {
      return inFlight.query === query ? inFlight.request : completedRequest({ status: "pending" });
    }

    const end = Math.floor(now / 30_000) * 30;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const listeners = new Set<() => void>();
    let timedOut = false;
    const deadline = new Promise<HistoryResult>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve({ status: "timeout" });
      }, 10_000);
    });
    // The host requestMetrics API has no cancellation argument. Keep the slot until it settles.
    const request = Promise.resolve()
      .then(() => requestMetrics(query, { start: end - 3600, end, step: 30, namespace }))
      .then((reply): HistoryResult => {
        if (reply.status === "error") return { status: historyFailure(reply) };
        const samples = historySamples(reply.data?.result ?? [], end * 1000);
        return { status: samples.length > 0 ? "ready" : "empty", samples, checkedAt: now };
      })
      .catch((error: unknown): HistoryResult => ({ status: historyFailure(error) }))
      .then((result) => {
        if (timedOut && result.status === "denied") {
          for (const listener of listeners) listener();
        }
        return result;
      })
      .finally(() => {
        clearTimeout(timer);
        pending.delete(key);
        listeners.clear();
      });
    const handle = {
      result: Promise.race([deadline, request]),
      onLateDenial: (listener: () => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    pending.set(key, { query, request: handle });
    return handle;
  };
}

export function chartRange(
  history: readonly { at: number }[],
  remote: readonly { at: number }[],
  at?: number,
  requested?: number,
  now = Date.now(),
  windows: readonly number[] = [5, 15, 60],
) {
  const to = Math.max(at ?? 0, history.at(-1)?.at ?? 0, remote.at(-1)?.at ?? 0) || now;
  const earliest = Math.min(history[0]?.at ?? to, remote[0]?.at ?? to);
  const selected = windows.find((minutes) => minutes === requested);
  const from = selected ? to - selected * 60_000 : earliest;
  return { from, to, selected };
}

export function watchHistory(read: () => HistoryRequest, update: (result: HistoryResult) => void) {
  let active = true;
  let observed: HistoryRequest | undefined;
  let unsubscribe: (() => void) | undefined;
  const poll = () => {
    const request = read();
    if (observed === request) return;
    observed = request;
    unsubscribe?.();
    let denied = false;
    unsubscribe = request.onLateDenial(() => {
      denied = true;
      if (active && observed === request) update({ status: "denied" });
    });
    void request.result.then((result) => {
      if (active && observed === request && !denied) update(result);
    });
  };
  poll();
  const timer = setInterval(poll, 60_000);
  return () => {
    active = false;
    unsubscribe?.();
    clearInterval(timer);
  };
}

export function historyMessage({ status, samples, checkedAt }: HistoryView) {
  switch (status) {
    case "ready":
      return "Prometheus history is available for the metrics labeled Freelens Prometheus.";
    case "empty":
      return "Prometheus returned no history for this selection.";
    case "denied":
      return "Prometheus history access denied.";
    case "loading":
      return "Checking Prometheus history.";
    case "pending":
      return "Waiting for the previous Prometheus query to finish.";
    case "idle":
      return "Earlier history is unavailable.";
    default: {
      const failure =
        status === "timeout"
          ? "Prometheus history query timed out."
          : "Prometheus history is unavailable.";
      return samples.length && checkedAt !== undefined
        ? `${failure} Showing stale history. Last successful query: ${new Date(checkedAt).toLocaleString()}.`
        : failure;
    }
  }
}
