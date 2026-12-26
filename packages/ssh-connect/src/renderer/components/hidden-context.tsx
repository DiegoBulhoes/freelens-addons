import { Renderer } from "@freelensapp/extensions";
import { useState } from "react";
import { shortContext } from "../../common/profiles";

const { Icon } = Renderer.Component;

/** Hidden until asked for, and again once the screen is left. */
export function HiddenContext({ context }: { context: string }) {
  const [shown, setShown] = useState(false);
  const action = shown ? "Hide the context" : "Show the context";
  return (
    <span className="SSHConnect SSHConnect-hidden">
      <span title={shown ? context : undefined}>{shown ? shortContext(context) : "••••••••"}</span>
      <button
        type="button"
        className="SSHConnect-icon-button"
        aria-label={action}
        aria-pressed={shown}
        title={action}
        onClick={(event) => {
          // The catalog opens the connection on a click anywhere in its row.
          event.stopPropagation();
          setShown(!shown);
        }}
      >
        <Icon small material={shown ? "visibility_off" : "visibility"} />
      </button>
    </span>
  );
}
