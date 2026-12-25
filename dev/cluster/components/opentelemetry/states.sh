# otel-late is opted in after its pods started, so they stay without the agent until a restart.

echo "==> Opting otel-late in after its pods started"
# A previous run may have restarted the example while namespace injection was enabled.
kubectl annotate namespace otel-late instrumentation.opentelemetry.io/inject-python=false --overwrite
for workload in deployment/late daemonset/late-agent; do
  app=${workload#*/}
  kubectl -n otel-late rollout status "$workload" --timeout=300s
  containers=$(kubectl -n otel-late get pods -l "app=$app" -o jsonpath='{.items[*].spec.initContainers[*].name}')
  if [[ "$containers" == *opentelemetry-auto-instrumentation-python* ]]; then
    kubectl -n otel-late rollout restart "$workload"
    kubectl -n otel-late rollout status "$workload" --timeout=300s
  fi
done
kubectl annotate namespace otel-late instrumentation.opentelemetry.io/inject-python=true --overwrite

echo "==> Running the nightly CronJob once"
kubectl -n otel-batch get job nightly-run >/dev/null 2>&1 \
  || kubectl -n otel-batch create job nightly-run --from=cronjob/nightly
