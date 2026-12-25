import { Renderer } from "@freelensapp/extensions";
import { createHistoryReader, chartRange as range } from "./prometheus-history";
import { type Snapshot, WINDOWS } from "./samples";

export {
  type HistoryView,
  historyQuery,
  historySamples,
  resolveHistory,
} from "./prometheus-history";

export const startHistory = createHistoryReader((query, params) =>
  Renderer.K8sApi.requestMetrics(query, params),
);

export const readHistory = (...args: Parameters<typeof startHistory>) =>
  startHistory(...args).result;

export const chartRange = (
  history: Snapshot[],
  remote: Snapshot[],
  at?: number,
  requested?: number,
  now?: number,
) => range(history, remote, at, requested, now, WINDOWS);
