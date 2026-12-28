#!/usr/bin/python3
"""One-time installation over the original 3000-only production Caddyfile."""
import os
import runpy
from pathlib import Path

ctl = runpy.run_path("/usr/local/sbin/medverse-release")
config, route = ctl["CONFIG"], ctl["ROUTE"]
run, require = ctl["run"], ctl["require"]
os.chdir("/")
ctl["consistent"]()
require(not route.exists() and not Path("/opt/medverse/blue").exists(), "Already installed")
original = config.read_text()
start = original.index("https://lms.medversepk.com {")
end = original.index("\n}", start)
block = """		reverse_proxy 127.0.0.1:3000 {
			header_up Host {host}
			header_up X-Forwarded-Host {host}
			header_up X-Forwarded-Proto https
		}"""
require(original[start:end].count(block) == 1 and original.count(block) == 1, "Unexpected production proxy")
require(ctl["CURRENT"].resolve().parent == ctl["BASE"] / "releases", "Invalid current release")
ctl["probe"]("blue")
backup = config.with_name("Caddyfile.before-medverse-slots")
require(not backup.exists(), "Backup already exists")
ctl["atomic"](backup, original)
ctl["link"](ctl["BASE"] / "blue", ctl["CURRENT"].resolve())
ctl["atomic"](route, ctl["render"]("blue"))
try:
    ctl["atomic"](config, original.replace(block, "\t\timport /etc/caddy/medverse-app.caddy"))
    ctl["reload_proxy"]()
    ctl["probe"]("blue", True)
except BaseException:
    ctl["atomic"](config, original)
    ctl["reload_proxy"]()
    route.unlink()
    (ctl["BASE"] / "blue").unlink()
    raise
print("Original production process remains live on blue")
