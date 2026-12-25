import { Renderer } from "@freelensapp/extensions";
import { computed, observable, runInAction } from "mobx";
import { colourOf } from "../common/colours";
import type { Saved } from "../common/groups";
import { byGroup, shownGroup } from "./catalog";

export const CLUSTERS = { group: "entity.k8slens.dev", kind: "KubernetesCluster" };

export const saved = observable.box<Saved>({ groups: {}, colours: {} }, { deep: false });

export const groups = computed(() => saved.get().groups);

export const groupColour = (name: string) => colourOf(saved.get().colours, name);

const chosen = observable.box<string | undefined>(undefined);

export const clusters = computed(() =>
  Renderer.Catalog.catalogEntities.getItemsForApiKind(`${CLUSTERS.group}/v1alpha1`, CLUSTERS.kind),
);

export const clustersByGroup = computed(() => byGroup(groups.get(), clusters.get()));

/** The group the catalog is narrowed to; undefined shows every cluster. */
export const shown = computed(() => shownGroup(chosen.get(), clustersByGroup.get()));

export const setSaved = (next: Saved) => runInAction(() => saved.set(next));
export const showGroup = (group: string | undefined) => runInAction(() => chosen.set(group));
