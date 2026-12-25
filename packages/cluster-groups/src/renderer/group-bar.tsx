import { observer } from "mobx-react";
import { useEffect } from "react";
import { NO_GROUP } from "./catalog";
import { FilterChips } from "./components/filter-chips";
import { GroupMark } from "./components/group-mark";
import { ClusterGroupsStyles } from "./components/styles";
import { clustersByGroup, showGroup, shown } from "./state";

const ManageButton = ({ manage }: { manage: () => void }) => (
  <button
    type="button"
    className="ClusterGroups-link"
    title="Create, change or remove groups"
    onClick={manage}
  >
    Manage groups
  </button>
);

export const ManageLink = ({ manage }: { manage: () => void }) => (
  <div className="ClusterGroups ClusterGroups-bar ClusterGroups-section__bar">
    <ClusterGroupsStyles />
    <ManageButton manage={manage} />
  </div>
);

export const GroupBar = observer(({ manage }: { manage: () => void }) => {
  // The filter acts on the whole catalog, so it ends with the only place that shows it.
  useEffect(() => () => showGroup(undefined), []);

  const listed = clustersByGroup.get();
  const each = <Value,>(value: (name: string, count: number) => Value) =>
    Object.fromEntries(listed.map(({ name, clusters }) => [name, value(name, clusters.length)]));

  return (
    <div className="ClusterGroups ClusterGroups-bar ClusterGroups-section__bar">
      <ClusterGroupsStyles />
      {listed.some(({ name }) => name) && (
        <FilterChips
          section="cluster-groups"
          filters={listed.map(({ name }) => name)}
          labels={each((name) => (name ? <GroupMark name={name} /> : NO_GROUP))}
          titles={each((name) =>
            name ? `Shows only the clusters in ${name}` : "Shows only the clusters in no group",
          )}
          counts={each((_name, count) => count)}
          current={shown.get()}
          onChange={showGroup}
        />
      )}
      <ManageButton manage={manage} />
    </div>
  );
});
