async function exerciseLoadStores(useLoadedStore, createRoot, flushSync) {
  const { React, Renderer } = globalThis.FreelensExtensionApi;
  // The extension constructor injects a cluster-frame context; use the host base class offline.
  const KubeObjectStore = Object.getPrototypeOf(Renderer.K8sApi.KubeObjectStore);
  const calls = [];
  const watches = [];
  const timers = new Map();
  const { setTimeout, clearTimeout } = globalThis;
  const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
  let sequence = 0;
  let refused = true;
  let release;
  let result;
  let stop;

  function check(condition, message) {
    if (!condition) throw new Error(message);
  }

  const store = new KubeObjectStore(
    {
      context: {
        contextNamespaces: [],
        isLoadingAll: (namespaces) => namespaces.length === 0,
        isGlobalWatchEnabled: () => true,
      },
    },
    {
      apiBase: "/apis/example/v1/resources",
      isNamespaced: true,
      async list({ namespace }) {
        calls.push(namespace);
        if (namespace === "aborted") throw new DOMException("List aborted", "AbortError");
        if (namespace === "pending") await new Promise((resolve) => { release = resolve; });
        if (namespace === "restricted" && refused) {
          throw new Error('Forbidden in the namespace "restricted"');
        }
        return [];
      },
      getResourceVersion: () => "1",
      watch({ namespace, abortController }) {
        watches.push({ namespace, signal: abortController.signal });
      },
    },
  );
  function Probe({ active, scope }) {
    result = useLoadedStore(active ? store : undefined, scope, "resources");
    return null;
  }

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const render = async (scope, active = true) => {
    flushSync(() => root.render(React.createElement(Probe, { active, scope })));
    await turn();
    await turn();
  };
  async function retry() {
    check(timers.size === 1, "Expected one retry");
    const [[id, callback]] = timers;
    timers.delete(id);
    callback();
    await turn();
    await turn();
  }

  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== 2000) return setTimeout(callback, delay, ...args);
    const id = -(++sequence);
    timers.set(id, callback);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    if (id < 0) timers.delete(id);
    else clearTimeout(id);
  };
  try {
    await render("", false);
    check(calls.length === 0 && result.loadedFor === undefined, "Absent store must stay pending");

    await render("aborted");
    check(!store.isLoaded && result.loadedFor === undefined, "Aborted list must stay pending");
    check(watches.length === 0 && timers.size === 1, "Aborted list must retry before watching");
    calls.length = 0;

    await render("allowed,restricted");
    check(calls.join(",") === "allowed,restricted", "List must use the selected namespaces");
    check(store.isLoaded && result.loadedFor === "allowed,restricted", "Partial list must load");
    check([...result.failed].join(",") === "restricted", "Failure must be scoped");
    const firstWatches = [...watches];
    check(firstWatches.length === 2, "Partial list must subscribe to the current scope");

    refused = false;
    await retry();
    check(result.failed.size === 0 && timers.size === 0, "Recovery must clear failures and retries");
    check(firstWatches.every(({ signal }) => signal.aborted), "Relist must replace prior watches");
    const recoveredWatches = watches.slice(firstWatches.length);
    check(recoveredWatches.length === 2, "Recovery must start replacement watches");

    await render("pending");
    check(typeof release === "function" && result.loadedFor === undefined, "Pending scope must clear readiness");
    check(recoveredWatches.every(({ signal }) => signal.aborted), "Scope changes must stop old watches");
    await render("");
    check(calls.at(-1) === undefined && result.loadedFor === "", "Empty scope must list cluster-wide");
    const count = watches.length;
    release();
    await turn();
    check(result.loadedFor === "" && watches.length === count, "Obsolete lists must not subscribe or replace readiness");

    refused = true;
    await render("restricted");
    for (let retryIndex = 1; retryIndex < 15; retryIndex++) await retry();
    check(result.gaveUp && result.failed.has("restricted") && timers.size === 0, "Persistent refusal must exhaust retry budget");
    await render("allowed");
    check(!result.gaveUp && result.loadedFor === "allowed", "New scope must reset give-up");

    await render("restricted");
    check(timers.size === 1, "Refusal must schedule another list");
    stop = watches.at(-1).signal;
  } finally {
    try {
      root.unmount();
      if (stop) check(timers.size === 0 && stop.aborted, "Unmount must cancel retries and watches");
    } finally {
      globalThis.setTimeout = setTimeout;
      globalThis.clearTimeout = clearTimeout;
      store.stopWatching();
      container.remove();
    }
  }
  return "real Freelens store: absent, partial, recovery, scope, stale completion, exhaustion and cleanup";
}
