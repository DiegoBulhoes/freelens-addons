import { createRequire } from "node:module";
import { resolve } from "node:path";
import { act, type ReactNode } from "react";
import { vi } from "vitest";

const require = createRequire(resolve("packages/cnpg/package.json"));
const host = createRequire(require.resolve("@freelensapp/extensions/package.json"));
const select = createRequire(host.resolve("react-select"));
const { createRoot } = select("react-dom/client") as {
  createRoot(container: HTMLElement): {
    render(node: ReactNode): void;
    unmount(): void;
  };
};

export function mount() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("main");
  document.body.append(container);
  const root = createRoot(container);
  return {
    container,
    render(node: ReactNode) {
      act(() => root.render(node));
    },
    close() {
      act(() => root.unmount());
      container.remove();
    },
  };
}
