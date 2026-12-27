# flaky-ca loses its key once issuer-broken is issued, which stays valid.
# renewal-stalls starts from a Secret flaky-ca issued an hour ago: the page calls a renewal failing
# 15 minutes after it was due, too long to wait for.
# retired-tls is deleted once issued: cert-manager leaves its Secret behind.
# out-of-date moves to the pebble issuer once issued; Pebble refuses its Order, so the issue fails.

# openssl ca, not x509: before 3.4 only ca sets the start date.
issued_an_hour_ago() ( # writes tls.crt, tls.key and ca.crt to the directory
  cd "$1"
  local key
  for key in tls.crt tls.key; do
    kubectl -n demo get secret flaky-ca-key -o jsonpath="{.data.${key/./\\.}}" | base64 -d >"ca-${key}"
  done
  mv ca-tls.crt ca.crt
  touch index.txt
  openssl rand -hex 16 >serial
  printf '%s\n' '[ca]' 'default_ca = flaky' '[flaky]' 'database = index.txt' 'serial = serial' \
    'new_certs_dir = .' 'default_md = sha256' 'policy = any' '[any]' 'commonName = optional' \
    '[leaf]' 'subjectAltName = DNS:stalls.demo.test' 'keyUsage = critical, digitalSignature, keyEncipherment' >ca.conf
  openssl req -new -newkey rsa:2048 -nodes -keyout tls.key -subj /CN=stalls.demo.test -out leaf.csr
  openssl ca -batch -config ca.conf -extensions leaf -notext -cert ca.crt -keyfile ca-tls.key \
    -startdate "$(date -u -d '-1 hour' +%y%m%d%H%M%SZ)" \
    -enddate "$(date -u -d '-1 hour +90 days' +%y%m%d%H%M%SZ)" -in leaf.csr -out tls.crt
)

echo "==> Breaking flaky-ca, with renewal-stalls an hour past its issue"
kubectl -n demo wait certificate/issuer-broken --for=condition=Ready --timeout=300s
kubectl -n demo wait certificate/flaky-ca-root --for=condition=Ready --timeout=300s
kubectl -n demo delete certificate/renewal-stalls secret/renewal-stalls --ignore-not-found
stalls="$(mktemp -d)"
issued_an_hour_ago "${stalls}"
kubectl -n demo delete certificate flaky-ca-root --ignore-not-found
kubectl -n demo delete secret flaky-ca-key --ignore-not-found
kubectl -n demo wait issuer/flaky-ca --for=condition=Ready=False --timeout=300s
kubectl -n demo create secret generic renewal-stalls --type=kubernetes.io/tls \
  --from-file="${stalls}/tls.crt" --from-file="${stalls}/tls.key" --from-file="${stalls}/ca.crt"
kubectl -n demo annotate secret renewal-stalls cert-manager.io/certificate-name=renewal-stalls \
  cert-manager.io/issuer-name=flaky-ca cert-manager.io/issuer-kind=Issuer cert-manager.io/issuer-group= \
  cert-manager.io/alt-names=stalls.demo.test cert-manager.io/common-name=stalls.demo.test \
  cert-manager.io/ip-sans= cert-manager.io/uri-sans=
rm -rf "${stalls}"
apply renewal-stalls.yaml

echo "==> Retiring retired-tls"
kubectl -n demo wait certificate/retired-tls --for=condition=Ready --timeout=300s
kubectl -n demo delete certificate retired-tls --ignore-not-found

echo "==> Moving out-of-date to the ACME issuer, whose server refuses its name"
kubectl -n demo wait certificate/out-of-date --for=condition=Ready --timeout=300s
kubectl -n demo patch certificate out-of-date --type=merge \
  -p '{"spec":{"issuerRef":{"group":"cert-manager.io","kind":"ClusterIssuer","name":"pebble"}}}'
