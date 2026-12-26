import { type Common, Renderer } from "@freelensapp/extensions";
import { observer } from "mobx-react";
import type { Colour } from "../common/colours";
import { ClusterGroup, groupCategory } from "../common/group-entity";
import { channels, GROUPS, type Groups, groupNames } from "../common/groups";
import { addToAddMenu, addToClusterMenu, inGroup, type NamedEntity, sortKey } from "./catalog";
import { GroupMark } from "./components/group-mark";
import { GroupBar, ManageLink } from "./group-bar";
import { openGroupDialog } from "./group-dialog";
import { Preferences } from "./preferences";
import { CLUSTERS, clustersByGroup, groups, setSaved, showGroup, shown } from "./state";

class ClusterGroupsIpc extends Renderer.Ipc {}

const PREFERENCES = "/preferences/extension/freelens-addons--cluster-groups";

class OpenableGroup extends ClusterGroup {
  override onRun({ navigate }: Common.Catalog.CatalogEntityActionContext) {
    navigate(`/catalog/${CLUSTERS.group}/${CLUSTERS.kind}`);
    showGroup(this.getName());
  }

  override onContextMenuOpen({
    menuItems,
    navigate,
  }: Common.Catalog.CatalogEntityContextMenuContext) {
    menuItems.push({
      icon: "edit",
      title: "Edit group",
      onClick: () => navigate(`${PREFERENCES}?edit=${encodeURIComponent(this.getName())}`),
    });
  }
}

const members = (group: NamedEntity) =>
  (clustersByGroup.get().find(({ name }) => name === group.getName())?.clusters ?? []).map((each) =>
    each.getName(),
  );

const MembersCell = observer(({ group }: { group: NamedEntity }) => {
  const names = members(group);
  return (
    <span className="ClusterGroups-members" title={names.join(", ")}>
      {names.join(", ")}
    </span>
  );
});

const GroupCell = observer(({ uid }: { uid: string }) => {
  const name = groups.get()[uid];
  return name ? <GroupMark name={name} /> : null;
});

export default class ClusterGroupsRenderer extends Renderer.LensExtension {
  private removeFromMenus: (() => void)[] = [];

  override additionalCategoryColumns = [
    {
      ...CLUSTERS,
      id: "cluster-group",
      // Between the host's Name (0) and Source (10).
      priority: 5,
      titleProps: { title: "Group", "data-testid": "cluster-group-title" },
      renderCell: (entity: NamedEntity) => <GroupCell uid={entity.getId()} />,
      sortCallback: (entity: NamedEntity) => sortKey(groups.get(), entity),
      searchFilter: (entity: NamedEntity) => groups.get()[entity.getId()] ?? [],
    },
  ];

  override customCategoryViews = [
    {
      ...CLUSTERS,
      // Below 50, the host's list, so it is drawn above it.
      priority: 10,
      components: {
        View: () => <GroupBar manage={() => Renderer.Navigation.navigate(PREFERENCES)} />,
      },
    },
    {
      ...GROUPS,
      priority: 10,
      components: {
        View: () => <ManageLink manage={() => Renderer.Navigation.navigate(PREFERENCES)} />,
      },
    },
  ];

  override appPreferences = [
    {
      id: "cluster-groups",
      title: "Cluster Groups",
      components: {
        Hint: () => null,
        Input: () => <Preferences save={(changes, colour) => this.save(changes, colour)} />,
      },
    },
  ];

  private async save(changes: Groups, colour?: Colour): Promise<void> {
    setSaved(await ClusterGroupsIpc.createInstance(this).invoke(channels.set, changes, colour));
  }

  override async onActivate(): Promise<void> {
    const category = Renderer.Catalog.catalogCategories.getForGroupKind(
      CLUSTERS.group,
      CLUSTERS.kind,
    );
    if (!category) return;

    const groupsCategory = groupCategory(OpenableGroup, [
      {
        id: "clusters",
        priority: 10,
        titleProps: { title: "Clusters", "data-testid": "cluster-group-members-title" },
        renderCell: (group) => <MembersCell group={group} />,
        searchFilter: members,
      },
    ]);
    const add = () => Renderer.Navigation.navigate(`${PREFERENCES}?add=1`);

    this.addCatalogFilter(
      (entity) =>
        entity.kind !== CLUSTERS.kind || inGroup(groups.get(), shown.get(), entity.getId()),
    );

    this.removeFromMenus = [
      Renderer.Catalog.catalogCategories.add(groupsCategory),
      addToAddMenu(groupsCategory, add),
      addToAddMenu(category, add),
      addToClusterMenu(category, (entity) =>
        openGroupDialog({
          cluster: entity.getName(),
          current: groups.get()[entity.getId()] ?? "",
          existing: groupNames(groups.get()),
          save: (group) => this.save({ [entity.getId()]: group }),
        }),
      ),
    ];

    try {
      setSaved(await ClusterGroupsIpc.createInstance(this).invoke(channels.load));
    } catch (error) {
      Renderer.Component.Notifications.checkedError(error, "Could not read the groups");
    }
  }

  override onDeactivate(): void {
    for (const remove of this.removeFromMenus) remove();
    this.removeFromMenus = [];
  }
}
