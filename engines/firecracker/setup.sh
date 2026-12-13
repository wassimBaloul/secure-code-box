#!/usr/bin/env bash
# Downloads Firecracker and a guest kernel, then builds the guest root file system.
# Needs: curl, docker, sudo, mkfs.ext4 (e2fsprogs). Run from the repository root.
set -euo pipefail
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
  version="$(cat "$OUT/VERSION")"; ci="${version%.*}"
  key="$(curl -fsSL "http://spec.ccfc.min.s3.amazonaws.com/?prefix=firecracker-ci/$ci/$ARCH/vmlinux-&list-type=2" \
    | grep -oP "(?<=<Key>)(firecracker-ci/$ci/$ARCH/vmlinux-[0-9]+\.[0-9]+\.[0-9]{1,3})(?=</Key>)" | sort -V | tail -1)"
  echo "Kernel $key"
  curl -fsSL "https://s3.amazonaws.com/spec.ccfc.min/$key" -o "$OUT/vmlinux"
fi

echo "Building the guest root file system"
docker build -q -t scb-guest "$HERE/guest" >/dev/null
rootdir="$(mktemp -d)"
cid="$(docker create scb-guest /init)"
docker export "$cid" | sudo tar -x -C "$rootdir"
docker rm "$cid" >/dev/null
rm -f "$OUT/rootfs.ext4"
truncate -s 256M "$OUT/rootfs.ext4"
sudo mkfs.ext4 -q -F -d "$rootdir" "$OUT/rootfs.ext4"
sudo rm -rf "$rootdir"
echo "Done:"; ls -lh "$OUT"
"$OUT/firecracker" --version | head -1
