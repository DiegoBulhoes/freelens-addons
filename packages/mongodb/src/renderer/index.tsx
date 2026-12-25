import { type Common, Renderer } from "@freelensapp/extensions";
import { computed } from "mobx";
import { isInstalled } from "./api/shared/installed";
import type { OpenReplicaSets } from "./api/shared/navigation";
import { MongoDBIcon } from "./icons/mongodb";
import { OverviewPage } from "./pages/overview-page";
import { PerformancePage } from "./pages/performance-page";
import { ReplicaSetsPage } from "./pages/replica-sets-page";

// Item ids start with `mongodb-`: the e2e harness drives the sidebar by data-testid suffix.
const PAGES = {
  overview: "overview",
  replicaSets: "clusters",
  performance: "performance",
  metrics: "metrics",
} as const;

// A card opens the list on a filter; a row opens its cluster's drawer by namespace and name.
const LIST_PARAMS = { namespace: "", name: "", filter: "" };

// Registration fields are read right after construction; computing them in onActivate is too late.
const installed = computed(() =>
  isInstalled(Renderer.K8sApi.crdStore.items.map((crd) => crd.getName())),
);

export default class MongoDBRenderer extends Renderer.LensExtension {
  private openReplicaSets: OpenReplicaSets = (params = {}) =>
    void this.navigate(PAGES.replicaSets, {
      namespace: params.namespace ?? "",
      name: params.name ?? "",
      filter: params.filter ?? "",
    });

  private openPerformance = (namespace: string, name: string, target = "") =>
    void this.navigate(PAGES.metrics, { namespace, name, target });

  private openMetrics = (namespace: string, name: string) => this.openPerformance(namespace, name);

  private openDatabase = (key: string) => {
    const [namespace = "", name = ""] = key.split("/");
    this.openMetrics(namespace, name);
  };

  override clusterPages: Renderer.LensExtension["clusterPages"] = [
    {
      id: PAGES.overview,
      components: {
        Page: () => (
          <OverviewPage
            openReplicaSets={this.openReplicaSets}
            openPerformance={this.openPerformance}
          />
        ),
      },
    },
    {
      id: PAGES.metrics,
      params: { namespace: "", name: "", target: "" },
      components: {
        Page: (props: Common.Types.PageComponentProps) => (
          <PerformancePage {...props} openDatabase={this.openDatabase} />
        ),
      },
    },
    {
      id: PAGES.performance,
      params: { namespace: "", name: "", target: "" },
      components: {
        Page: (props: Common.Types.PageComponentProps) => (
          <PerformancePage {...props} openDatabase={this.openDatabase} />
        ),
      },
    },
    {
      id: PAGES.replicaSets,
      params: LIST_PARAMS,
      components: {
        // Freelens 2 wraps Page in observer, and an observer passed here fails the registration.
        Page: (props: Common.Types.PageComponentProps) => (
          <ReplicaSetsPage {...props} openMetrics={this.openMetrics} />
        ),
      },
    },
  ];

  override clusterPageMenus = [
    {
      id: "mongodb",
      visible: installed,
      title: "MongoDB",
      orderNumber: 9,
      components: {
        Icon: MongoDBIcon,
      },
    },
    ...(
      [
        ["overview", "Overview"],
        ["metrics", "Metrics"],
        ["replicaSets", "Clusters"],
      ] as const
    ).map(([page, title]) => ({
      id: `mongodb-${PAGES[page]}`,
      visible: installed,
      parentId: "mongodb",
      target: { pageId: PAGES[page] },
      title,
      components: {},
    })),
  ];

  override async onActivate(): Promise<void> {
    console.log("[mongodb] renderer activated");
  }
}
