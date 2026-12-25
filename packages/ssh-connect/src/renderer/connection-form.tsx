import { Renderer } from "@freelensapp/extensions";
import { type ReactNode, useId, useState } from "react";
import { catalogName, type SavedProfile, type SshProfile } from "../common/profiles";
import {
  contextAfterDiscovery,
  contextOptions,
  profileLabel,
  sshErrorMessage,
} from "./preferences-state";

const { Button, Checkbox, Input, Select } = Renderer.Component;

function TextField(props: {
  label: string;
  hint: ReactNode;
  value: string;
  placeholder: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const { label, hint, ...input } = props;
  return (
    <div className="SSHConnect-form__field">
      <span id={id}>{label}</span>
      <Input aria-labelledby={id} theme="round-black" {...input} />
      <span className="SSHConnect-hint">{hint}</span>
    </div>
  );
}

export function ConnectionForm(props: {
  entry?: SavedProfile;
  onListContexts: (profile: SshProfile) => Promise<string[]>;
  onConnect: (profile: SshProfile, context: string, name: string) => Promise<void>;
  onSave: (profile: SshProfile, context: string, name: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const { entry } = props;
  const id = useId();
  const [profile, setProfile] = useState<SshProfile>({
    destination: entry?.destination ?? "",
    kubeconfig: entry?.kubeconfig ?? "",
    useAgent: false,
  });
  const [contexts, setContexts] = useState(entry ? [entry.context] : []);
  const [context, setContext] = useState(entry?.context ?? "");
  const [name, setName] = useState(entry?.name ?? "");
  const [busy, setBusy] = useState<"" | "contexts" | "connect" | "save">("");
  const [message, setMessage] = useState("");

  function changeAddress(change: Partial<SshProfile>) {
    setProfile({ ...profile, ...change });
    setContexts([]);
    setContext("");
    setMessage("");
  }

  async function run(step: typeof busy, action: () => Promise<void>) {
    setBusy(step);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(sshErrorMessage(error));
    } finally {
      setBusy("");
    }
  }

  const listContexts = () =>
    run("contexts", async () => {
      const names = await props.onListContexts(profile);
      const selection = contextAfterDiscovery(names, context);
      setContexts(names);
      setContext(selection.context);
      setMessage(selection.message);
    });
  const connect = () => run("connect", () => props.onConnect(profile, context, name));

  return (
    <form
      className="SSHConnect-box"
      data-testid="ssh-connect-form"
      aria-busy={Boolean(busy)}
      onSubmit={(event) => {
        event.preventDefault();
        void (context ? connect() : listContexts());
      }}
    >
      <div className="SSHConnect-form">
        <div className="SSHConnect-section__title">
          {entry ? `Edit ${profileLabel(entry)}` : "New connection"}
        </div>
        <TextField
          label="SSH server"
          hint="An alias from your SSH configuration, or user@host"
          placeholder="user@host"
          value={profile.destination}
          disabled={Boolean(busy)}
          onChange={(destination) => changeAddress({ destination })}
        />
        <TextField
          label="Remote kubeconfig"
          hint="Full path of the file on the server"
          placeholder="/home/user/.kube/config"
          value={profile.kubeconfig}
          disabled={Boolean(busy)}
          onChange={(kubeconfig) => changeAddress({ kubeconfig })}
        />
        <details>
          <summary>Authentication</summary>
          <div className="SSHConnect-drawer">
            <TextField
              label="Identity file"
              hint="Only for this connection attempt, never saved"
              placeholder="From your SSH configuration"
              value={profile.identityFile ?? ""}
              disabled={Boolean(busy)}
              onChange={(identityFile) => setProfile({ ...profile, identityFile })}
            />
            <Checkbox
              label="Use ssh-agent"
              value={profile.useAgent}
              disabled={Boolean(busy)}
              onChange={(useAgent) => setProfile({ ...profile, useAgent })}
            />
          </div>
        </details>
        {contexts.length > 0 && (
          <>
            <div className="SSHConnect-form__field">
              <label htmlFor={`${id}-context`}>Kubernetes context</label>
              <Select
                id={`${id}-context`}
                value={context}
                options={contextOptions(contexts)}
                isDisabled={Boolean(busy)}
                themeName="lens"
                onChange={(option) => option && setContext(option.value)}
              />
            </div>
            <TextField
              label="Name in the catalog"
              hint="Optional"
              placeholder={catalogName(context, profile.destination)}
              value={name}
              disabled={Boolean(busy)}
              onChange={setName}
            />
          </>
        )}
        {message && (
          <div className="SSHConnect-text--critical" role="alert">
            {message}
          </div>
        )}
        <div className="SSHConnect-actions">
          {context && (
            <Button
              type="submit"
              title="Open the selected context in the catalog and save the connection"
              primary
              disabled={Boolean(busy)}
            >
              {busy === "connect" ? "Connecting" : "Connect"}
            </Button>
          )}
          {entry && context && (
            <Button
              type="button"
              title="Save the changes without opening a new session"
              plain
              disabled={Boolean(busy)}
              onClick={() => void run("save", () => props.onSave(profile, context, name))}
            >
              Save
            </Button>
          )}
          <Button
            type={context ? "button" : "submit"}
            title="Read the context names on the SSH server"
            primary={!context}
            plain={Boolean(context)}
            disabled={Boolean(busy) || !profile.destination || !profile.kubeconfig}
            onClick={context ? () => void listContexts() : undefined}
          >
            {busy === "contexts" ? "Reading contexts" : "List contexts"}
          </Button>
          {props.onCancel && (
            <Button
              type="button"
              title="Close the form and discard the changes"
              plain
              disabled={Boolean(busy)}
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
