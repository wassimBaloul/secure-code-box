#!/usr/bin/env bash
# Downloads Firecracker and a guest kernel, then builds the guest root file system.
# Needs: curl, docker, sudo, mkfs.ext4 (e2fsprogs). Run from the repository root.
set -euo pipefail
trap 'echo "setup.sh failed at line $LINENO" >&2' ERR
ARCH="$(uname -m)"
OUT="${SCB_FC_DIR:-data/firecracker}"
mkdir -p "$OUT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [ ! -x "$OUT/firecracker" ]; then
  releases=https://github.com/firecracker-microvm/firecracker/releases
  version="$(basename "$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$releases/latest")")"
  echo "Firecracker $version"
  tmp="$(mktemp -d)"
  curl -fsSL "$releases/download/$version/firecracker-$version-$ARCH.tgz" | tar -xz -C "$tmp"
  install -m 0755 "$tmp"/release-*/firecracker-*-"$ARCH" "$OUT/firecracker"
  install -m 0755 "$tmp"/release-*/jailer-*-"$ARCH" "$OUT/jailer"
  rm -rf "$tmp"
  echo "$version" > "$OUT/VERSION"
fi

if [ ! -f "$OUT/vmlinux" ]; then
  if [ -n "${SCB_KERNEL_URL:-}" ]; then
    echo "Kernel from SCB_KERNEL_URL"
    curl -fSL "$SCB_KERNEL_URL" -o "$OUT/vmlinux"
  else
    version="$(cat "$OUT/VERSION")"
    major="${version#v}"; minor="${major#*.}"; minor="${minor%%.*}"; major="${major%%.*}"
    key=""
    # CI kernels are published per release series; try the newest series that has one.
    for m in $(seq "$minor" -1 8); do
      ci="v$major.$m"
      echo "Looking for a kernel in $ci"
      key="$(curl -fsS "http://spec.ccfc.min.s3.amazonaws.com/?prefix=firecracker-ci/$ci/$ARCH/vmlinux-&list-type=2" \
        | grep -oP "(?<=<Key>)(firecracker-ci/$ci/$ARCH/vmlinux-[0-9]+\.[0-9]+\.[0-9]{1,3})(?=</Key>)" \
        | sort -V | tail -1 || true)"
      [ -n "$key" ] && break
    done
    if [ -z "$key" ]; then
      echo "No guest kernel found. Download a vmlinux and run: SCB_KERNEL_URL=<url> bash $0" >&2
      exit 1
    fi
    echo "Kernel $key"
    curl -fSL "https://s3.amazonaws.com/spec.ccfc.min/$key" -o "$OUT/vmlinux"
  fi
fi

echo "Building the guest root file system"
docker build -q -t scb-guest "$HERE/guest" >/dev/null
rootdir="$(mktemp -d)"
cid="$(docker create scb-guest /init)"
docker export "$cid" | sudo tar -x -C "$rootdir"
docker rm "$cid" >/dev/null
# /dev entries used as mount points by the sandbox (the jail root is read-only)
sudo mkdir -p "$rootdir/dev" && sudo touch "$rootdir/dev/null" "$rootdir/dev/urandom"
rm -f "$OUT/rootfs.ext4"
truncate -s 256M "$OUT/rootfs.ext4"
sudo mkfs.ext4 -q -F -d "$rootdir" "$OUT/rootfs.ext4"

# The same files, outside /home, become the root of the nsjail sandbox so that both
# engines run the same Python. The jail cannot cross private folders such as /home.
SANDBOX_ROOT="${SCB_SANDBOX_ROOTFS:-/var/lib/securecodebox/rootfs}"
sudo mkdir -p "$(dirname "$SANDBOX_ROOT")"
sudo rm -rf "$SANDBOX_ROOT"
sudo mv "$rootdir" "$SANDBOX_ROOT"
sudo chown root:root "$SANDBOX_ROOT" && sudo chmod 755 "$SANDBOX_ROOT"
echo "Done:"; ls -lh "$OUT"; echo "Sandbox root: $SANDBOX_ROOT"
"$OUT/firecracker" --version | head -1
