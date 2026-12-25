import { useEffect, useRef, useState } from "react";
import { type Reading, SAMPLE_MS, type Snapshot, uniqueReadings } from "../api/performance/samples";

interface PerformanceState<Latest> {
  key: string;
  started?: number;
  at?: number;
  latest: Record<string, Latest>;
  history: Snapshot[];
}

/** `record` picks the readings to keep an hour of; without it there is no history. */
export function usePerformance<Latest>(
  key: string,
  read: (signal: AbortSignal) => Promise<Record<string, Latest>>,
  record?: (latest: Record<string, Latest>) => Reading[],
): PerformanceState<Latest> {
  const current = useRef({ read, record });
  current.current = { read, record };
  const [state, setState] = useState<PerformanceState<Latest>>({ key, latest: {}, history: [] });

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const started = Date.now();

    const poll = async () => {
      if (controller.signal.aborted) return;
      const at = Date.now();
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      let latest: Record<string, Latest>;
      try {
        latest = await current.current.read(signal);
      } catch {
        latest = {};
      }
      if (controller.signal.aborted) return;
      const kept = current.current.record?.(latest);
      setState((prior) => ({
        key,
        started,
        at,
        latest,
        history: kept
          ? [
              ...(prior.key === key
                ? prior.history.filter((sample) => sample.at >= at - 3_600_000 - SAMPLE_MS)
                : []),
              { at, readings: uniqueReadings(kept) },
            ]
          : [],
      }));
      timer = setTimeout(() => void poll(), Math.max(0, at + SAMPLE_MS - Date.now()));
    };

    if (key) void poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [key]);

  return state.key === key ? state : { key, latest: {}, history: [] };
}
