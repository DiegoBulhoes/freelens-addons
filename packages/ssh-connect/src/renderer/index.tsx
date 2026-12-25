import { Renderer } from "@freelensapp/extensions";
import { addToCatalogMenu } from "./add-menu";
import { Preferences } from "./preferences";

class SshConnectIpc extends Renderer.Ipc {}

export default class SshConnectRenderer extends Renderer.LensExtension {
  private removeFromMenu?: () => void;

  override appPreferences = [
    {
      id: "ssh-connect",
      title: "SSH Connect",
      components: {
        Hint: () => null,
        Input: () => <Preferences ipc={SshConnectIpc.createInstance(this)} />,
      },
    },
  ];

  override async onActivate(): Promise<void> {
    const clusters = Renderer.Catalog.catalogCategories.getForGroupKind(
      "entity.k8slens.dev",
      "KubernetesCluster",
    );
    if (clusters) this.removeFromMenu = addToCatalogMenu(clusters, Renderer.Navigation.navigate);
  }

  override onDeactivate(): void {
    this.removeFromMenu?.();
    this.removeFromMenu = undefined;
  }
}
