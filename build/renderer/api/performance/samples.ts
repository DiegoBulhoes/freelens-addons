export const SAMPLE_MS = 30_000;
export const STALE_MS = 3 * SAMPLE_MS;
export const WINDOWS = [5, 15, 60] as const;
const MIB = 1024 ** 2;
/** Percent of a limit, or of a volume, from which it is a warning. */
export const NEAR_LIMIT = 85;

export const CPU_USAGE = "CPU usage";
export const MEMORY_USAGE = "Memory working set";

type AllocationValue = number | "Not set" | "Unavailable";
export interface Allocation {
  request: AllocationValue;
  limit: AllocationValue;
}

export interface Reading {
  metric: string;
  target: string;
  source: string;
  unit: string;
  value?: number;
  counter?: boolean | "interval";
  total?: number;
  epoch?: string;
  divisor?: number;
  observedAt?: number;
  allocation?: Allocation;
  state?:
    | "Disabled"
    | "Access denied"
    | "Collection delayed"
    | "Not enough free memory"
    | "Unavailable";
}

export interface Snapshot {
  at: number;
  readings: Reading[];
}

export const readingKey = ({ metric, target, source }: Reading) =>
  JSON.stringify([metric, target, source]);

export function numberOf(value: unknown): number | undefined {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return undefined;
  const result = Number(value);
  return Number.isFinite(result) ? result : undefined;
}

export function rate(current: Reading, previous: Reading | undefined, elapsed: number) {
  if (
    current.value === undefined ||
    previous?.value === undefined ||
    current.epoch !== previous.epoch ||
    current.value < previous.value ||
    elapsed <= 0 ||
    elapsed >= STALE_MS
  )
    return undefined;

  if (current.total !== undefined && previous.total !== undefined) {
    const total = current.total - previous.total;
    const hits = current.value - previous.value;
    return total > 0 && hits <= total ? (hits / total) * 100 : undefined;
  }
  const difference = (current.value - previous.value) / (current.divisor ?? 1);
  return current.counter === "interval" ? difference : (difference * 1000) / elapsed;
}

export function displaySeries(history: Snapshot[]) {
  const keys = new Map(
    history.flatMap(({ readings }) => readings.map((item) => [readingKey(item), item] as const)),
  );
  const frames = history.map(({ at, readings }) => ({
    at,
    entries: new Map(readings.map((item) => [readingKey(item), item])),
  }));

  return [...keys].map(([id, item]) => ({
    ...item,
    id,
    points: frames.map(({ at, entries }, index) => {
      const current = entries.get(id);
      const prior = frames[index - 1];
      const previous = prior?.entries.get(id);
      const sampleAt = current?.observedAt ?? at;
      const previousAt = previous?.observedAt ?? prior?.at ?? sampleAt;
      const value =
        !current || current.state
          ? undefined
          : current.counter
            ? rate(current, previous, sampleAt - previousAt)
            : current.value;
      return { at, value: at - sampleAt >= STALE_MS ? undefined : value };
    }),
  }));
}

export function collectionState(error: unknown): NonNullable<Reading["state"]> {
  const message = error instanceof Error ? error.message : String(error);
  if (/\b(401|403)\b|forbidden|unauthorized|authentication failed|NOAUTH|WRONGPASS/i.test(message))
    return "Access denied";
  if (/timeout|did not answer|no answer/i.test(message)) return "Collection delayed";
  return "Unavailable";
}

function resourceQuantity(text: string | undefined): number | undefined {
  if (!text) return undefined;
  const match =
    /^(\+?(?:\d+(?:\.\d*)?|\.\d+))(Ki|Mi|Gi|Ti|Pi|Ei|[kKMGTPE]|[num]|[eE][+-]?\d+)?$/.exec(text);
  if (!match) return undefined;
  const [, numeric, suffix = ""] = match;
  if (!suffix || /^[eE][+-]?\d/.test(suffix)) return numberOf(numeric + suffix);
  if (suffix === "n") return Number(numeric) / 1e9;
  if (suffix === "u") return Number(numeric) / 1e6;
  if (suffix === "m") return Number(numeric) / 1e3;
  const exponent = "KMGTPE".indexOf(suffix.charAt(0).toUpperCase()) + 1;
  return numberOf(Number(numeric) * (suffix.endsWith("i") ? 1024 : 1000) ** exponent);
}

