# Cluster Workspace

This repository contains a stateless health service, a single-node K3s installation and a GitHub Actions workflow for a private Docker registry. Two replicas share one Linux host. A host failure takes both down.

## Work in the local lab

From the project folder on the Mac, run `scripts/lab status` to check the service, image digest, node and replicas. Use `scripts/lab stop` to release memory and `scripts/lab start` to resume. The Ubuntu disk persists across restarts. Allow up to a minute for the node to become ready.

| Command | What it does |
| --- | --- |
| `scripts/lab shell` | Opens the Ubuntu console. Run `cd ~/work` inside it. |
| `scripts/lab sync` | Copies the listed app files, manifests and lab tools from this checkout to the VM. Review changes first. |
| `sudo scripts/lab-release trial1` | Inside Ubuntu, builds and tests the app, scans it with Trivy, pushes to its loopback registry and deploys by digest. |
| `sudo scripts/verify-lab` | Inside Ubuntu, checks encryption, isolation settings, replicas and the health response. |
| `sudo scripts/verify-lab --rollback-test` | In this lab only, tries an unavailable digest and checks that the prior deployment and health response return. Allow about two minutes. |

The lab has no shared folders, forwarded SSH agent, registry or application ports on the Mac. Lima uses local management sockets and loopback listeners. The guest has outbound internet access. Its registry is unauthenticated and bound to guest loopback. Treat accounts with shell access to the guest as trusted. Keep the VM away from unreviewed pull requests. Use the hosted checks for those.

## Collaborate from another device

Clone this public repository or open it in GitHub Codespaces. A clone contains source and reproducible checks only. It has no access to your Mac, VM, relay data or credentials.

```sh
gh repo clone kandor1772/cluster-workspace
cd cluster-workspace
git switch -c change/health
(cd app && go test ./...)
python3 -m unittest discover -s tests -v
```

Use Go 1.25 or later, Bash and Python 3 with PyYAML. Push a feature branch and open a pull request against `main`. In the web editor, choose a new branch when committing. Keep credentials, device configuration, logs and personal data outside Git. See [the operator guide](OPERATIONS.md) for setup and release controls.

## How a change travels

1. GitHub-hosted runners check branch pushes and pull requests. Gitleaks checks history. Actionlint, ShellCheck and policy tests check the automation. The Docker build runs Go tests and Trivy checks both Linux architectures. High or critical findings fail the job.
2. Dependabot checks for updates weekly. A protected main branch requires the Moderation check and owner review. Review any change to the checks themselves. No bot approves or merges code.
3. With publishing enabled, a protected main push builds and rescans the selected architecture. Only the release job has an environment credential for DigitalOcean Container Registry. It records the published digest in its summary.
4. An operator promotes that digest inside the private Linux host. The host pulls outbound. GitHub never gets a kubeconfig, SSH key, inbound webhook or self-hosted runner. An unsuccessful image update restores the previous deployment specification when one exists.

The supplied canary stores no data and exposes only `GET /healthz` within the cluster. Its network policy denies pod ingress and egress. An operator can check it through the Kubernetes API. Expanding app access requires an explicit network policy and an authentication design.
