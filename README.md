# freelens-addons

Extensions for [Freelens](https://freelens.app) 2.x. Each one ships as its own `.tgz` and installs
on its own.

## Extensions

| Extension | What it shows | Writes | Docs |
|-----------|---------------|--------|------|
| ArgoCD | Applications ordered by what is wrong, with row actions | Yes | [argocd.md](docs/extensions/argocd.md) |
| Trivy | Scan coverage first, then findings and upgrades | No | [trivy.md](docs/extensions/trivy.md) |
| cert-manager | Certificates that will fail to renew, and why | Renew | [cert-manager.md](docs/extensions/cert-manager.md) |
| CloudNativePG | Postgres clusters that need attention, and whether each can be restored | Yes | [cnpg.md](docs/extensions/cnpg.md) |
| MongoDB | MongoDB clusters that need attention, and which member is primary | Yes | [mongodb.md](docs/extensions/mongodb.md) |
| Redis | Redis setups that need attention, and which pod is master | Yes | [redis.md](docs/extensions/redis.md) |
| OpenTelemetry | Workloads running without their agent, and crashing collectors | Restart | [opentelemetry.md](docs/extensions/opentelemetry.md) |
| Prometheus | Monitors and rules nothing scrapes, and node and pod usage | No | [prometheus.md](docs/extensions/prometheus.md) |
| Cluster Groups | The catalog's clusters in groups you choose | No | [cluster-groups.md](docs/extensions/cluster-groups.md) |
| SSH Connect | Clusters whose kubeconfig is on another machine, opened over SSH | No | [ssh-connect.md](docs/extensions/ssh-connect.md) |

## Tested Freelens versions

The local smoke tests passed on **Freelens 2.0.0**, **2.1.0** and **2.2.0**. CI tests the
pinned version (2.0.0) on each build, and the latest stable release on each full one.
See [Compatibility](docs/general/distribution.md#compatibility) for the test scope.

## Installing

| Your Freelens | Use |
|---------------|-----|
| 2.x | Releases after 0.6.0 |
| 1.x | 0.6.0 or older, no longer updated |

1. Download the release's `.tgz`.
2. Install it from File > Extensions (Ctrl+Shift+E). Extensions installed under 1.x are not
   carried over.
3. Enable it from its ⋮ menu: it starts disabled.

What to check when the group is missing: [distribution.md](docs/general/distribution.md).

## Developing

You need Docker and a kubeconfig. Node, pnpm and Freelens run in the container.

```mermaid
flowchart LR
  E["packages/*"] -->|make up| B["build in the container"]
  B --> F["Freelens on a virtual screen"]
  F -->|noVNC| Y["your browser"]
  F -->|kubeconfig| C["your cluster"]
```

Run `make up`, set `KUBECONFIG_PATH` in the `.env` it writes, and run it again. Freelens opens at
`http://localhost:6080/vnc.html?autoconnect=1&resize=scale`. The rest is in
[development.md](docs/general/development.md); a disposable cluster is in
[dev/cluster/README.md](dev/cluster/README.md).

## Documentation

| Document | Contents |
|----------|----------|
| One page per extension | Linked in the table above |
| [development.md](docs/general/development.md) | The loop, commands, adding an extension |
| [architecture.md](docs/general/architecture.md) | The workbench container and what the extension loader requires |
| [testing.md](docs/general/testing.md) | Test approach and where fixtures come from |
| [distribution.md](docs/general/distribution.md) | Installing, enabling and cutting a release |
| [security.md](docs/general/security.md) | Supply-chain rules and what CI enforces |
| [kubernetes-mcp.md](docs/general/kubernetes-mcp.md) | The read-only Kubernetes MCP the agent uses on the dev k3s |

## Licence

Apache 2.0.
