import { Renderer } from "@freelensapp/extensions";
import { useEffect, useState } from "react";
import {
  type ConnectionStatus,
  channels,
  readProfile,
  type SavedProfile,
  type SshProfile,
  savedProfile,
} from "../common/profiles";
import { HiddenContext } from "./components/hidden-context";
import { SSHConnectStyles } from "./components/styles";
import { ConnectionForm } from "./connection-form";
import {
  disconnected,
  phases,
  profileKey,
  profileLabel,
  readStatuses,
  sshErrorMessage,
  withProfile,
} from "./preferences-state";

const { Button, Icon } = Renderer.Component;

function SavedConnection(props: {
  entry: SavedProfile;
  status: ConnectionStatus;
  busy: boolean;
  onConnect: () => void;
  onDisconnect: () => void;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const { entry, status, busy } = props;
  const { label, tone } = phases[status.phase];
  const active = status.phase === "connected";
  return (
    <li className={`SSHConnect-row SSHConnect-row--${tone}`}>
      <span className="SSHConnect-row__main">
        <span className="SSHConnect-row__name">
          <b>{profileLabel(entry)}</b>
          <span className={`SSHConnect-status SSHConnect-status--${tone} SSHConnect-hint`}>
            {label}
          </span>
        </span>
        <span className="SSHConnect-row__reason">
          <HiddenContext context={entry.context} /> · {entry.destination}:{entry.kubeconfig}
        </span>
        {status.message && (
          <span className={`SSHConnect-hint SSHConnect-text--${active ? "warning" : "critical"}`}>
            {status.message}
          </span>
        )}
      </span>
      <span className="SSHConnect-row__actions">
        <Button
          type="button"
          title={
            active
              ? "Close the session; the cluster stays in the catalog"
              : "Open this context in the catalog"
          }
          primary={!active}
          plain={active}
          disabled={busy || status.phase === "connecting"}
          onClick={active ? props.onDisconnect : props.onConnect}
        >
          {active ? "Disconnect" : "Connect"}
        </Button>
        <button
          type="button"
          aria-label="Edit"
          title="Change the name or address"
          className="SSHConnect-icon-button"
          disabled={busy}
          onClick={props.onEdit}
        >
          <Icon small material="edit" />
        </button>
        <button
          type="button"
          aria-label="Remove"
          title="Close the session and remove this saved connection"
          className="SSHConnect-icon-button"
          disabled={busy}
          onClick={props.onRemove}
        >
          <Icon small material="delete" />
        </button>
      </span>
    </li>
  );
}

export function Preferences({ ipc }: { ipc: Renderer.Ipc }) {
  const [saved, setSaved] = useState<SavedProfile[]>();
  const [statuses, setStatuses] = useState<Record<string, ConnectionStatus>>({});
  const [editing, setEditing] = useState<SavedProfile>();
  const [adding, setAdding] = useState(() =>
    new URLSearchParams(window.location.search).has("add"),
  );
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    ipc.invoke(channels.load).then(
      (profiles) => {
        const entries = profiles as SavedProfile[];
        const edited = new URLSearchParams(window.location.search).get("edit");
        setSaved(entries);
        setEditing(entries.find((entry) => profileKey(entry) === edited));
      },
      (error) => setMessage(sshErrorMessage(error)),
    );
  }, [ipc]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: busy reads the status again as an action starts and ends.
  useEffect(() => {
    if (!saved) return;
    const scope = new AbortController();
    async function refresh(entries: SavedProfile[]) {
      const next = await readStatuses(
        entries,
        scope.signal,
        (entry) => ipc.invoke(channels.status, entry, entry.context) as Promise<ConnectionStatus>,
      );
      if (next) setStatuses(next);
    }
    void refresh(saved);
    const interval = window.setInterval(() => void refresh(saved), 1500);
    return () => {
      scope.abort();
      window.clearInterval(interval);
    };
  }, [ipc, saved, busy]);

  if (!saved) return <div role="status">{message || "Reading the saved connections"}</div>;
  const entries = saved;

  function closeForm() {
    setEditing(undefined);
    setAdding(false);
  }

  async function run(action: () => Promise<unknown>) {
    setBusy(true);
    setMessage("");
    try {
      await action();
    } catch (error) {
      setMessage(sshErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  async function save(next: SavedProfile[]) {
    await ipc.invoke(channels.save, next);
    setSaved(next);
  }

  const connect = (entry: SavedProfile, profile: SshProfile) =>
    ipc.invoke(channels.connect, profile, entry.context, entry.name) as Promise<ConnectionStatus>;
  const disconnect = (entry: SavedProfile) => ipc.invoke(channels.disconnect, entry, entry.context);

  async function submit(open: boolean, profile: SshProfile, context: string, name: string) {
    const entry = savedProfile(profile, context, name);
    const key = profileKey(entry);
    if (open || statuses[key]?.phase === "connected") {
      const status = await connect(entry, readProfile(profile));
      if (status.phase !== "connected") {
        throw new Error(status.message ?? "Could not connect to the cluster.");
      }
    }
    await save(withProfile(entries, entry, editing && profileKey(editing)));
    if (editing && profileKey(editing) !== key) await disconnect(editing);
    closeForm();
  }

  const showForm = adding || Boolean(editing) || !entries.length;

  return (
    <div className="SSHConnect SSHConnect-form">
      <SSHConnectStyles />
      {entries.length > 0 && (
        <section className="SSHConnect-section">
          <div className="SSHConnect-section__bar">
            <div className="SSHConnect-section__title">Saved connections</div>
            {!showForm && (
              <Button
                type="button"
                title="Connect another remote kubeconfig"
                plain
                onClick={() => setAdding(true)}
              >
                Add connection
              </Button>
            )}
          </div>
          <ul className="SSHConnect-list">
            {entries.map((entry) => (
              <SavedConnection
                key={profileKey(entry)}
                entry={entry}
                status={statuses[profileKey(entry)] ?? disconnected}
                busy={busy}
                onConnect={() => void run(() => connect(entry, { ...entry, useAgent: false }))}
                onDisconnect={() => void run(() => disconnect(entry))}
                onEdit={() => {
                  setAdding(false);
                  setEditing(entry);
                }}
                onRemove={() =>
                  void run(async () => {
                    await disconnect(entry);
                    await save(entries.filter((item) => item !== entry));
                    if (editing === entry) closeForm();
                  })
                }
              />
            ))}
          </ul>
        </section>
      )}
      {message && (
        <div className="SSHConnect-text--critical" role="alert">
          {message}
        </div>
      )}
      {showForm && (
        <ConnectionForm
          key={editing ? profileKey(editing) : "new"}
          entry={editing}
          onListContexts={(profile) => ipc.invoke(channels.contexts, profile) as Promise<string[]>}
          onConnect={(...values) => submit(true, ...values)}
          onSave={(...values) => submit(false, ...values)}
          onCancel={entries.length ? closeForm : undefined}
        />
      )}
    </div>
  );
}
