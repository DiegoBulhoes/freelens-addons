import { afterEach, expect, it, vi } from "vitest";
import { renewCertificate } from "../../src/renderer/api/writes/actions";
import { certificateNamed } from "../support/fixtures";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("patches the certificate status with the observed version and manual trigger", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-01-01T12:00:00Z"));
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  vi.stubGlobal("fetch", fetch);
  const certificate = certificateNamed("web-tls");
  expect(await renewCertificate(certificate)).toEqual({ ok: true });
  expect(fetch).toHaveBeenCalledOnce();
  const [url, request] = fetch.mock.calls[0] ?? [];
  expect(url).toBe("/api-kube/apis/cert-manager.io/v1/namespaces/demo/certificates/web-tls/status");
  expect(request.method).toBe("PATCH");
  expect(request.headers).toEqual({ "Content-Type": "application/merge-patch+json" });
  expect(JSON.parse(request.body)).toMatchObject({
    metadata: { resourceVersion: certificate.metadata.resourceVersion },
    status: {
      conditions: expect.arrayContaining([
        expect.objectContaining({
          type: "Issuing",
          status: "True",
          lastTransitionTime: "2026-01-01T12:00:00Z",
        }),
      ]),
    },
  });
});

it("reports the API refusal and handles an unreadable response body", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({ message: "boom" }) })
    .mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new Error("invalid JSON");
      },
    });
  vi.stubGlobal("fetch", fetch);
  const certificate = certificateNamed("web-tls");
  expect(await renewCertificate(certificate)).toEqual({
    ok: false,
    message: "The API server refused (500): boom",
  });
  expect(await renewCertificate(certificate)).toEqual({
    ok: false,
    message: "The API server refused (502).",
  });
});

it("propagates a network failure", async () => {
  const failure = new Error("network unavailable");
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));
  await expect(renewCertificate(certificateNamed("web-tls"))).rejects.toBe(failure);
});
