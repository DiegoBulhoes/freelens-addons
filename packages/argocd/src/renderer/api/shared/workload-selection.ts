import type { Renderer } from "@freelensapp/extensions";

import { Application } from "../applications/application";

type Ingress = Renderer.K8sApi.Ingress;
type Pod = Renderer.K8sApi.Pod;

// Configurable in ArgoCD (`application.instanceLabelKey`), hence the pod-name fallback.
export const INSTANCE_LABEL = "app.kubernetes.io/instance";

const LOG_WORKLOAD_GROUPS = {
  Deployment: "apps",
  StatefulSet: "apps",
  DaemonSet: "apps",
  Job: "batch",
  ReplicaSet: "apps",
} as const;

function isLogWorkloadKind(kind: string): kind is keyof typeof LOG_WORKLOAD_GROUPS {
  return Object.hasOwn(LOG_WORKLOAD_GROUPS, kind);
}

export interface LogWorkload {
  kind: keyof typeof LOG_WORKLOAD_GROUPS;
  namespace: string;
  name: string;
  label: string;
}

export function applicationLogWorkloads(
  application: Application,
  hostVersion: string,
): LogWorkload[] {
  // Freelens 2.0 exposes the same method, but its tab shows logs from just one pod at a time.
  const match = /^(\d+)\.(\d+)\.\d+(?:[-+].+)?$/.exec(hostVersion);
  if (!match) return [];

  const major = Number(match[1]);
  const minor = Number(match[2]);
  if (major < 2 || (major === 2 && minor < 1)) return [];

  const workloads = new Map<string, LogWorkload>();

  for (const resource of Application.getManagedResources(application)) {
    const { kind, group, namespace, name } = resource;
    if (
      !kind ||
      !isLogWorkloadKind(kind) ||
      group !== LOG_WORKLOAD_GROUPS[kind] ||
      !namespace ||
      !name
    ) {
      continue;
    }

    const label = `${kind} ${namespace}/${name}`;
    workloads.set(label, { kind, namespace, name, label });
  }

  return [...workloads.values()].sort((a, b) => a.label.localeCompare(b.label));
}

const MAX_NAMESPACES_IN_SENTENCE = 3;

export function namespacesOf(application: Application): string[] {
  const namespaces = new Set<string>();

  for (const resource of Application.getManagedResources(application)) {
    if (resource.namespace) namespaces.add(resource.namespace);
  }

  const destination = application.spec.destination.namespace;
  if (destination) namespaces.add(destination);

  return [...namespaces];
}

export function selectApplicationPods(pods: Pod[], application: Application): Pod[] {
  const namespaces = namespacesOf(application);

  if (namespaces.length === 0) return [];

  const name = application.getName();
  const workloadNames = Application.getManagedResources(application)
    .filter((resource) => resource.kind && isLogWorkloadKind(resource.kind) && resource.name)
    .map((resource) => resource.name as string);

  return pods.filter((pod) => {
    if (!namespaces.includes(pod.getNs() ?? "")) return false;

    if (pod.getLabels().includes(`${INSTANCE_LABEL}=${name}`)) return true;

    return workloadNames.some((workload) => pod.getName().startsWith(`${workload}-`));
  });
}

/** By the chart's name label, or by pod name for an install that relabelled its pods. */
export function pickComponentPod<P extends Pod>(
  pods: P[],
  component: string,
  namespace: string,
): P | undefined {
  return pods.find(
    (pod) =>
      pod.getNs() === namespace &&
      (pod.getLabels().includes(`app.kubernetes.io/name=${component}`) ||
        pod.getName().startsWith(component)),
  );
}

/** A pod still starting has no logs yet; any pod is better than none. */
export function pickRunningPod<P extends Pod>(pods: P[]): P | undefined {
  return pods.find((pod) => pod.getStatusPhase() === "Running") ?? pods[0];
}

/** The namespace most Applications report their controller in; an older ArgoCD reports none. */
export function controllerNamespaceOf(applications: Application[]): string {
  const counts = new Map<string, number>();

  for (const application of applications) {
    const namespace = application.status?.controllerNamespace;

    if (namespace) counts.set(namespace, (counts.get(namespace) ?? 0) + 1);
  }

  let best: string | undefined;
  let bestCount = 0;

  for (const [namespace, count] of counts) {
    if (count > bestCount) {
      best = namespace;
      bestCount = count;
    }
  }

  return best ?? applications[0]?.getNs() ?? "argocd";
}

export function findArgoCDUrlIn(ingresses: Ingress[], namespace: string): string | undefined {
  for (const ingress of ingresses) {
    if (ingress.getNs() !== namespace) continue;

    for (const rule of ingress.spec?.rules ?? []) {
      // The backend names the service as an object (networking.k8s.io/v1) or a string (older).
      const servesArgo = (rule.http?.paths ?? []).some((path) => {
        const backend = path.backend as { service?: { name?: string }; serviceName?: string };
        const name = backend?.service?.name ?? backend?.serviceName;

        return name?.includes("argocd-server") ?? false;
      });

      if (servesArgo && rule.host) return `https://${rule.host}`;
    }
  }

  return undefined;
}

export interface PodListing {
  requestedNamespaces: string[];
  /** Which namespaces refused is unknowable: the host's onLoadFailure carries none. */
  unreadableCount: number;
}

function nameNamespaces(namespaces: string[]): string {
  if (namespaces.length === 1) return `namespace ${namespaces[0]}`;
  if (namespaces.length > MAX_NAMESPACES_IN_SENTENCE) return `all ${namespaces.length} namespaces`;

  return `namespaces ${namespaces.join(", ")}`;
}

export function describeMissingPods(applicationName: string, listing: PodListing): string {
  const { requestedNamespaces, unreadableCount } = listing;

  if (unreadableCount === 0) return `${applicationName} has no running pods to read logs from.`;

  const unknown = `It is not known whether ${applicationName} has any.`;

  if (unreadableCount === requestedNamespaces.length) {
    return `Could not list pods in ${nameNamespaces(requestedNamespaces)}. ${unknown}`;
  }

  // "some", not a count: one refusal can stand for the whole request.
  return `Could not list pods in some of the ${requestedNamespaces.length} namespaces ${applicationName} deploys to. ${unknown}`;
}
