import type { Column } from "../components/list-page";

interface ResourceIdentity {
  name: string;
  namespace: string;
  kind: string;
}

export const resourceColumns: Column<ResourceIdentity>[] = [
  {
    title: "Name",
    className: "Prometheus-table__shrink",
    cell: (row) => row.name,
    sortValue: (row) => row.name,
  },
  {
    title: "Namespace",
    className: "Prometheus-table__shrink",
    cell: (row) => row.namespace,
    sortValue: (row) => row.namespace,
  },
  {
    title: "Kind",
    className: "Prometheus-table__shrink",
    cell: (row) => row.kind,
    sortValue: (row) => row.kind,
  },
];
