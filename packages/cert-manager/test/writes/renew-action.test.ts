import { Children, isValidElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renewalVerdict } from "../../src/renderer/api/writes/renewal";
import { renewAction, renewOrThrow } from "../../src/renderer/certificate/renew";
import { certificateNamed } from "../support/fixtures";

const host = vi.hoisted(() => ({
  open: vi.fn(),
  notifications: { error: vi.fn(), ok: vi.fn(), checkedError: vi.fn() },
}));

vi.mock("@freelensapp/extensions", async (original) => {
  const actual = await original<typeof import("../support/freelens-host")>();

  return {
    ...actual,
    Renderer: {
      ...actual.Renderer,
      Component: { ConfirmDialog: { open: host.open }, Notifications: host.notifications },
    },
  };
});

const patch = vi.fn();

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", patch);
});

afterEach(() => vi.unstubAllGlobals());

function textOf(node: ReactNode): string {
  return Children.toArray(node)
    .map((child) =>
      isValidElement<{ children?: ReactNode }>(child)
        ? textOf(child.props.children)
        : String(child),
    )
    .join("");
}

function dialog(): { labelOk: string; message: ReactNode; ok: () => Promise<void> } {
  const request = host.open.mock.lastCall?.[0];

  if (!request) throw new Error("Expected a renewal confirmation");

  return request;
}

it("explains why a Certificate already being issued cannot be renewed again", () => {
  const certificate = certificateNamed("renewal-stalls");
  const action = renewAction(certificate, renewalVerdict(certificate, undefined));

  expect(action.title).toContain("already issuing");
  action.onClick();
  expect(host.notifications.error).toHaveBeenCalledWith(expect.stringContaining("already issuing"));
  expect(host.open).not.toHaveBeenCalled();
  expect(patch).not.toHaveBeenCalled();
});

it("warns about the unusable issuer and requests renewal only after confirmation", async () => {
  const certificate = certificateNamed("web-tls");
  const warning = "Its issuer is not usable (ClusterIssuer demo-ca).";
  patch.mockResolvedValueOnce(new Response(null, { status: 204 }));

  renewAction(certificate, { offer: true, warning }).onClick();

  expect(dialog().labelOk).toBe("Renew");
  expect(textOf(dialog().message)).toContain("Renew web-tls in demo now?");
  expect(textOf(dialog().message)).toContain(warning);
  expect(patch).not.toHaveBeenCalled();

  await dialog().ok();
  expect(patch).toHaveBeenCalledOnce();
  expect(patch).toHaveBeenCalledWith(
    "/api-kube/apis/cert-manager.io/v1/namespaces/demo/certificates/web-tls/status",
    expect.objectContaining({ method: "PATCH" }),
  );
  await vi.waitFor(() => {
    expect(host.notifications.ok).toHaveBeenCalledWith(
      "Renewal requested for web-tls in demo. cert-manager is issuing it.",
    );
  });
});

it("reports the API refusal in the dialog action and in bulk renewal", async () => {
  const certificate = certificateNamed("web-tls");
  patch.mockImplementation(async () =>
    Response.json({ message: "stale version" }, { status: 409 }),
  );

  renewAction(certificate, renewalVerdict(certificate, undefined)).onClick();
  await dialog().ok();
  await vi.waitFor(() => {
    expect(host.notifications.error).toHaveBeenCalledWith(
      "It changed while you were looking at it. Nothing was written. Try again.",
    );
  });

  await expect(renewOrThrow(certificate)).rejects.toThrow(
    "It changed while you were looking at it. Nothing was written. Try again.",
  );
  expect(host.notifications.ok).not.toHaveBeenCalled();
});

it("reports a network failure when the confirmed renewal cannot reach the API", async () => {
  const certificate = certificateNamed("web-tls");
  patch.mockRejectedValueOnce(new Error("offline"));

  renewAction(certificate, renewalVerdict(certificate, undefined)).onClick();
  await dialog().ok();

  await vi.waitFor(() => {
    expect(host.notifications.error).toHaveBeenCalledWith(
      "Could not reach the API server: Error: offline",
    );
  });
  expect(host.notifications.ok).not.toHaveBeenCalled();
});
