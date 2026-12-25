# Sample workloads in demo, running as root without CPU limits, for Trivy to flag.

echo "==> Sample workloads"
namespace demo
apply samples.yaml
