#!/usr/bin/env bash
# What Freelens and the cluster said, after a failed leg. PACKAGE names its extension.
# No -e: a line that fails must not hide the rest.
set -uo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

kube() { dev/cluster/cluster.sh kubectl "$@"; }

argocd() {
  kube -n argocd get applications.argoproj.io -o custom-columns=NAME:.metadata.name,SYNC:.status.sync.status,HEALTH:.status.health.status,OP:.status.operationState.phase
  kube -n argocd get appprojects.argoproj.io -o custom-columns=NAME:.metadata.name,WINDOWS:.spec.syncWindows
  kube -n argocd get imageupdaters.argocd-image-updater.argoproj.io -o custom-columns='NAME:.metadata.name,MATCHED:.status.applicationsMatched,READY:.status.conditions[?(@.type=="Ready")].status'
  kube -n argocd logs statefulset/argocd-application-controller --tail=400 | grep -i -E 'error|level=warn' | tail -50
  kube -n argocd logs deployment/argocd-image-updater-controller --tail=400 | grep -i -E 'error|level=warn' | tail -50
}

cert_manager() {
  kube get clusterissuers,issuers,certificates,certificaterequests,orders,challenges -A
  kube get certificates -A -o custom-columns='NS:.metadata.namespace,NAME:.metadata.name,READY:.status.conditions[?(@.type=="Ready")].status,NOTAFTER:.status.notAfter,RENEWAL:.status.renewalTime,FAILED:.status.failedIssuanceAttempts'
  kube -n cert-manager logs deployment/cert-manager --tail=400 | grep -i -E 'error|fail' | tail -20
}

cnpg() {
  kube -n databases get clusters.postgresql.cnpg.io -o custom-columns=NAME:.metadata.name,PHASE:.status.phase,PRIMARY:.status.currentPrimary,READY:.status.readyInstances
  kube -n databases get clusters.postgresql.cnpg.io -o jsonpath='{range .items[*]}{.metadata.name}{": "}{range .status.conditions[*]}{.type}={.status} {.reason} {.message}; {end}{"\n"}{end}'
  kube -n databases get backups.postgresql.cnpg.io,scheduledbackups.postgresql.cnpg.io,poolers.postgresql.cnpg.io -o wide
  kube -n cnpg-system logs deployment/cnpg-controller-manager --tail=400 | grep -i error | tail -20
  kube -n cnpg-system logs deployment/barman-cloud --tail=100
  for pod in $(kube -n databases get pods -l cnpg.io/podRole=instance -o name); do
    kube -n databases logs "${pod}" -c plugin-barman-cloud --tail=30
  done
}

mongodb() {
  kube get mongodbcommunity -A -o custom-columns=NS:.metadata.namespace,NAME:.metadata.name,PHASE:.status.phase,VERSION:.status.version,MESSAGE:.status.message
  kube -n mongodb get pods -o wide
  kube -n mongodb-apps get pods -o wide
  kube -n mongodb logs deployment/mongodb-kubernetes-operator --tail=400 | grep -i -E 'error|fail' | tail -20
}

redis() {
  kube -n redis get pods --show-labels
  kube -n redis get redisreplications -o custom-columns=NAME:.metadata.name,MASTER:.status.masterNode
  kube -n redis get redisclusters,redissentinels,redis -o wide
  kube -n redis-operator-system logs deployment/redis-operator-redis-operator --tail=100
}

trivy() {
  kube -n trivy-system logs deployment/trivy-operator --tail=400 | grep -i error | tail -20
  kube -n demo get replicasets -o wide
  kube get vulnerabilityreports,sbomreports,configauditreports -A -L trivy-operator.resource.kind,trivy-operator.resource.name
  kube -n trivy-system get jobs,pods -o wide
}

opentelemetry_operator() {
  kube get instrumentations,opentelemetrycollectors -A
  kube -n opentelemetry-operator-system logs deployment/opentelemetry-operator-controller-manager -c manager --tail=400 | grep -i error | tail -20
}

prometheus() {
  kube get prometheuses,prometheusagents,alertmanagers,servicemonitors,podmonitors,scrapeconfigs,prometheusrules -A
  kube get events -A --field-selector reason=InvalidConfiguration
  kube -n prometheus-operator logs deployment/prometheus-operator --tail=400 | grep -i -E 'error|invalid' | tail -20
  kube get --raw '/api/v1/namespaces/monitoring/pods/prometheus-seed-0:9090/proxy/api/v1/targets?state=active' \
    | python3 -c 'import json, sys; [print(t["health"], t["scrapePool"], t.get("lastError", "")) for t in json.load(sys.stdin)["data"]["activeTargets"]]'
  kube get --raw /api/v1/namespaces/otel-collectors/services/scraper-targetallocator:80/proxy/jobs
}

docker compose -p "${PROJECT:-freelens-addons}" -f dev/docker-compose.yml --project-directory . logs --tail=300 freelens
kube get pods -A
kube get events -A --field-selector reason=FailedScheduling
case "${PACKAGE:-}" in
  argocd) argocd ;;
  cert-manager) cert_manager ;;
  cnpg) cnpg ;;
  mongodb) mongodb ;;
  redis) redis ;;
  trivy) trivy ;;
  opentelemetry) opentelemetry_operator ;;
  prometheus) opentelemetry_operator; prometheus ;;
esac
kube get events -A --field-selector type=Warning --sort-by=.lastTimestamp | tail -80
