export async function execDenied(namespace: string, signal: AbortSignal): Promise<boolean> {
  try {
    const response = await fetch(
      "/api-kube/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
      {
        method: "POST",
        signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiVersion: "authorization.k8s.io/v1",
          kind: "SelfSubjectAccessReview",
          spec: {
            resourceAttributes: {
              namespace,
              verb: "create",
              resource: "pods",
              subresource: "exec",
            },
          },
        }),
      },
    );
    const result = response.ok
      ? ((await response.json()) as { status?: { denied?: boolean; allowed?: boolean } })
      : undefined;
    return result?.status?.denied === true || result?.status?.allowed === false;
  } catch {
    return false;
  }
}
