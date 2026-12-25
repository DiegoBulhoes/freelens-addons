#!/usr/bin/env bash
set -euo pipefail
umask 077

project="${1:?Expected the existing Make cluster project}"
files="${2:-e2e/shared/catalog-lab.e2e.ts}"
export SSH_K3S_NETWORK="${project}_default"
work="$(mktemp -d /tmp/freelens-ssh-lab.XXXXXXXX)"
export SSH_LAB_DIR="$work"
export SSH_LAB_NAMESPACE="ssh-lab-$(basename "$work" | cut -d. -f2 | tr '[:upper:]' '[:lower:]')"
lab=(docker compose -p "$SSH_LAB_NAMESPACE" -f dev/ssh-connect/docker-compose.yml --project-directory . --profile ssh-e2e)
dev=(docker compose -p "$project" -f dev/docker-compose.yml --project-directory . --profile cluster)
kube=(bash dev/cluster/cluster.sh kubectl)

cleanup() {
  if [[ -n "${controller:-}" ]]; then kill "$controller" 2>/dev/null || true; fi
  "${lab[@]}" down --volumes --remove-orphans >/dev/null 2>&1 || true
  if [[ "${namespace_created:-}" == yes ]]; then
    "${kube[@]}" delete clusterrolebinding,clusterrole "$SSH_LAB_NAMESPACE" --ignore-not-found --wait=false >/dev/null || true
    "${kube[@]}" delete namespace "$SSH_LAB_NAMESPACE" --ignore-not-found --wait=false >/dev/null || true
  fi
  rm -rf -- "$work"
}
trap cleanup EXIT

k3s="$("${dev[@]}" ps -q k3s)"
[[ -n "$k3s" ]] || { echo "Start the existing Make dev cluster first." >&2; exit 1; }
export SSH_LAB_K3S_CONTAINER="$k3s"
export SSH_LAB_LOCAL_PORT=$((40000 + RANDOM % 15000))
SSH_LAB_K3S_IP="$(docker inspect --format "{{(index .NetworkSettings.Networks \"$SSH_K3S_NETWORK\").IPAddress}}" "$k3s")"
[[ -n "$SSH_LAB_K3S_IP" ]] || exit 1
port="${K3S_PORT:-6443}"
"${kube[@]}" create namespace "$SSH_LAB_NAMESPACE"
namespace_created=yes
ns="$SSH_LAB_NAMESPACE"
"${kube[@]}" apply -f - <<YAML
apiVersion: v1
kind: ServiceAccount
metadata: { name: reader, namespace: $ns }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: Role
metadata: { name: reader, namespace: $ns }
rules:
  - apiGroups: [""]
    resources: [pods, pods/log]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: RoleBinding
metadata: { name: reader, namespace: $ns }
subjects:
  - { kind: ServiceAccount, name: reader, namespace: $ns }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: Role, name: reader }
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRole
metadata: { name: $ns }
rules:
  - apiGroups: [""]
    resources: [nodes, namespaces]
    verbs: [get, list, watch]
---
apiVersion: rbac.authorization.k8s.io/v1
kind: ClusterRoleBinding
metadata: { name: $ns }
subjects:
  - { kind: ServiceAccount, name: reader, namespace: $ns }
roleRef: { apiGroup: rbac.authorization.k8s.io, kind: ClusterRole, name: $ns }
---
apiVersion: v1
kind: Pod
metadata: { name: ssh-lab-canary, namespace: $ns }
spec:
  automountServiceAccountToken: false
  containers:
    - name: canary
      image: busybox:1.36@sha256:73aaf090f3d85aa34ee199857f03fa3a95c8ede2ffd4cc2cdb5b94e566b11662
      command: [sh, -c, 'while true; do echo ssh-lab-canary; sleep 2; done']
YAML

mkdir -m 700 "$work/client"
mkdir -m 755 "$work/server" "$work/server-local"
mkdir -m 700 "$work/control"
mkfifo "$work/control/restart"
ssh-keygen -q -t ed25519 -N "" -f "$work/client/identity"
for server in server server-local; do
  ssh-keygen -q -t ed25519 -N "" -f "$work/$server/host-key"
  cp "$work/client/identity.pub" "$work/$server/client.pub"
  chmod 644 "$work/$server/client.pub"
done
awk '{print "bastion " $1 " " $2}' "$work/server/host-key.pub" > "$work/client/known_hosts"
awk '{print "ssh-lab-local " $1 " " $2}' "$work/server-local/host-key.pub" >> "$work/client/known_hosts"
cat > "$work/client/config" <<CONFIG
Host ssh-lab
  HostName bastion
Host ssh-lab-local
  HostName k3s
  Port $SSH_LAB_LOCAL_PORT
  HostKeyAlias ssh-lab-local
  ProxyJump ssh-lab
Host *
  User lab
  IdentitiesOnly yes
  IdentityFile ~/.ssh/identity
  IdentityAgent none
  StrictHostKeyChecking yes
CONFIG

ca="$("${kube[@]}" config view --minify --raw -o jsonpath='{.clusters[0].cluster.certificate-authority-data}')"
token="$("${kube[@]}" -n "$ns" create token reader --duration=30m)"
[[ -n "$ca" && -n "$token" ]] || exit 1
printf '%s' "$ca" | base64 --decode > "$work/server/ca.crt"
printf '%s' "$token" > "$work/server/token"
unset token
cat > "$work/server/credential" <<'PYTHON'
#!/usr/bin/env python3
import json
from pathlib import Path
print(json.dumps({
    "apiVersion": "client.authentication.k8s.io/v1",
    "kind": "ExecCredential",
    "status": {"token": Path(__file__).with_name("token").read_text()},
}))
PYTHON
chmod 700 "$work/server/credential"

cat > "$work/server/kube config.yaml" <<YAML
apiVersion: v1
kind: Config
clusters:
  - name: k3s
    cluster:
      server: https://k3s:$port
      tls-server-name: kubernetes
      certificate-authority: ca.crt
users:
  - name: reader
    user:
      exec:
        apiVersion: client.authentication.k8s.io/v1
        command: /lab/credential
        interactiveMode: Never
contexts:
  - name: lab reader
    context: { cluster: k3s, user: reader, namespace: $ns }
  - name: lab alternate
    context: { cluster: k3s, user: reader, namespace: $ns }
current-context: lab alternate
YAML
cp -p "$work/server/"{ca.crt,credential,token} "$work/server-local/"
sed "s|https://k3s:$port|https://127.0.0.1:$port|" "$work/server/kube config.yaml" > "$work/server-local/kube config.yaml"

"${lab[@]}" up -d --build bastion freelens
"${lab[@]}" up -d local
(
  read -r request < "$work/control/restart"
  if [[ "$request" == restart ]]; then
    "${lab[@]}" restart bastion
    touch "$work/control/restarted"
  fi
) &
controller=$!
"${kube[@]}" -n "$ns" wait --for=condition=Ready pod/ssh-lab-canary --timeout=120s
"${lab[@]}" exec -T -w /workspace \
  -e SSH_CONNECT_REAL_LAB=1 -e "SSH_LAB_NAMESPACE=$ns" \
  -e "SSH_LAB_K3S_IP=$SSH_LAB_K3S_IP" -e "SSH_LAB_K3S_PORT=$port" \
  -e "E2E_SCREENSHOT_DIR=${E2E_SCREENSHOT_DIR:-}" freelens \
  pnpm -C packages/ssh-connect run test:e2e "$files"
