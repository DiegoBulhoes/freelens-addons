import type { EngineMetric } from "./metric-summary";

export const monitoringSection = "cnpg-monitoring";
export const performanceSection = "cnpg-performance";
export const databaseNoun = "Clusters";
export const engineMetrics: EngineMetric[] = [
  { label: "Active sessions", metric: "Sessions: active" },
  { label: "Replay lag", metric: "Replay lag", warnAt: 30 },
];

export function issueWeight(issues: { category: string }[], id: string) {
  return issues.filter(({ category }) => category === id).length;
}
