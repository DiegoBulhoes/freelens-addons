import { Renderer } from "@freelensapp/extensions";
import { useId, useState } from "react";
import { COLOURS, type Colour, colourNames, colourOf, freeColour } from "../common/colours";
import {
  type Groups,
  groupChanges,
  groupNames,
  MAX_NAME,
  matchingName,
  readGroupName,
  type Saved,
} from "../common/groups";
import type { NamedEntity } from "./catalog";

const { Button, Checkbox, Input } = Renderer.Component;

export function GroupForm(props: {
  /** The group to change; undefined creates one. */
  edited?: string;
  saved: Saved;
  clusters: NamedEntity[];
  onSave: (changes: Groups, colour?: Colour) => Promise<void>;
  onCancel?: () => void;
}) {
  const { edited, clusters } = props;
  const { groups, colours } = props.saved;
  const id = useId();
  const [name, setName] = useState(edited ?? "");
  const [colour, setColour] = useState(() =>
    edited === undefined ? freeColour(colours, groupNames(groups)) : colourOf(colours, edited),
  );
  const [search, setSearch] = useState("");
  const [selected, setSelected] = useState<ReadonlySet<string>>(
    () => new Set(Object.keys(groups).filter((uid) => groups[uid] === edited)),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const sorted = [...clusters].sort((a, b) => a.getName().localeCompare(b.getName()));
  const found = sorted.filter((each) =>
    each.getName().toLowerCase().includes(search.trim().toLowerCase()),
  );
  const foundIds = found.map((each) => each.getId());
  const typed = name.trim();
  const joins = matchingName(groups, typed);
  const joinsOther = joins !== edited && Object.values(groups).includes(joins);

  function toggle(uids: string[], on: boolean) {
    const next = new Set(selected);
    for (const uid of uids) on ? next.add(uid) : next.delete(uid);
    setSelected(next);
  }

  async function save() {
    setBusy(true);
    setMessage("");
    try {
      const listed = clusters.map((each) => each.getId());
      const changes = groupChanges(groups, edited, readGroupName(name), selected, listed);
      await props.onSave(changes, joinsOther ? undefined : colour);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }

  return (
    <form
      className="ClusterGroups-box"
      data-testid="cluster-groups-form"
      aria-busy={busy}
      onSubmit={(event) => {
        event.preventDefault();
        if (typed && selected.size) void save();
      }}
    >
      <div className="ClusterGroups-form">
        <div className="ClusterGroups-section__title">
          {edited === undefined ? "New group" : `Edit ${edited}`}
        </div>
        <div className="ClusterGroups-form__field">
          <span id={`${id}-name`}>Name</span>
          <Input
            aria-labelledby={`${id}-name`}
            theme="round-black"
            maxLength={MAX_NAME}
            placeholder="Production"
            value={name}
            disabled={busy}
            onChange={setName}
          />
          {joinsOther && (
            <span className="ClusterGroups-hint">
              {joins} already exists. The clusters you select join it.
            </span>
          )}
        </div>
        {!joinsOther && (
          <div className="ClusterGroups-form__field">
            <span id={`${id}-colour`}>Color</span>
            {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be the row of swatches. */}
            <div className="ClusterGroups-swatches" role="group" aria-labelledby={`${id}-colour`}>
              {colourNames.map((each) => (
                <button
                  key={each}
                  type="button"
                  className="ClusterGroups-swatch"
                  aria-label={each}
                  aria-pressed={each === colour}
                  title={`Marks the group in ${each}`}
                  disabled={busy}
                  style={{ backgroundColor: COLOURS[each] }}
                  onClick={() => setColour(each)}
                />
              ))}
            </div>
          </div>
        )}
        <div className="ClusterGroups-form__field">
          <span id={`${id}-clusters`}>Clusters, {selected.size} selected</span>
          <Input
            aria-label="Find a cluster"
            theme="round-black"
            placeholder="Find a cluster"
            value={search}
            onChange={setSearch}
          />
          {found.length > 0 ? (
            <>
              <Checkbox
                label={search.trim() ? "Select all found" : "Select all"}
                value={foundIds.every((uid) => selected.has(uid))}
                disabled={busy}
                onChange={(on: boolean) => toggle(foundIds, on)}
              />
              {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be the scrolling grid. */}
              <div
                className="ClusterGroups-choices"
                role="group"
                aria-labelledby={`${id}-clusters`}
              >
                {found.map((cluster) => {
                  const uid = cluster.getId();
                  const current = groups[uid];
                  return (
                    <Checkbox
                      key={uid}
                      label={
                        <>
                          {cluster.getName()}
                          {current && current !== edited && (
                            <span className="ClusterGroups-hint"> now in {current}</span>
                          )}
                        </>
                      }
                      value={selected.has(uid)}
                      disabled={busy}
                      onChange={(on: boolean) => toggle([uid], on)}
                    />
                  );
                })}
              </div>
            </>
          ) : (
            <span className="ClusterGroups-hint">No cluster found</span>
          )}
        </div>
        {message && (
          <div className="ClusterGroups-text--critical" role="alert">
            {message}
          </div>
        )}
        <div className="ClusterGroups-actions">
          <Button
            type="submit"
            title="Put the selected clusters in this group"
            primary
            disabled={busy || !typed || !selected.size}
          >
            Save
          </Button>
          {props.onCancel && (
            <Button
              type="button"
              title="Close the form and discard the changes"
              plain
              disabled={busy}
              onClick={props.onCancel}
            >
              Cancel
            </Button>
          )}
        </div>
      </div>
    </form>
  );
}
