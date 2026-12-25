import type { EngineMetric } from "./metric-summary";

export const monitoringSection = "redis-monitoring";
export const performanceSection = "redis-performance";
export const databaseNoun = "Redis objects";
export const engineMetrics: EngineMetric[] = [
  { label: "Clients", metric: "Connected clients" },
  { label: "Replica acknowledgement", metric: "Time since replica acknowledgement", warnAt: 30 },
];

export function issueWeight(issues: { category: string }[], id: string) {
  return Number(issues.some(({ category }) => category === id));
}
