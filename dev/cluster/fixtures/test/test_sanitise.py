import io
import json
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sanitise


def export(mode, body):
    output = io.StringIO()
    with patch.object(sys, "argv", ["sanitise", *mode]), patch.object(sys, "stdin", io.StringIO(body)), patch.object(sys, "stdout", output):
        sanitise.main()
    return output.getvalue()


class FixtureExportTest(unittest.TestCase):
    def test_secrets_from_multiple_namespaces_export_only_names_and_issuer_annotations(self):
        def document(namespace):
            return json.dumps({"items": [{
                "metadata": {"namespace": namespace, "name": "tls", "annotations": {
                    "cert-manager.io/issuer-name": "local-ca", "private": "discard",
                }},
                "data": {"private": "discard"},
            }]})
        result = json.loads(export(["--names-only"], document("one") + "\n" + document("two")))
        self.assertEqual(result, {"items": [
            {"metadata": {"name": "tls", "namespace": ns, "annotations": {
                "cert-manager.io/issuer-name": "local-ca",
            }}} for ns in ("one", "two")
        ]})

    def test_redacts_pod_values_and_applied_manifests_and_keeps_noncredential_flags(self):
        container = {"env": [{"name": "SETTING", "value": "discard"}],
                     "args": ["--api-key=discard", "--port=8080"],
                     "envFrom": [{"secretRef": {"name": "discard"}}]}
        item = {"apiVersion": "apps/v1", "kind": "Deployment",
                "metadata": {"namespace": "demo", "name": "web",
                             "annotations": {sanitise.LAST_APPLIED: "discard"}},
                "spec": {"template": {"spec": {"containers": [container]}}}}
        payload = export([], json.dumps({"metadata": {"token": "discard"}, "items": [item]}))
        self.assertNotIn("discard", payload)
        result = json.loads(payload)["items"][0]
        self.assertEqual(result["metadata"]["selfLink"], "/apis/apps/v1/namespaces/demo/deployments/web")
        self.assertEqual(result["spec"]["template"]["spec"]["containers"][0], {
            "args": ["--api-key=redacted-by-fixture-export", "--port=8080"],
            "env": [{"name": "SETTING", "value": "redacted-by-fixture-export"}],
        })

    def test_replaces_the_node_hostname_and_mac_address_and_keeps_fingerprints(self):
        fingerprint = ":".join(["ab"] * 20)
        node = {"apiVersion": "v1", "kind": "Node", "metadata": {"name": "dev", "annotations": {
            "flannel.alpha.coreos.com/backend-data": json.dumps({"VtepMAC": "02:00:00:00:00:AB"}),
            "k3s.io/hostname": "0123456789ab", "fingerprint": fingerprint,
        }}, "status": {"addresses": [{"type": "Hostname", "address": "0123456789ab"}]}}
        event = {"apiVersion": "v1", "kind": "Event", "metadata": {"namespace": "demo", "name": "e"},
                 "reportingInstance": "default-scheduler-0123456789ab"}
        other = {**event, "metadata": {"namespace": "demo", "name": "o"}, "reportingInstance": "operator-1"}
        payload = export([], json.dumps({"items": [node, event, other]}))
        self.assertNotIn("0123456789ab", payload)
        self.assertNotIn("02:00:00", payload)
        self.assertIn(fingerprint, payload)
        self.assertIn("00:00:5e:00:53:01", payload)
        items = json.loads(payload)["items"]
        self.assertEqual(items[1]["reportingInstance"], "default-scheduler-fixture-hostname")
        self.assertEqual(items[2]["reportingInstance"], "operator-1")

    def test_monitoring_api_removes_discovery_metadata_and_query_parameters(self):
        source = {"data": {"activeTargets": [{
            "globalUrl": "discard", "discoveredLabels": {"token": "discard"},
            "scrapeUrl": "https://10.0.0.5:9000/metrics?token=discard",
        }]}}
        self.assertEqual(json.loads(export(["--api"], json.dumps(source))), {
            "data": {"activeTargets": [{"scrapeUrl": "https://198.51.100.10:9000/metrics"}]}
        })

    def test_text_preserves_loopback_and_consistently_aliases_other_addresses(self):
        with patch.object(sanitise, "REDACTED_DOMAINS", ["internal.test"]):
            result = export(["--text"], "10.0.0.5 127.0.0.1\n10.0.0.5 internal.test 10.0.0.6\n")
        self.assertEqual(result, "198.51.100.10 127.0.0.1\n198.51.100.10 example.test 198.51.100.11\n")
