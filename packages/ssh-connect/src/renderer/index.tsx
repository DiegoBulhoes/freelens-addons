import { type Common, Renderer } from "@freelensapp/extensions";
import { when } from "mobx";
import { observer } from "mobx-react";
import { Connection, connectionCategory } from "../common/connection-entity";
import { CONNECTIONS, type ConnectionStatus, channels } from "../common/profiles";
import { addToCatalogMenu, preferencesPath } from "./add-menu";
import { SSHConnectStyles } from "./components/styles";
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

const labelColumn = (id: "server" | "context", title: string, priority: number) => ({
  id,
  priority,
  titleProps: { title },
  renderCell: (entity: Entity) => entity.metadata.labels[id] ?? "",
  sortCallback: (entity: Entity) => entity.metadata.labels[id] ?? "",
  searchFilter: (entity: Entity) => entity.metadata.labels[id] ?? "",
});

const columns = [
  labelColumn("server", "SSH server", 10),
  labelColumn("context", "Context", 20),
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
        connect: () =>
          ipc.invoke(
            channels.connect,
            { ...entry, useAgent: false },
            entry.context,
            entry.name,
          ) as Promise<ConnectionStatus>,
        listed: () => when(() => Boolean(catalogEntities.getById(clusterId)), { timeout: 15_000 }),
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
    if (clusters) this.disposers.push(addToCatalogMenu(clusters, navigate));
  }

  override onDeactivate(): void {
    for (const dispose of this.disposers) dispose();
    this.disposers = [];
  }
}
