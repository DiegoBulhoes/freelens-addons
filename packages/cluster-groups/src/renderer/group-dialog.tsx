import { Renderer } from "@freelensapp/extensions";
import { useId, useState } from "react";
import { MAX_NAME } from "../common/groups";
import { GroupMark } from "./components/group-mark";
import { ClusterGroupsStyles } from "./components/styles";

const { ConfirmDialog, Icon, Input, Notifications } = Renderer.Component;

function GroupField(props: {
  cluster: string;
  current: string;
  existing: string[];
  onChange: (group: string) => void;
}) {
  const id = useId();
  const [group, setGroup] = useState(props.current);

  function change(next: string) {
    setGroup(next);
    props.onChange(next);
  }

  return (
    <div className="ClusterGroups-form__field">
      <span id={id}>
        Which group is <b>{props.cluster}</b> in?
      </span>
      <Input
        aria-labelledby={id}
        theme="round-black"
        autoFocus
        maxLength={MAX_NAME}
        placeholder="Production"
        value={group}
        onChange={change}
      />
      {props.existing.length > 0 && (
        <div className="ClusterGroups-chips">
          {props.existing.map((name) => (
            <button
              key={name}
              type="button"
              className="ClusterGroups-button"
              aria-pressed={name === group}
              title={`Uses the group ${name}`}
              onClick={() => change(name)}
            >
              <GroupMark name={name} />
            </button>
          ))}
        </div>
      )}
      <span>Leave it empty to take the cluster out of its group.</span>
    </div>
  );
}

export function openGroupDialog(options: {
  cluster: string;
  current: string;
  existing: string[];
  save: (group: string) => Promise<void>;
}): void {
  let group = options.current;

  ConfirmDialog.open({
    labelOk: "Save",
    // The host's own icon is a red warning, and its OK button takes the focus from the field.
    icon: <Icon material="folder" big style={{ color: "var(--colorInfo)" }} />,
    okButtonProps: { primary: true, autoFocus: false },
    message: (
      <div className="ClusterGroups ClusterGroups-dialog">
        <ClusterGroupsStyles />
        <div className="ClusterGroups-form">
          <GroupField
            cluster={options.cluster}
            current={options.current}
            existing={options.existing}
            onChange={(next) => {
              group = next;
            }}
          />
        </div>
      </div>
    ),
    ok: () => {
      void options
        .save(group)
        .catch((error: unknown) => Notifications.checkedError(error, "Could not save the group"));
    },
  });
}
