# Written by scripts/package-channels.mjs on each release. Do not edit by hand.
class RekordboxCompanion < Formula
  desc "MCP server for your Rekordbox DJ library"
  homepage "https://byw1.github.io/rekordbox-mcp/"
  url "https://github.com/byw1/rekordbox-mcp/releases/download/v0.4.0/rekordbox-companion.tgz"
  version "0.4.0"
  sha256 "959d3db7e08c6d0f429cfc233c5aba875cfc5e5bc6731a1d3f4a8740c6d40f0c"
  license "MIT"

  depends_on "node"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink libexec.glob("bin/*")
  end

  test do
    request = '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18",' \
              '"capabilities":{},"clientInfo":{"name":"brew","version":"1"}}}'
    assert_match "serverInfo", pipe_output(bin/"rekordbox-companion", "#{request}\n")
  end
end
