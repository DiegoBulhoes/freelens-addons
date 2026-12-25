import type { EngineMetric } from "./metric-summary";

export const monitoringSection = "mongodb-monitoring";
export const performanceSection = "mongodb-performance";
export const databaseNoun = "Clusters";
export const engineMetrics: EngineMetric[] = [
  { label: "Connections", metric: "Connections open" },
  { label: "Replication lag", metric: "Replication apply lag", warnAt: 30 },
];

export function issueWeight(issues: { category: string }[], id: string) {
  return issues.filter(({ category }) => category === id).length;
}
