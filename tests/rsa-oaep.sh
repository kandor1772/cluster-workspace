#!/bin/bash
# Run "bash rsa-oaep.sh" on the Mac with Cluster Control's lab VM running and
# cluster-lean installed. In Ubuntu, the same script runs just the OpenSSL test.
# This demo accepts no keys, files or ciphertext. Only the public test bytes
# and measurements return to the Mac. The Lean proof covers this run alone.
set -euo pipefail
umask 077
export LC_ALL=C
if (( $# )); then echo "Usage: bash rsa-oaep.sh" >&2; exit 2; fi

if [[ $(uname -s) == Darwin ]]; then
    export LIMA_HOME="$HOME/.local/share/pc-lab"
    unset SSH SSH_AUTH_SOCK LIMA_INSTANCE LIMA_SHELLENV_ALLOW
    lima="$HOME/.local/share/cluster-workspace/bin/limactl"
    checker="$HOME/.local/bin/cluster-lean"
    [[ -x "$lima" && -x "$checker" ]] || { echo "Install Cluster Control and cluster-lean first." >&2; exit 1; }
    recovered=$("$lima" shell --workdir=/home lab -- /bin/bash -s < "$0")

    # Never accept Lean source or commands from the guest. Decode 40 bytes of hex.
    if [[ ! $recovered =~ ^[0-9a-f]{80}$ ]]; then
        echo "Expected exactly 40 recovered bytes from Ubuntu." >&2
        exit 1
    fi
    bytes=$(printf '%s\n' "$recovered" | sed -E 's/(..)/0x\1, /g; s/, $//')
    report=$(mktemp -d "${TMPDIR:-/tmp}/cluster-oaep.XXXXXXXX")
    cat > "$report/RoundTrip.lean" <<LEAN
-- The original test message is ASCII, so each character is one byte.
def expected : List Nat :=
  "Cluster Control OpenSSL local self-test\n".toList.map Char.toNat
def recovered : List Nat := [$bytes]
theorem roundTrip : recovered = expected := by decide
#print axioms roundTrip
LEAN
    echo "Local certificate at $report/RoundTrip.lean"
    "$checker" "$report/RoundTrip.lean"
    exit 0
fi

[[ $(uname -s) == Linux && -n "${EPOCHREALTIME:-}" ]] ||
    { echo "Use Cluster Control on macOS or Linux with Bash 5 and OpenSSL 3." >&2; exit 1; }
# Single-run wall times include OpenSSL process startup and file I/O.
measure() {
    local label=$1 start end
    shift
    start=$EPOCHREALTIME
    "$@"
    end=$EPOCHREALTIME
    printf '%s took %d microseconds\n' "$label" "$(( ${end/./} - ${start/./} ))" >&2
}

work=$(mktemp -d /dev/shm/cluster-roundtrip.XXXXXXXX)
trap 'rm -f "$work"/{key.pem,pub.pem,plain,encrypted,recovered}; rmdir "$work"' EXIT
cd "$work"

openssl version >&2
printf '%s\n' 'Cluster Control OpenSSL local self-test' > plain
measure "Key generation" openssl genpkey -quiet -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out key.pem
openssl pkey -in key.pem -pubout -out pub.pem
oaep=(-pkeyopt rsa_padding_mode:oaep -pkeyopt rsa_oaep_md:sha256 -pkeyopt rsa_mgf1_md:sha256)
measure "Encryption" openssl pkeyutl -encrypt -pubin -inkey pub.pem -in plain -out encrypted "${oaep[@]}"
test "$(wc -c < encrypted)" -eq 256
measure "Decryption" openssl pkeyutl -decrypt -inkey key.pem -in encrypted -out recovered "${oaep[@]}"
cmp plain recovered
echo "RSA-2048 OAEP-SHA256 passed. The recovered test message matches byte for byte." >&2
od -An -v -tx1 recovered | tr -d '[:space:]'
printf '\n'
