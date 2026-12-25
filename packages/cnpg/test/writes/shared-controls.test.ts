import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bulkAction } from "../../src/renderer/components/bulk";
import { CommandsSection } from "../../src/renderer/components/commands-section";
import { notifyDone } from "../../src/renderer/components/confirm";
import { clusterNamed, variantOf } from "../support/fixtures";

const host = vi.hoisted(() => ({
  open: vi.fn<
    (request: { labelOk: string; message: ReactNode; ok: () => Promise<void> }) => void
  >(),
  notifications: {
    error: vi.fn<(message: ReactNode) => void>(),
    ok: vi.fn<(message: ReactNode, options?: { timeout: number }) => void>(),
    checkedError: vi.fn(),
  },
}));

vi.mock("@freelensapp/extensions", async (original) => {
  const actual = await original<typeof import("../support/freelens-host")>();

  return {
    ...actual,
    Renderer: {
      ...actual.Renderer,
      Component: {
        ConfirmDialog: { open: host.open },
        Notifications: host.notifications,
        WithTooltip: ({ children }: { children: ReactNode }) => children,
      },
    },
  };
});

beforeEach(() => vi.resetAllMocks());
afterEach(() => vi.unstubAllGlobals());

interface ControlProps {
  children?: ReactNode;
  onType?: (text: string) => void;
  onClick?: () => void;
}

function controls(node: ReactNode): ControlProps[] {
  return Children.toArray(node).flatMap((child) =>
    isValidElement<ControlProps>(child) ? [child.props, ...controls(child.props.children)] : [],
  );
}

function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      isValidElement<ControlProps>(child) ? textOf(child.props.children) : String(child),
    )
    .join("");
}

const orders = clusterNamed("orders-db");

it("copies the displayed command and reports a denied clipboard write", async () => {
  const denied = new Error("Clipboard permission denied");
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(denied);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const command = "kubectl get cluster orders-db -n databases";
  const rendered = CommandsSection({ commands: [{ label: "Inspect", command }], section: "look" });
  expect(textOf(rendered)).toContain(command);
  const copy = controls(rendered).find(({ onClick }) => onClick)?.onClick;
  expect(copy).toBeTypeOf("function");

  copy?.();
  await vi.waitFor(() => expect(host.notifications.ok).toHaveBeenCalledWith("Inspect copied."));
  copy?.();
  await vi.waitFor(() =>
    expect(host.notifications.checkedError).toHaveBeenCalledWith(denied, "Could not copy inspect"),
  );
  expect(writeText.mock.calls).toEqual([[command], [command]]);
  expect(host.notifications.ok).toHaveBeenCalledOnce();
});

it("skips refused items, requires confirmation, and reports partial failure after continuing", async () => {
  const names = ["orders-db", "read-only", "audit-db", "billing-db"];
  const clusters = names.map((name) =>
    variantOf(orders, (raw) => {
      raw.metadata.name = name;
    }),
  );
  const run = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("internal API details"))
    .mockResolvedValueOnce(undefined);
  const action = bulkAction<(typeof clusters)[number]>({
    label: "Reload",
    done: "Reloaded",
    kind: "cluster",
    tooltip: "Reload configuration",
    nameOf: (cluster) => cluster.getName(),
    refuse: (cluster) => (cluster.getName() === "read-only" ? "Already reloading." : undefined),
    run,
  });

  action.run(clusters);
  const dialog = host.open.mock.lastCall?.[0];
  if (!dialog) throw new Error("Expected a bulk confirmation");
  const message = textOf(dialog.message);
  expect(dialog.labelOk).toBe("Reload 3");
  expect(message).toContain("orders-db, audit-db, billing-db");
  expect(message).toContain("read-only (Already reloading.)");
  await dialog.ok();
  expect(run).not.toHaveBeenCalled();
  expect(host.notifications.error).toHaveBeenCalledWith(expect.stringContaining("was not typed"));
  host.notifications.error.mockClear();

  const field = controls(dialog.message).find(({ onType }) => onType);
  if (!field?.onType) throw new Error("Expected a typed confirmation");
  field.onType(" confirm ");
  await dialog.ok();

  await vi.waitFor(() => expect(host.notifications.error).toHaveBeenCalledOnce());
  expect(run.mock.calls.map(([cluster]) => cluster.getName())).toEqual([
    "orders-db",
    "audit-db",
    "billing-db",
  ]);
  expect(textOf(host.notifications.error.mock.lastCall?.[0])).toContain(
    "Reloaded 2 of 3. Failed: audit-db.",
  );
  expect(textOf(host.notifications.error.mock.lastCall?.[0])).not.toContain("internal API details");
  expect(host.notifications.ok).not.toHaveBeenCalled();
});

it("opens no dialog if every selected cluster is refused", () => {
  const run = vi.fn();
  bulkAction({
    label: "Reload",
    done: "Reloaded",
    kind: "cluster",
    tooltip: "Reload configuration",
    nameOf: (cluster: typeof orders) => cluster.getName(),
    refuse: () => "Already reloading.",
    run,
  }).run([orders]);

  expect(host.notifications.error).toHaveBeenCalledWith(
    "Nothing to reload: orders-db: Already reloading.",
  );
  expect(host.open).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
});

it.each(["restored", "rejected"])("reports the result of an undo (%s)", async (outcome) => {
  const denied = new Error("Undo rejected");
  const run = vi.fn(async () => {
    if (outcome === "rejected") throw denied;
  });
  notifyDone("Schedule suspended.", { run });
  const notice = host.notifications.ok.mock.lastCall;
  expect(notice?.[1]).toEqual({ timeout: 10_000 });
  expect(textOf(notice?.[0])).toBe("Schedule suspended. Undo");
  expect(run).not.toHaveBeenCalled();
  const button = controls(notice?.[0]).find(({ onClick }) => onClick);
  if (!button?.onClick) throw new Error("Expected an undo button");

  button.onClick();
  expect(run).toHaveBeenCalledOnce();
  await vi.waitFor(() => {
    if (outcome === "restored") expect(host.notifications.ok).toHaveBeenLastCalledWith("Undone.");
    else expect(host.notifications.checkedError).toHaveBeenCalledWith(denied, "Could not undo");
  });
});

it("summarizes a long selection and reports a successful bulk write", async () => {
  const clusters = Array.from({ length: 9 }, (_, index) =>
    variantOf(orders, (raw) => {
      raw.metadata.name = `orders-db-${index + 1}`;
    }),
  );
  const run = vi.fn().mockResolvedValue(undefined);
  bulkAction<(typeof clusters)[number]>({
    label: "Reload",
    done: "Reloaded",
    kind: "cluster",
    tooltip: "Reload configuration",
    nameOf: (cluster) => cluster.getName(),
    run,
  }).run(clusters);

  const dialog = host.open.mock.lastCall?.[0];
  if (!dialog) throw new Error("Expected a bulk confirmation");
  expect(textOf(dialog.message)).toContain("orders-db-8 and 1 more");
  expect(textOf(dialog.message)).not.toContain("orders-db-9");
  const field = controls(dialog.message).find(({ onType }) => onType);
  if (!field?.onType) throw new Error("Expected a typed confirmation");
  field.onType("confirm");

  await dialog.ok();

  await vi.waitFor(() => expect(host.notifications.ok).toHaveBeenCalledWith("Reloaded 9 of 9."));
  expect(run.mock.calls.map(([cluster]) => cluster)).toEqual(clusters);
  expect(host.notifications.error).not.toHaveBeenCalled();
});
