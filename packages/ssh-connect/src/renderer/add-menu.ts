import type { Renderer } from "@freelensapp/extensions";

type Category = NonNullable<ReturnType<typeof Renderer.Catalog.catalogCategories.getForGroupKind>>;

export const preferencesPath = "/preferences/extension/freelens-addons--ssh-connect";

export function addToCatalogMenu(category: Category, navigate: (path: string) => void) {
  const addItem: Parameters<typeof category.on<"catalogAddMenu">>[1] = ({ menuItems }) => {
    menuItems.push({
      icon: "dns",
      title: "Add remote kubeconfig",
      onClick: () => navigate(`${preferencesPath}?add=1`),
    });
  };
  category.on("catalogAddMenu", addItem);
  return () => {
    category.off("catalogAddMenu", addItem);
  };
}
