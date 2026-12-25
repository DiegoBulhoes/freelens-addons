import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

import { restore } from "../../../../build/e2e/writes";

const path = "/apis/postgresql.cnpg.io/v1/namespaces/databases/clusters/orders-db";

function missing(method: "PATCH" | "DELETE" | "POST", body?: object) {
  return restore(
    {
      evaluate: async <T>(expression: string) =>
        runInNewContext(expression, {
          fetch: async (url: string, init: RequestInit) => {
            expect(url).toBe(`/api-kube${path}`);
            expect(init.method).toBe(method);

            return new Response("orders-db was not found", { status: 404 });
          },
        }) as Promise<T>,
    },
    1,
    method,
    path,
    body,
  );
}

it("fails a restoration PATCH when its object has vanished", async () => {
  await expect(missing("PATCH", { spec: { instances: 3 } })).rejects.toThrow(
    `PATCH ${path}: 404 orders-db was not found`,
  );
});

it("still accepts a cleanup DELETE when the object is already gone", async () => {
  await expect(missing("DELETE")).resolves.toBeUndefined();
});

it("still rejects a restoration POST that returns 404", async () => {
  await expect(missing("POST", { metadata: { name: "orders-db" } })).rejects.toThrow(
    `POST ${path}: 404 orders-db was not found`,
  );
});
