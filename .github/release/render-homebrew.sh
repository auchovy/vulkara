#!/usr/bin/env bash
# render-homebrew.sh <sign-macos dir> <build-archives dir> <tap dir>: writes Formula vulkara-v2.rb with the
# hashes of the signed macOS and the Linux archives.
. "$(dirname "$0")/lib.sh"

macos=$1 archives=$2 tap=$3
sum() { sha256 "$1" | cut -c1-64; }
base="https://opencode.ai/files/bin/$VULKARA_VERSION"
cat > "$tap/vulkara-v2.rb" <<FORMULA
# typed: false
# frozen_string_literal: true

class VulkaraV2 < Formula
  desc "Vulkara V2 - the AI coding agent for the terminal"
  homepage "https://github.com/anomalyco/opencode"
  version "$VULKARA_VERSION"
  license "MIT"

  depends_on "ripgrep"
  conflicts_with "opencode", because: "both install an vulkara binary"

  on_macos do
    if Hardware::CPU.arm?
      url "$base/vulkara-darwin-arm64.zip"
      sha256 "$(sum "$macos/vulkara-darwin-arm64.zip")"
    else
      url "$base/vulkara-darwin-x64-baseline.zip"
      sha256 "$(sum "$macos/vulkara-darwin-x64-baseline.zip")"
    end
  end

  on_linux do
    if Hardware::CPU.arm?
      url "$base/vulkara-linux-arm64.tar.gz"
      sha256 "$(sum "$archives/vulkara-linux-arm64.tar.gz")"
    else
      url "$base/vulkara-linux-x64-baseline.tar.gz"
      sha256 "$(sum "$archives/vulkara-linux-x64-baseline.tar.gz")"
    end
  end

  def install
    bin.install "opencode"
  end
end
FORMULA
cat "$tap/vulkara-v2.rb"
