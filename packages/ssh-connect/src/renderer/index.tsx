import { type Common, Renderer } from "@freelensapp/extensions";
import { when } from "mobx";
import { observer } from "mobx-react";
import { Connection, connectionCategory } from "../common/connection-entity";
import { CONNECTIONS, type ConnectionStatus, channels, shortContext } from "../common/profiles";
import { addToCatalogMenu, preferencesPath } from "./add-menu";
import { HiddenContext } from "./components/hidden-context";
import { SSHConnectStyles } from "./components/styles";
import { isOffline, openOfflineClusters } from "./offline-clusters";
import { openConnection } from "./open-connection";
import { Preferences } from "./preferences";
import { phases, profileKey, sshErrorMessage } from "./preferences-state";

class SshConnectIpc extends Renderer.Ipc {}

const { catalogCategories, catalogEntities } = Renderer.Catalog;

type Entity = Common.Catalog.CatalogEntity;

const State = observer(({ connection }: { connection: Entity }) => {
  const { phase, message } = connection.status as ConnectionStatus;
  const { label, tone } = phases[phase];
  return (
    <span
      className={`SSHConnect SSHConnect-status SSHConnect-status--${tone}`}
      title={message ?? label}
    >
      {label}
    </span>
  );
});

const server = (entity: Entity) => entity.metadata.labels.server ?? "";
const context = (entity: Entity) => (entity as Connection).spec.entry.context;

const columns = [
  {
    id: "server",
    priority: 10,
    titleProps: { title: "SSH server" },
    renderCell: server,
    sortCallback: server,
    searchFilter: server,
  },
  {
    id: "context",
    priority: 20,
    titleProps: { title: "Context" },
    renderCell: (entity: Entity) => <HiddenContext context={context(entity)} />,
    sortCallback: (entity: Entity) => shortContext(context(entity)),
  },
  {
    id: "state",
    priority: 30,
    titleProps: { title: "State", "data-testid": "ssh-connect-state-title" },
    renderCell: (entity: Entity) => <State connection={entity} />,
    sortCallback: (entity: Entity) => entity.status.phase,
  },
];

function openableConnection(ipc: Renderer.Ipc): typeof Connection {
  return class extends Connection {
    override onRun({ navigate }: Common.Catalog.CatalogEntityActionContext) {
      const { entry, clusterId } = this.spec;
      return openConnection({
        phase: this.status.phase,
        // The list of clusters shows nothing of an attempt, which may take as long as its timeout.
        connecting: () =>
          Renderer.Component.Notifications.shortInfo(`${this.getName()}: connecting over SSH`),
        connect: () =>
          ipc.invoke(
            channels.connect,
            { ...entry, useAgent: false },
            entry.context,
            entry.name,
          ) as Promise<ConnectionStatus>,
        listed: () =>
          when(
            () => {
              const cluster = catalogEntities.getById(clusterId);
              return Boolean(cluster && !isOffline(cluster));
            },
            { timeout: 15_000 },
          ),
        open: () => navigate(`/cluster/${clusterId}`),
        fail: (message) =>
          Renderer.Component.Notifications.error(
            `${this.getName()}: ${sshErrorMessage(new Error(message))}`,
          ),
      });
    }

    override onContextMenuOpen({
      menuItems,
      navigate,
    }: Common.Catalog.CatalogEntityContextMenuContext) {
      // The catalog's items are MobX proxies, which IPC cannot copy.
      const entry = { ...this.spec.entry };
      if (this.status.phase === "connected") {
        menuItems.push({
          icon: "link_off",
          title: "Disconnect",
          onClick: () => ipc.invoke(channels.disconnect, entry, entry.context),
        });
      }
      menuItems.push({
        icon: "edit",
        title: "Edit connection",
        onClick: () => navigate(`${preferencesPath}?edit=${encodeURIComponent(profileKey(entry))}`),
      });
    }
  };
}

const ManageLink = () => (
  <div className="SSHConnect SSHConnect-bar">
    <SSHConnectStyles />
    <button
      type="button"
      className="SSHConnect-link"
      title="Add, change or remove connections"
      onClick={() => Renderer.Navigation.navigate(preferencesPath)}
    >
      Manage connections
    </button>
  </div>
);

export default class SshConnectRenderer extends Renderer.LensExtension {
  private disposers: (() => void)[] = [];

  override appPreferences = [
    {
      id: "ssh-connect",
      title: "SSH Connect",
      components: {
        Hint: () => null,
        Input: () => <Preferences ipc={SshConnectIpc.createInstance(this)} />,
      },
    },
  ];

  override customCategoryViews = [
    {
      ...CONNECTIONS,
      // Below 50, the host's list, so it is drawn above it.
      priority: 10,
      components: { View: () => <ManageLink /> },
    },
  ];

  override async onActivate(): Promise<void> {
    const { navigate } = Renderer.Navigation;
    const connections = connectionCategory(
      openableConnection(SshConnectIpc.createInstance(this)),
      columns,
    );
    this.disposers = [catalogCategories.add(connections), addToCatalogMenu(connections, navigate)];
    const clusters = catalogCategories.getForGroupKind("entity.k8slens.dev", "KubernetesCluster");
    if (!clusters) return;
    this.disposers.push(
      addToCatalogMenu(clusters, navigate),
      ...openOfflineClusters({
        registry: catalogEntities,
        clusters,
        navigate,
        path: () => window.location.pathname,
      }),
    );
  }

  override onDeactivate(): void {
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
  }
}
