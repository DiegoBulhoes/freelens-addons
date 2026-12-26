---
title: "Cluster Groups extension"
description: "The idea behind the Cluster Groups extension and its features"
---

# Cluster Groups extension

Adds a **Group** column to the clusters of the Freelens catalog. You choose each cluster's group, so
a long catalog can be read by environment, customer or team instead of by context name.

## Contents

- [How it works](#how-it-works)
- [Managing the groups](#managing-the-groups)
- [Features](#features)
- [What it will not do](#what-it-will-not-do)

## How it works

```mermaid
flowchart LR
  G["Manage groups<br/><i>one group, many clusters</i>"] --> S["groups.json<br/><i>the extension's own folder</i>"]
  M["⋮ on a cluster<br/><b>Set group</b>"] --> S
  S --> C["Group column<br/><i>sort and search</i>"]
  S --> B["Bar above the clusters<br/><i>one chip per group</i>"]
  S --> K["Groups category<br/><i>open and pin a group</i>"]
```

## Managing the groups

1. In the catalog, open **Clusters** and press **Manage groups**, above the list. The same screen is
   in Preferences, under `@freelens-addons/cluster-groups`, and **+** has **Add cluster group**.
2. Type a name, choose a color and select the group's clusters. **Find a cluster** narrows the list,
   and **Select all found** takes what it left.
3. Press **Save**.

The pencil changes a group's name, color or clusters, and the bin removes the group.

For one cluster, choose **Set group** in its **⋮** menu. An empty field takes it out of its group.

## Features

| Feature | Note |
|---------|------|
| Group bar | Appears with the first group. A chip per group with its number of clusters, and one for those in no group. Press one to see only its clusters |
| Groups category | In the catalog's menu, each group with its clusters. Press one to see its clusters; its **⋮** menu edits it, or pins it with **Add to Hotbar** |
| Pinned groups | A renamed group has to be pinned again. The icon of a renamed or removed one stays, gray, until you take it off the hotbar |
| Color | Marks the group everywhere. One nobody chose a color for gets the least used |
| One group each | Selecting a cluster that is in another group moves it |
| Sorting | Press the **Group** title. By group, then by name. Clusters without a group come last, or first in descending order |
| Search | The catalog's own search also matches the group |
| One spelling | A group typed in another case joins the one in use |
| Kept across restarts | Clusters added by SSH Connect too, once they are connected again |

## What it will not do

- Change a cluster or its kubeconfig. The group exists only in this Freelens.
- Follow a kubeconfig that moves. Freelens identifies a cluster by its file and context, so a moved
  file is another cluster, without a group.
- Draw collapsible sections in the catalog's list, which has none.
