# Waits for billing-db's archiving and newest backup to fail, for orders-db's and audit-db's
# archiving to work, for orders-replica-db to stream from orders-db, and for orders-hourly's
# newest backup to complete.

newest_backup() { # schedule status-field
  kubectl -n databases get backups.postgresql.cnpg.io -l "cnpg.io/scheduled-backup=$1" \
    --sort-by=.metadata.creationTimestamp -o jsonpath="{.items[-1:].status.$2}"
}

newest_backup_is() { # schedule phase
  [[ "$(newest_backup "$1" phase)" == "$2" ]]
}

newest_backup_done() { # schedule
  newest_backup_is "$1" completed || newest_backup_is "$1" failed
}

back_up() { # schedule cluster
  kubectl -n databases create -f - <<EOF
apiVersion: postgresql.cnpg.io/v1
kind: Backup
metadata:
  generateName: $1-
  namespace: databases
  labels: { cnpg.io/scheduled-backup: $1 }
spec:
  cluster: { name: $2 }
  method: plugin
  pluginConfiguration: { name: barman-cloud.cloudnative-pg.io }
EOF
}

# The cause of a failed backup is only in the log of the container that took it.
newest_failure_is_logged() { # schedule
  local container
  container=$(newest_backup "$1" instanceID.ContainerID)
  newest_backup_is "$1" failed && [[ -n "${container}" ]] &&
    [[ "$(kubectl -n databases get pods -o jsonpath='{.items[*].status.containerStatuses[*].containerID}')" == *"${container}"* ]]
}

replica_streams() {
  local primary
  primary=$(kubectl -n databases get cluster orders-replica-db -o jsonpath='{.status.currentPrimary}')
  [[ -n "${primary}" ]] && [[ "$(kubectl -n databases exec "${primary}" -c postgres -- psql -At -c \
    "select status from pg_stat_wal_receiver where sender_host = 'orders-db-rw.databases.svc'")" == streaming ]]
}

echo "==> Waiting for billing-db's archiving and backup to fail, the others' archiving, and an orders-hourly backup"
kubectl -n databases wait cluster/billing-db --for=condition=ContinuousArchiving=False --timeout=600s
kubectl -n databases wait cluster/orders-db cluster/audit-db --for=condition=ContinuousArchiving=True --timeout=600s
retry newest_backup_done billing-nightly
# After a restart the newest one can have completed, or its log can be gone.
newest_failure_is_logged billing-nightly || back_up billing-nightly billing-db
retry newest_failure_is_logged billing-nightly
retry newest_backup_done orders-hourly
# The immediate run can predate the bucket, and the next scheduled one can be an hour away.
newest_backup_is orders-hourly failed && back_up orders-hourly orders-db
retry newest_backup_is orders-hourly completed

echo "==> Waiting for orders-replica-db's designated primary to stream from orders-db"
kubectl -n databases wait cluster/orders-replica-db --for=condition=Ready --timeout=900s
retry replica_streams
