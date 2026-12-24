# Operator guide

## Set up a private operator repository

Use this guide only in a separate private operator checkout. Set `CLUSTER_REPO` to that repository’s `OWNER/NAME` before running the setup script. The setup script refuses existing remotes, a dirty tree, multiple commits or the wrong owner. It never invites anyone or enables registry publishing.

1. Use the GitHub CLI as the intended owner. If the CLI lacks permission to upload Actions workflows, run `gh auth refresh -h github.com -s workflow` in a trusted terminal and complete GitHub authentication. Keep tokens out of shell history and chat.
2. Run `scripts/setup-github --create`. It creates a private repository, pushes the initial commit, enables dependency alerts and security fixes, sets read-only Actions defaults, protects main and restricts the `docr` environment to main. Use `--protect` only if the initial push succeeded and the branch is still unprotected. Inspect partial configuration after any error.
3. Confirm repository visibility, the successful Moderation run, protections for admins, CODEOWNERS review, dismissal of stale reviews, and the environment's exact branch policy. Check that Dependabot recognizes the update file. If a step is unavailable, keep publishing disabled and keep write access closed. [Private branch protection](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches) and [private environments](https://docs.github.com/en/actions/how-tos/deploy/configure-and-manage-deployments/manage-environments) depend on the GitHub plan.
4. Only invite named, trusted GitHub accounts. With one code owner, an owner-authored PR needs another eligible reviewer. Designate a trusted second code owner at setup if the owner will also contribute. Do not disable review to merge your own changes.

If the account cannot enforce these controls, the Linux lab and local checks can still be used independently. Keep the repository private.

## Connect DigitalOcean Container Registry

Use a dedicated DigitalOcean team and registry for this workload. [DigitalOcean's registry access guidance](https://docs.digitalocean.com/products/container-registry/how-to/use-registry-docker-kubernetes/) explains that pull credentials may cover multiple registries. Never use a broad personal cloud token in a workflow.

* In the protected `docr` GitHub environment set `DOCR_REGISTRY` to the registry name alone, and `CLUSTER_ARCH` to `arm64` for the lab hardware or `amd64` for x86 Linux. Add a short-lived registry write credential as the environment secret `DOCR_WRITE_TOKEN`. Never place this in repository-wide secrets, the build context or a pull request.
* Keep the repository variable `DOCR_ENABLED` unset until branch protection, secret scope and a clean Moderation run are confirmed. Set it to `true` to publish on the next approved main push. Remove the variable and revoke the write credential to suspend delivery.
* On a trusted operator console, pipe a separate [read-only Docker configuration](https://docs.digitalocean.com/reference/doctl/reference/registries/docker-config/) into the host. Replace both example names. Use an existing secure management connection and a preauthorized non-interactive sudo path. Keep cloud admin credentials off the host. Refresh the pull secret before expiry and before changing the image.

```sh
doctl registries docker-config example-registry --expiry-seconds 86400 |
  ssh private-linux 'cd ~/work && sudo -n scripts/configure-pull example-registry'
```

From inside that Linux host, copy the immutable reference from the approved run summary. Confirm the commit and registry first.

```sh
cd ~/work
sudo scripts/deploy 'registry.digitalocean.com/example-registry/workspace@sha256:REPLACE_WITH_64_HEX_DIGITS'
sudo k3s kubectl -n private-workspace get pods,svc
sudo k3s kubectl get --raw /api/v1/namespaces/private-workspace/services/http:workspace:http/proxy/healthz
```

Confirm the health response matches the approved revision. Retain the previous digest for manual recovery using the same deploy command. Rollback covers the workload specification after a failed image rollout. It cannot recover a first deployment, changes to data, secrets, network policies or the host. The deployment reads only the local K3s kubeconfig. No cluster access is granted to CI.

## Prepare a separate Linux host

Use a clean Ubuntu 24.04 VM with a private IPv4 interface, systemd, nftables, curl, Python 3, at least two cores and 3 GiB RAM. Use a private management console. Deny inbound traffic at the network boundary before setup. Preserve outbound DNS and HTTPS. Do not publish cluster API, kubelet, node ports, registry, Docker or overlay ports. Keep the OS patched. The installer adds a dedicated nftables table and systemd service for cluster ports. It leaves general host security and management access under operator control.

Copy this reviewed repository to `~/work` on the new machine, then run the following once on that machine.

```sh
cd ~/work
sudo scripts/bootstrap-linux --new-private-host
sudo k3s secrets-encrypt status
sudo nft list table inet private_guard
sudo k3s kubectl get nodes
```

Use the DOCR steps above for a separate host. Docker and Trivy are only needed locally for the offline lab build path. This is a single-node installation. For high availability, plan separate failure domains, backups and a restore test before migrating state.

## Recreate the Apple Silicon test VM

The local helper uses Lima 2.3.1 from `~/.local/share/cluster-workspace/bin` or the system PATH. VM data lives separately in `~/.local/share/pc-lab`. To create a fresh lab with that location empty, run the following on the Mac.

```sh
export PATH="$HOME/.local/share/cluster-workspace/bin:$PATH"
export LIMA_HOME="$HOME/.local/share/pc-lab"
limactl start --name=lab --tty=false ./cluster/ubuntu.yaml
scripts/lab sync
scripts/lab shell
```

Inside the guest, install build tools and verify the ARM64 scanner before running it.

```sh
set -eu
cd ~/work
sudo apt-get update
sudo apt-get install -y --no-install-recommends nftables docker.io docker-buildx
sudo scripts/bootstrap-linux --new-private-host
curl -fsSL https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-ARM64.tar.gz -o trivy.tgz
echo 'fd74c0251b136a68532f1cdbe38c3a52c2da1b4f11b0b81f643babfbc36ca595  trivy.tgz' | sha256sum -c -
tar -xzf trivy.tgz trivy
sudo install -m 755 trivy /usr/local/bin/trivy
sudo scripts/lab-release preflight
sudo scripts/verify-lab --rollback-test
```

After a restart, check `scripts/lab status` and inspect the Mac's live listeners with `lsof -nP -iTCP -sTCP:LISTEN`. Lima management should bind only to loopback. If it forwards application or cluster ports, stop the VM and inspect the explicit ignore rules. Never attach this lab to production data, a device sync relay, an existing Kubernetes installation or a live service account.
