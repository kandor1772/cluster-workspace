"""Offline boundary checks. No credentials, daemon or live cluster required."""
import json
from pathlib import Path
import re
import subprocess
import unittest

import yaml

ROOT = Path(__file__).resolve().parents[1]


def read(name):
    return (ROOT / name).read_text()


class Policy(unittest.TestCase):
    def test_private_boundary(self):
        ns, policy, service = yaml.safe_load_all(read("cluster/boundary.yaml"))
        self.assertEqual(ns["kind"], "Namespace")
        self.assertEqual(ns["metadata"]["labels"]["pod-security.kubernetes.io/enforce"], "restricted")
        self.assertEqual(policy["kind"], "NetworkPolicy")
        self.assertEqual(policy["spec"], {
            "policyTypes": ["Ingress", "Egress"], "podSelector": {},
            "ingress": [], "egress": []
        })
        self.assertEqual(service["kind"], "Service")
        self.assertEqual(service["spec"]["type"], "ClusterIP")
        self.assertNotIn("externalIPs", service["spec"])
        self.assertNotIn("nodePort", service["spec"]["ports"][0])
        for obj in policy, service:
            self.assertEqual(obj["metadata"]["namespace"], "private-workspace")

    def test_workload(self):
        doc = yaml.safe_load(read("cluster/workload.yaml"))
        self.assertEqual(doc["metadata"]["namespace"], "private-workspace")
        self.assertEqual(doc["spec"]["strategy"]["rollingUpdate"]["maxUnavailable"], 0)
        pod = doc["spec"]["template"]["spec"]
        self.assertIs(pod["automountServiceAccountToken"], False)
        for field in ["hostNetwork", "hostIPC", "hostPID", "volumes", "initContainers"]:
            self.assertNotIn(field, pod)
        self.assertTrue(pod["securityContext"]["runAsNonRoot"])
        self.assertEqual(pod["securityContext"]["seccompProfile"]["type"], "RuntimeDefault")
        container, = pod["containers"]
        self.assertEqual(container["image"], "__IMAGE__")
        self.assertNotIn("hostPort", container["ports"][0])
        self.assertTrue(container["securityContext"]["readOnlyRootFilesystem"])
        self.assertFalse(container["securityContext"]["allowPrivilegeEscalation"])
        self.assertEqual(container["securityContext"]["capabilities"]["drop"], ["ALL"])

    def test_vm_no_mac_access(self):
        lab = yaml.safe_load(read("cluster/ubuntu.yaml"))
        self.assertEqual(lab["mounts"], [])
        self.assertEqual(lab["portForwards"], [{"guestIP": ip, "proto": "any", "ignore": True}
                                                 for ip in ("127.0.0.1", "::1", "0.0.0.0")])
        self.assertFalse(lab["ssh"]["forwardAgent"])
        self.assertFalse(lab["ssh"]["loadDotSSHPubKeys"])
        self.assertFalse(lab["networkOpts"]["hostLoopback"])
        self.assertFalse(lab["propagateProxyEnv"])

    def test_build_context(self):
        self.assertEqual(read("app/.dockerignore").splitlines(), ["*", "!go.mod", "!main.go", "!main_test.go"])
        dockerfile = read("app/Dockerfile")
        self.assertRegex(dockerfile, r"golang:[^@]+@sha256:[a-f0-9]{64} AS build")
        self.assertIn("FROM scratch", dockerfile)
        self.assertIn("USER 65532:65532", dockerfile)
        self.assertIn("@sha256:", json.loads(read(".devcontainer/devcontainer.json"))["image"])

    def test_workflow_boundary(self):
        files = list((ROOT/".github/workflows").glob("*.y*ml"))
        self.assertEqual(len(files), 1)
        workflow = yaml.load(files[0].read_text(), Loader=yaml.BaseLoader)
        self.assertEqual(workflow["permissions"], {"contents": "read"})
        self.assertEqual(set(workflow["on"]), {"pull_request", "push"})
        self.assertEqual(set(workflow["jobs"]), {"checks", "publish"})
        check, publish = workflow["jobs"]["checks"], workflow["jobs"]["publish"]
        self.assertEqual(check["name"], "Moderation")
        self.assertNotIn("secrets.", str(check))
        self.assertNotIn("environment", check)
        self.assertEqual(publish["needs"], "checks")
        self.assertEqual(publish["environment"], "docr")
        for cond in ["github.ref_protected", "refs/heads/main", "github.event.repository.private",
                     "github.event_name == 'push'", "vars.DOCR_ENABLED == 'true'"]:
            self.assertIn(cond, publish["if"])
        for job in check, publish:
            self.assertEqual(job["runs-on"], "ubuntu-24.04")
            for step in job["steps"]:
                if "uses" in step:
                    if step["uses"].startswith("actions/checkout@"):
                        self.assertEqual(step["uses"],
                                         "actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1")
                        self.assertEqual(step["with"]["persist-credentials"], "false")
                    elif step["uses"].startswith("actions/setup-node@"):
                        self.assertEqual(step["uses"],
                                         "actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce")
                        self.assertEqual(step["with"], {"node-version": "22"})
                    else:
                        self.fail(f"Unapproved workflow action: {step['uses']}")

    def test_rejects_unsafe_image_before_touching_cluster(self):
        sha = "1" * 64
        for image in ["workspace:latest", "registry.digitalocean.com/test/workspace:main",
                      "127.0.0.1:5000/workspace@sha256:123",
                      f"example.org/workspace@sha256:{sha}",
                      f"registry.digitalocean.com/evil/extra/workspace@sha256:{sha}",
                      f"127.0.0.1:5000/workspace@sha256:{sha}\nextra"]:
            result = subprocess.run([str(ROOT/"scripts/deploy"), image], capture_output=True)
            self.assertEqual(result.returncode, 2, image)


if __name__ == "__main__":
    unittest.main()