export const memoryLimit = resourceQuantity;

const allocationValue = (text: string | undefined, scale: number): AllocationValue => {
  if (text === undefined) return "Not set";
  const quantity = resourceQuantity(text);
  return quantity === undefined ? "Unavailable" : (numberOf(quantity * scale) ?? "Unavailable");
};

export function mib(value: number | undefined) {
  return value === undefined ? undefined : value / MIB;
}

type ResourceQuantities = { cpu?: string; memory?: string };

export interface TargetPod {
  name: string;
  namespace: string;
  node?: string;
  uid?: string;
  containers?: {
    name: string;
    resources?: { requests?: ResourceQuantities; limits?: ResourceQuantities };
  }[];
}

interface Timed {
  time?: string;
}
interface PodStats {
  podRef: { name: string; namespace: string; uid?: string };
  startTime?: string;
  network?: Timed & { rxBytes?: number; txBytes?: number };
  containers?: {
    name: string;
    cpu?: Timed & { usageNanoCores?: number };
    memory?: Timed & { workingSetBytes?: number };
  }[];
  volume?: (Timed & {
    pvcRef?: { name: string; namespace: string };
    usedBytes?: number;
    capacityBytes?: number;
    availableBytes?: number;
  })[];
}

export function infrastructure(
  pod: TargetPod,
  stats: PodStats | undefined,
  state?: Reading["state"],
): Reading[] {
  const source = "Kubelet Summary API";
  const network = stats?.network;
  const observedAt = (item: Timed | undefined) =>
    item?.time ? numberOf(Date.parse(item.time)) : undefined;
  const volumes = stats?.volume ?? [];
  const containers = new Set([
    ...(pod.containers ?? []).map(({ name }) => name),
    ...(stats?.containers ?? []).map(({ name }) => name),
  ]);
  const base = { target: pod.name, source, state };
  return [
    {
      ...base,
      metric: "Network received",
      unit: "MiB/s",
      value: network?.rxBytes,
      counter: true,
      divisor: MIB,
      observedAt: observedAt(network),
      epoch: stats?.startTime,
    },
    {
      ...base,
      metric: "Network sent",
      unit: "MiB/s",
      value: network?.txBytes,
      counter: true,
      divisor: MIB,
      observedAt: observedAt(network),
      epoch: stats?.startTime,
    },
    ...[...containers].flatMap((name) => {
      const { cpu, memory } = stats?.containers?.find((entry) => entry.name === name) ?? {};
      const container = pod.containers?.find((entry) => entry.name === name);
      const { requests, limits } = container?.resources ?? {};
      const allocation = (resource: keyof ResourceQuantities, scale: number): Allocation =>
        container
          ? {
              request: allocationValue(requests?.[resource], scale),
              limit: allocationValue(limits?.[resource], scale),
            }
          : { request: "Unavailable", limit: "Unavailable" };
      const nanoCores = numberOf(cpu?.usageNanoCores);
      const target = `${pod.name} / ${name}`;
      return [
        {
          ...base,
          target,
          metric: CPU_USAGE,
          unit: "mCPU",
          value: nanoCores === undefined ? undefined : nanoCores / 1e6,
          observedAt: observedAt(cpu),
          allocation: allocation("cpu", 1000),
        },
        {
          ...base,
          target,
          metric: MEMORY_USAGE,
          unit: "MiB",
          value: mib(numberOf(memory?.workingSetBytes)),
          allocation: allocation("memory", 1 / MIB),
          observedAt: observedAt(memory),
        },
      ];
    }),
    ...volumes.flatMap((volume) => {
      if (volume.pvcRef?.namespace !== pod.namespace) return [];
      const target = volume.pvcRef.name;
      const timing = { observedAt: observedAt(volume) };
      const fraction =
        volume.usedBytes !== undefined && volume.capacityBytes && volume.capacityBytes > 0
          ? (volume.usedBytes / volume.capacityBytes) * 100
          : undefined;
      return [
        {
          ...base,
          ...timing,
          target,
          metric: "Volume used",
          unit: "MiB",
          value: mib(volume.usedBytes),
        },
        {
          ...base,
          ...timing,
          target,
          metric: "Volume capacity",
          unit: "MiB",
          value: mib(volume.capacityBytes),
        },
        {
          ...base,
          ...timing,
          target,
          metric: "Volume available",
          unit: "MiB",
          value: mib(volume.availableBytes),
        },
        { ...base, ...timing, target, metric: "Volume occupancy", unit: "%", value: fraction },
      ];
    }),
    { target: pod.name, source, metric: "Volume read", unit: "MiB/s", state: "Unavailable" },
    { target: pod.name, source, metric: "Volume write", unit: "MiB/s", state: "Unavailable" },
  ];
}

