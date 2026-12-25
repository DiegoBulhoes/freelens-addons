import { useEffect, useId, useState } from "react";
import {
  afterRead,
  type CauseRead,
  causeKey,
  isDue,
  pruneCauseReads,
  readSlots,
  retryIn,
  startRead,
} from "../api/collectors/causes";
import type { PodLike } from "../api/shared/types";
import { readPreviousLog } from "../api/writes/actions";

/** Read once per crash: a key names the pod and its restart count. */
const cache = new Map<string, CauseRead>();
const watched = new Map<string, string[]>();
// Module-wide, so two mounted pages together stay under the cap.
let inFlight = 0;

// A read can outlive the page that started it, so every mounted page hears when one lands.
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};

/** Each crashing collector pod's cause, from its previous run's log. */
export function useCollectorCauses(pods: PodLike[]): ReadonlyMap<string, string> {
  const page = useId();
  const [tick, setTick] = useState(0);
  const keys = pods
    .map(causeKey)
    .sort((a, b) => a.localeCompare(b))
    .join(",");

  useEffect(() => {
    const listener = () => setTick((current) => current + 1);

    listeners.add(listener);

    return () => {
      listeners.delete(listener);
      watched.delete(page);
      pruneCauseReads(cache, watched.values());
    };
  }, [page]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: keys stands for the pods, which are fresh objects every render.
  useEffect(() => {
    const podsByKey = new Map(pods.map((pod) => [causeKey(pod), pod]));

    watched.set(page, [...podsByKey.keys()]);
    pruneCauseReads(cache, watched.values());

    const now = Date.now();
    const due = [...podsByKey]
      .filter(([key]) => isDue(cache.get(key), now))
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(0, readSlots(inFlight));

    for (const [key, pod] of due) {
      const started = startRead(cache.get(key));

      cache.set(key, started);
      inFlight += 1;
      void readPreviousLog(pod)
        .then(
          (log) => cache.set(key, afterRead(started, { log }, Date.now())),
          (error: unknown) => cache.set(key, afterRead(started, { error }, Date.now())),
        )
        .finally(() => {
          inFlight -= 1;
          pruneCauseReads(cache, watched.values());
          notify();
        });
    }

    const wait = retryIn(
      pods.map((pod) => cache.get(causeKey(pod))),
      now,
    );
    const retry =
      wait === undefined ? undefined : setTimeout(() => setTick((current) => current + 1), wait);

    return () => clearTimeout(retry);
  }, [keys, page, tick]);

  const causes = new Map<string, string>();

  for (const pod of pods) {
    const cause = cache.get(causeKey(pod))?.cause;

    if (cause) causes.set(causeKey(pod), cause);
  }

  return causes;
}
