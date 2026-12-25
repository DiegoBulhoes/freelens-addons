import { ObjectDrawer as Drawer, type ObjectDrawerProps } from "./object-drawer.generated";

export type { DrawerAction, ObjectDrawerProps } from "./object-drawer.generated";

export function ObjectDrawer(props: ObjectDrawerProps) {
  return <Drawer {...props} keepOpenOnAction />;
}
