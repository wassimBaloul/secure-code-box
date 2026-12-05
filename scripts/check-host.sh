#!/usr/bin/env bash
# Read-only check of the prerequisites of the isolation engines.
fail=0
ok()   { echo "[ OK ] $1"; }
ko()   { echo "[FAIL] $1"; fail=1; }
warn() { echo "[WARN] $1"; }

[ "$(uname -s)" = "Linux" ] && ok "Linux $(uname -r)" || ko "Linux is required"
grep -qE 'vmx|svm' /proc/cpuinfo 2>/dev/null && ok "CPU virtualization flags" \
  || warn "No vmx/svm flag (normal on ARM)"
if [ ! -e /dev/kvm ]; then ko "/dev/kvm is missing (Firecracker cannot run)"
elif [ -r /dev/kvm ] && [ -w /dev/kvm ]; then ok "/dev/kvm is accessible"
else ko "/dev/kvm exists but this user cannot read and write it"
fi
[ -f /sys/fs/cgroup/cgroup.controllers ] && ok "cgroups v2" || ko "cgroups v2 not mounted"
grep -q '^Seccomp' /proc/self/status 2>/dev/null && ok "seccomp" || ko "seccomp unavailable"
[ -e /proc/self/ns/user ] && ok "user namespaces present" || ko "user namespaces unavailable"
for bin in node python3; do
  command -v "$bin" >/dev/null && ok "$bin found" || ko "$bin not found"
done
for bin in nsjail firecracker jailer; do
  command -v "$bin" >/dev/null && ok "$bin found" || warn "$bin not installed (needed in part 4)"
done
exit $fail