export async function readInfrastructure(pods: TargetPod[], signal: AbortSignal) {
  const nodes = [...new Set(pods.flatMap(({ node }) => (node ? [node] : [])))];
  const byNode = new Map<string, { pods?: PodStats[]; state?: Reading["state"] }>(
    await Promise.all(
      nodes.map(async (node) => {
        try {
          const response = await fetch(
            `/api-kube/api/v1/nodes/${encodeURIComponent(node)}/proxy/stats/summary`,
            { signal },
          );
          if (!response.ok) throw new Error(String(response.status));
          const data = (await response.json()) as { pods?: PodStats[] };
          return [node, { pods: data.pods ?? [] }] as const;
        } catch (error) {
          return [node, { state: collectionState(error) }] as const;
        }
      }),
    ),
  );
  return pods.map((pod) => {
    const node = byNode.get(pod.node ?? "");
    const stats = node?.pods?.find(
      ({ podRef }) =>
        podRef.namespace === pod.namespace &&
        podRef.name === pod.name &&
        (!pod.uid || podRef.uid === pod.uid),
    );
    return { pod, readings: infrastructure(pod, stats, node?.state) };
  });
}

/** Runs a few at a time: each one is an exec or a request to a pod. */
export async function inBatches<Item>(
  items: Item[],
  signal: AbortSignal,
  run: (item: Item) => Promise<void>,
) {
  for (let offset = 0; offset < items.length && !signal.aborted; offset += 8) {
    await Promise.all(items.slice(offset, offset + 8).map(run));
  }
}

export const isCurrent = (capturedAt: number | undefined, now: number) =>
  capturedAt !== undefined && now - capturedAt < STALE_MS;

/** The volumes measured lately, the fullest first. */
function occupancy(readings: Reading[], now: number) {
  return readings
    .flatMap((reading) => {
      const { metric, value, state, observedAt = now } = reading;
      return metric === "Volume occupancy" &&
        value !== undefined &&
        !state &&
        isCurrent(observedAt, now)
        ? [{ ...reading, value }]
        : [];
    })
    .sort((a, b) => b.value - a.value);
}

export const nearLimit = (readings: Reading[], now: number) =>
  occupancy(readings, now).filter(({ value }) => value >= NEAR_LIMIT);

export const volumeIssues = (readings: Reading[], now: number) =>
  nearLimit(readings, now).map(({ target, value }) => ({
    category: "volume",
    reason: `${target} is ${value.toFixed(1)}% full`,
  }));

/** One column of the overview's table; `missing` says why its cell is empty. */
export interface CardFact {
  label: string;
  items: {
    text: string;
    tone?: "critical" | "warning" | "info" | "ok";
    title?: string;
    /** The instance whose metrics it opens. */
    target?: string;
  }[];
  missing?: string;
}

/** The Disk column of the overview's table: the fullest volume, with the others in its title. */
export function diskFact(readings: Reading[], now: number): CardFact {
  const volumes = occupancy(readings, now);
  const [fullest] = volumes;

  return {
    label: "Disk",
    items: fullest
      ? [
          {
            text: `${fullest.value.toFixed(1)}%`,
            tone: fullest.value >= NEAR_LIMIT ? "warning" : undefined,
            title: volumes
              .map(({ target, value }) => `${target}: ${value.toFixed(1)}% used`)
              .join("\n"),
          },
        ]
      : [],
    missing: "Volume occupancy is unavailable.",
  };
}

export function uniqueReadings(readings: Reading[]) {
  return [...new Map(readings.map((entry) => [readingKey(entry), entry])).values()];
}
