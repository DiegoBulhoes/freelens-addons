import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import { addToCatalogMenu, preferencesPath } from "../src/renderer/add-menu";

it("adds the remote kubeconfig entry to the catalog's add button until it is removed", () => {
  const category = new EventEmitter();
  const navigate = vi.fn();
  const remove = addToCatalogMenu(
    category as unknown as Parameters<typeof addToCatalogMenu>[0],
    navigate,
  );
  const open = () => {
    const menuItems: { title: string; onClick: () => void }[] = [];
    category.emit("catalogAddMenu", { menuItems });
    return menuItems;
  };
  const [item] = open();
  expect(item?.title).toBe("Add remote kubeconfig");
  item?.onClick();
  expect(navigate).toHaveBeenCalledWith(`${preferencesPath}?add=1`);
  remove();
  expect(open()).toEqual([]);
});
