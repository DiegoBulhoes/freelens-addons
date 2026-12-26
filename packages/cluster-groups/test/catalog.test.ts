import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import {
  addToAddMenu,
  addToClusterMenu,
  byGroup,
  inGroup,
  shownGroup,
  sortKey,
} from "../src/renderer/catalog";

const cluster = (id: string, name = id) => ({ getId: () => id, getName: () => name });

it("sorts by group whatever its case, then by name, with the clusters in no group last", () => {
  const groups = { a: "Staging", b: "prod", c: "Prod" };
  const clusters = [cluster("d"), cluster("a"), cluster("c", "two"), cluster("b", "one")];
  const keys = clusters.map((each) => ({ id: each.getId(), key: sortKey(groups, each).join(" ") }));
  keys.sort((x, y) => x.key.localeCompare(y.key));
  expect(keys.map(({ id }) => id)).toEqual(["b", "c", "a", "d"]);
});

it("lists each group with its clusters, those in no group last", () => {
  const groups = { a: "Staging", b: "Prod", c: "Prod", gone: "Old" };
  const listed = byGroup(groups, [cluster("d"), cluster("a"), cluster("c"), cluster("b")]);
  expect(
    listed.map(({ name, clusters }) => [name, clusters.map((each) => each.getName())]),
  ).toEqual([
    ["Old", []],
    ["Prod", ["b", "c"]],
    ["Staging", ["a"]],
    ["", ["d"]],
  ]);
  expect(byGroup({}, [])).toEqual([]);
});

it("narrows to a group while it exists, though none of its clusters is listed", () => {
  const listed = byGroup({ a: "Prod", away: "Remote" }, [cluster("a"), cluster("b")]);
  expect(shownGroup("Prod", listed)).toBe("Prod");
  expect(shownGroup("Remote", listed)).toBe("Remote");
  expect(shownGroup("", listed)).toBe("");
  expect(shownGroup("Old", listed)).toBeUndefined();
  expect(shownGroup(undefined, listed)).toBeUndefined();
});

it("tells the clusters of a group from the others", () => {
  const of = (group: string | undefined) =>
    ["a", "b", "c"].filter((id) => inGroup({ a: "Prod", b: "Staging" }, group, id));
  expect(of("Prod")).toEqual(["a"]);
  expect(of("")).toEqual(["c"]);
  expect(of(undefined)).toEqual(["a", "b", "c"]);
});

it("adds Set group to a cluster's menu until it is removed", () => {
  const category = new EventEmitter();
  const open = vi.fn();
  const remove = addToClusterMenu(
    category as unknown as Parameters<typeof addToClusterMenu>[0],
    open,
  );
  const entity = cluster("a");
  const menu = () => {
    const menuItems: { title: string; onClick: () => void }[] = [];
    category.emit("contextMenuOpen", entity, { menuItems });
    return menuItems;
  };
  const [item] = menu();
  expect(item?.title).toBe("Set group");
  item?.onClick();
  expect(open).toHaveBeenCalledWith(entity);
  remove();
  expect(menu()).toEqual([]);
});

it("offers a new group in the catalog's add button until it is removed", () => {
  const category = new EventEmitter();
  const add = vi.fn();
  const remove = addToAddMenu(category as unknown as Parameters<typeof addToAddMenu>[0], add);
  const open = () => {
    const menuItems: { title: string; onClick: () => void }[] = [];
    category.emit("catalogAddMenu", { menuItems });
    return menuItems;
  };
  const [item] = open();
  expect(item?.title).toBe("Add cluster group");
  item?.onClick();
  expect(add).toHaveBeenCalledOnce();
  remove();
  expect(open()).toEqual([]);
});
