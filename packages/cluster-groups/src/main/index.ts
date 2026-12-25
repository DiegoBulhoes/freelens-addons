import { Common, Main } from "@freelensapp/extensions";
import { observable } from "mobx";
import { groupCategory, groupEntity } from "../common/group-entity";
import { channels, groupItems, type Saved } from "../common/groups";
import { groupStore } from "./group-store";

class ClusterGroupsIpc extends Main.Ipc {}

export default class ClusterGroupsExtension extends Main.LensExtension {
  private removeCategory?: () => void;

  protected override async onActivate(): Promise<void> {
    const ipc = ClusterGroupsIpc.createInstance(this);
    const store = groupStore(() => this.getExtensionFileFolder());
    const items = observable.array<ReturnType<typeof groupEntity>>([], { deep: false });
    const show = (saved: Saved) => {
      items.replace(groupItems(saved).map(groupEntity));
      return saved;
    };

    const remove = Main.Catalog.catalogCategories.add(groupCategory());
    this.addCatalogSource("groups", items);
    this.removeCategory = () => {
      this.removeCatalogSource("groups");
      remove();
    };
    ipc.handle(channels.load, () => store.load());
    ipc.handle(channels.set, async (_event, changes: unknown, colour: unknown) =>
      show(await store.set(changes, colour)),
    );

    await store
      .load()
      .then(show)
      .catch((error: unknown) => Common.logger.error("[cluster-groups]", error));
  }

  protected override onDeactivate(): void {
    this.removeCategory?.();
    this.removeCategory = undefined;
  }
}
