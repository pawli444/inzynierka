#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(uname -m)" != x86_64 ]]; then
  echo 'This installer supports Linux x86_64. Install Gitleaks and Trivy manually on other platforms.' >&2
  exit 1
fi

security_bin_dir="${NUTRIPLAN_SECURITY_BIN_DIR:-${XDG_CACHE_HOME:-$HOME/.cache}/nutriplan-security/bin}"
security_tmp_dir="$(mktemp -d)"
trap 'rm -rf "$security_tmp_dir"' EXIT
mkdir -p "$security_bin_dir"

install_tool() {
  local tool_name="$1" download_url="$2" checksum="$3"
  curl --fail --silent --show-error --location "$download_url" -o "$security_tmp_dir/archive.tar.gz"
  printf '%s  %s\n' "$checksum" "$security_tmp_dir/archive.tar.gz" | sha256sum --check --status
  tar -xzf "$security_tmp_dir/archive.tar.gz" -C "$security_tmp_dir" "$tool_name"
  install -m 0755 "$security_tmp_dir/$tool_name" "$security_bin_dir/$tool_name"
  "$security_bin_dir/$tool_name" version 2>/dev/null || "$security_bin_dir/$tool_name" --version
}

install_tool gitleaks \
  'https://github.com/gitleaks/gitleaks/releases/download/v8.30.1/gitleaks_8.30.1_linux_x64.tar.gz' \
  '551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb'
install_tool trivy \
  'https://github.com/aquasecurity/trivy/releases/download/v0.76.2/trivy_0.76.2_Linux-64bit.tar.gz' \
  'bc0fc726e017b8927a62b2d3531d7a84ee01769daf5c99ed866dced54089fdbf'
printf 'Security tools installed in %s\n' "$security_bin_dir"
