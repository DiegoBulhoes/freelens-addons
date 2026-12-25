import { observer } from "mobx-react";
import { COLOURS } from "../../common/colours";
import { groupColour } from "../state";

/** A group's name after its colour. */
export const GroupMark = observer(({ name }: { name: string }) => (
  <span className="ClusterGroups-mark">
    <span className="ClusterGroups-dot" style={{ background: COLOURS[groupColour(name)] }} />
    {name}
  </span>
));
