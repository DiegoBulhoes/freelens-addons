import { Renderer } from "@freelensapp/extensions";
import { observer } from "mobx-react";
import { useState } from "react";
import { COLOURS, type Colour } from "../common/colours";
import { type Groups, groupChanges, groupNames } from "../common/groups";
import { GroupMark } from "./components/group-mark";
import { ClusterGroupsStyles } from "./components/styles";
import { GroupForm } from "./group-form";
import { clusters, clustersByGroup, groupColour, groups, saved } from "./state";

const { Button, ConfirmDialog, Icon, Notifications } = Renderer.Component;

function members(name: string): string {
  const listed = clustersByGroup.get().find((each) => each.name === name)?.clusters ?? [];
  const missing =
    Object.values(groups.get()).filter((each) => each === name).length - listed.length;
  const names = listed.map((each) => each.getName());
  return [...names, ...(missing ? [`${missing} not in the catalog now`] : [])].join(", ");
}

export const Preferences = observer(
  ({ save }: { save: (changes: Groups, colour?: Colour) => Promise<void> }) => {
    const [editing, setEditing] = useState(
      () => new URLSearchParams(window.location.search).get("edit") ?? undefined,
    );
    const [adding, setAdding] = useState(() =>
      new URLSearchParams(window.location.search).has("add"),
    );
    const current = saved.get();
    const names = groupNames(current.groups);

    function closeForm() {
      setEditing(undefined);
      setAdding(false);
    }

    const remove = (name: string) =>
      ConfirmDialog.open({
        labelOk: "Remove",
        message: (
          <div>
            Remove the group <b>{name}</b>? Its clusters stay in the catalog, in no group.
          </div>
        ),
        ok: () => {
          closeForm();
          void save(groupChanges(groups.get(), name, "", new Set(), [])).catch((error: unknown) =>
            Notifications.checkedError(error, "Could not remove the group"),
          );
        },
      });

    const showForm = adding || editing !== undefined || !names.length;

    return (
      <div className="ClusterGroups ClusterGroups-form">
        <ClusterGroupsStyles />
        {names.length > 0 && (
          <section className="ClusterGroups-section">
            <div className="ClusterGroups-section__bar">
              <div className="ClusterGroups-section__title">Groups</div>
              {!showForm && (
                <Button
                  type="button"
                  title="Create a group and choose its clusters"
                  plain
                  onClick={() => setAdding(true)}
                >
                  Add group
                </Button>
              )}
            </div>
            <ul className="ClusterGroups-list">
              {names.map((name) => {
                const count = Object.values(current.groups).filter((each) => each === name).length;
                return (
                  <li
                    key={name}
                    className="ClusterGroups-row"
                    data-group={name}
                    style={{ borderLeftColor: COLOURS[groupColour(name)] }}
                  >
                    <span className="ClusterGroups-row__main">
                      <span className="ClusterGroups-row__name">
                        <b>
                          <GroupMark name={name} />
                        </b>
                        <span className="ClusterGroups-hint">
                          {count === 1 ? "1 cluster" : `${count} clusters`}
                        </span>
                      </span>
                      <span className="ClusterGroups-row__reason" title={members(name)}>
                        {members(name)}
                      </span>
                    </span>
                    <span className="ClusterGroups-row__actions">
                      <button
                        type="button"
                        aria-label="Edit"
                        title="Change the name or the clusters"
                        className="ClusterGroups-icon-button"
                        onClick={() => {
                          setAdding(false);
                          setEditing(name);
                        }}
                      >
                        <Icon small material="edit" />
                      </button>
                      <button
                        type="button"
                        aria-label="Remove"
                        title="Remove the group and keep its clusters"
                        className="ClusterGroups-icon-button"
                        onClick={() => remove(name)}
                      >
                        <Icon small material="delete" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {showForm && (
          <GroupForm
            key={`${editing ?? ""}/${names.length}`}
            edited={editing}
            saved={current}
            clusters={clusters.get()}
            onSave={async (changes, colour) => {
              await save(changes, colour);
              closeForm();
            }}
            onCancel={names.length ? closeForm : undefined}
          />
        )}
      </div>
    );
  },
);
