import sys
import unittest
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import sanitise


class ResourceRedactionTest(unittest.TestCase):
    def check_resource(self, kind, **fields):
        item = {"kind": kind, "metadata": {"name": "sample"}, **fields}
        result = sanitise.sanitise(item, {})
        self.assertNotIn("private-marker", repr(result))
        self.assertEqual(result["metadata"]["name"], "sample")
        return result

    def test_nested_workloads_remove_values_but_preserve_environment_names(self):
        env = [{"name": "OPTION", "value": "private-marker"}]
        containers = [{"name": "helper", "env": env}]
        for kind, spec in [
            ("Instrumentation", {"python": {"env": env}, "env": env}),
            ("RedisReplication", {"redisLeader": {"env": env}, "sidecars": containers,
                                  "initContainer": containers[0]}),
            ("MongoDBCommunity", {"statefulSet": {"spec": {"template": {
                "spec": {"initContainers": containers}}}}}),
            ("CronJob", {"jobTemplate": {"spec": {"template": {
                "spec": {"ephemeralContainers": containers}}}}}),
            ("OpenTelemetryCollector", {"targetAllocator": {"env": env},
                "additionalContainers": containers, "config": {
                    "exporters": {"otlp": {"headers": {"Authorization": "private-marker"}}}}}),
            ("Cluster", {"env": env}),
        ]:
            with self.subTest(kind=kind):
                result = self.check_resource(kind, apiVersion="postgresql.cnpg.io/v1" if kind == "Cluster" else "v1",
                                             spec=deepcopy(spec))
                self.assertIn("OPTION", repr(result["spec"]))

    def test_identity_material_is_removed_from_certificate_resources(self):
        marker = "private-marker"
        for kind, spec, status in [
            ("CertificateRequest", dict.fromkeys(["request", "username", "groups", "uid", "extra"], marker),
             {"certificate": marker, "ca": marker}),
            ("Order", {"request": marker}, {"certificate": marker, "authorizations": [
                {"challenges": [{"type": "http-01", "token": marker}]}]}),
            ("Challenge", {"token": marker, "key": marker}, {}),
            ("ClusterIssuer", {"acme": {"email": marker}},
             {"acme": {"lastPrivateKeyHash": marker, "lastRegisteredEmail": marker}}),
        ]:
            with self.subTest(kind=kind):
                self.check_resource(kind, spec=spec, status=status)

    def test_trivy_reports_keep_finding_identity_without_matched_content(self):
        report = self.check_resource("ExposedSecretReport", report={"secrets": [
            {"ruleID": "example", "match": "private-marker"}]})
        self.assertEqual(report["report"]["secrets"], [{"ruleID": "example"}])
        sbom = self.check_resource("SbomReport", report={"components": ["private-marker"], "version": 1})
        self.assertEqual(sbom["report"], {"version": 1})

    def test_prometheus_remote_endpoints_keep_direction_and_remove_credentials(self):
        def remote():
            return {"url": "private-marker", "proxyUrl": "private-marker", "headers": {"X": "private-marker"},
                    "bearerToken": "private-marker", "oauth2": {"endpointParams": {"q": "private-marker"}}}
        result = self.check_resource("Prometheus", spec={"remoteRead": [remote()], "remoteWrite": [remote()],
                                                        "apiserverConfig": {"bearerToken": "private-marker"}})
        for mode in ["Read", "Write"]:
            self.assertEqual(result["spec"]["remote" + mode], [{
                "url": "https://redacted-by-fixture-export.example.test/api/v1/" + mode.lower(), "oauth2": {}}])

    def test_scrape_config_keeps_query_names_and_removes_discovery_credentials(self):
        result = self.check_resource("ScrapeConfig", spec={
            "params": {"tenant": ["private-marker"]}, "proxyUrl": "private-marker",
            "httpSDConfigs": [{"url": "https://example.test/targets?q=private-marker",
                               "server": "private-marker", "oauth2": {"endpointParams": {"a": "private-marker"}}}]})
        self.assertEqual(result["spec"]["params"], {"tenant": ["redacted-by-fixture-export"]})
        self.assertEqual(result["spec"]["httpSDConfigs"], [{"url": "https://example.test/targets", "oauth2": {}}])

    def test_node_identifiers_are_replaced_independently_of_loopback_addresses(self):
        node = self.check_resource("Node", status={"nodeInfo": {
            "machineID": "private-marker", "bootID": "private-marker", "systemUUID": "private-marker"},
            "addresses": ["127.0.0.1", "10.0.0.1", "10.0.0.1", "999.0.0.1"]})
        self.assertEqual(node["status"]["addresses"], ["127.0.0.1", "198.51.100.10", "198.51.100.10", "999.0.0.1"])
        self.assertEqual(node["status"]["nodeInfo"]["systemUUID"], "fixture-systemuuid")

    def test_normal_export_also_strips_secret_data_and_nonissuer_annotations(self):
        secret = {
            "kind": "Secret",
            "metadata": {"name": "sample", "annotations": {
                "cert-manager.io/issuer-name": "issuer", "private.example.test": "private-marker",
            }},
            "data": {"value": "private-marker"},
            "stringData": {"value": "private-marker"},
        }
        result = sanitise.sanitise(secret, {})
        self.assertEqual(result["metadata"]["annotations"], {"cert-manager.io/issuer-name": "issuer"})
        self.assertNotIn("data", result)
        self.assertNotIn("stringData", result)

    def test_application_status_retains_phase_without_the_applied_manifests(self):
        result = self.check_resource("Application", status={"operationState": {
            "phase": "Succeeded", "syncResult": {"resources": ["private-marker"]}}})
        self.assertEqual(result["status"]["operationState"], {"phase": "Succeeded"})

    def test_missing_pod_spec_and_non_string_arguments_are_preserved(self):
        self.assertNotIn("spec", self.check_resource("Pod"))
        result = self.check_resource("Pod", spec={
            "containers": [None, {"args": [0, "--password=private-marker"]}]})
        self.assertEqual(result["spec"]["containers"], [None, {"args": [0, "--password=redacted-by-fixture-export"]}])
        self.assertEqual(sanitise.api_answer({"data": {"count": 0, "ready": False}}),
                         {"data": {"count": 0, "ready": False}})
