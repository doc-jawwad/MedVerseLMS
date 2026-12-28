#!/usr/bin/python3
"""Production-only, serialized, reversible Caddy cutovers. Run with sudo."""
import fcntl
import json
import os
import re
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

BASE = Path("/opt/medverse")
CURRENT = BASE / "current"
CONFIG = Path("/etc/caddy/Caddyfile")
ROUTE = CONFIG.with_name("medverse-app.caddy")
HOST = "lms.medversepk.com"
PORT = {"blue": 3000, "green": 3002}
UNIT = {"blue": "medverse-next.service", "green": "medverse-next-green.service"}
GRACE = 6 * 3600
ID = re.compile(r"[0-9]{14}-[a-f0-9]{12}")


def require(ok, why):
    if not ok:
        raise RuntimeError(why)


def run(*cmd, timeout=45):
    return subprocess.check_output(cmd, text=True, timeout=timeout).strip()


def atomic(path, text):
    tmp = path.with_suffix(".pending")
    tmp.write_text(text)
    tmp.chmod(0o644)
    tmp.replace(path)


def link(path, dest):
    tmp = path.with_suffix(".pending")
    tmp.unlink(missing_ok=True)
    tmp.symlink_to(dest)
    tmp.replace(path)


def release(slot):
    result = (BASE / slot).resolve(strict=True)
    require(result.parent == BASE / "releases", "Unexpected slot path")
    return result


def version(path):
    value = json.loads((path / ".next/required-server-files.json").read_text())["config"].get("deploymentId")
    require(value is None or ID.fullmatch(value), "Unexpected deployment ID")
    return value


def active():
    slot = ROUTE.read_text().splitlines()[0].split()[-1]
    require(slot in PORT and release(slot) == CURRENT.resolve(strict=True), "Current link and proxy disagree")
    return slot


def other(slot):
    return "green" if slot == "blue" else "blue"


def assets(slot):
    static = release(slot) / ".next/static"
    return {p.relative_to(static).as_posix() for p in static.rglob("*") if p.is_file()}


def render(slot, previous=None):
    # Only the app fallback is imported. Auth, REST, staging and other sites stay separate.
    lines = [f"# active {slot}", "route {"]
    def upstream(target, matcher=""):
        lines.extend([f"  reverse_proxy {matcher}127.0.0.1:{PORT[target]} {{",
                      "    header_up Host {host}", "    header_up X-Forwarded-Host {host}",
                      "    header_up X-Forwarded-Proto https",
                      f"    header_down X-MedVerse-Slot {target}", "  }"])
    if previous:
        # Some boot scripts and styles have no dpl even in a versioned build.
        # Route only names missing from the new build to the previous process.
        missing = sorted(assets(previous) - assets(slot))
        if missing:
            require(all(re.fullmatch(r"[a-zA-Z0-9_.~/-]+", f) for f in missing), "Unsupported asset path")
            lines.append("  @priorFiles path " + " ".join("/_next/static/" + f for f in missing))
            upstream(previous, "@priorFiles ")
        old = version(release(previous))
        if old:
            lines.extend([f"  @oldClient header X-Deployment-Id {old}",
                          f"  @oldAsset query dpl={old}"])
            upstream(previous, "@oldClient ")
            upstream(previous, "@oldAsset ")
        elif version(release(slot)):
            # First transition only, from the build without a deployment ID.
            for name, rule, exclude in [
                ("Action", "header Next-Action *", "header X-Deployment-Id *"),
                ("Rsc", "header RSC 1", "header X-Deployment-Id *"),
            ]:
                lines.extend([f"  @legacy{name} {{", f"    {rule}", f"    not {exclude}", "  }"])
                upstream(previous, f"@legacy{name} ")
    upstream(slot)
    return "\n".join(lines + ["}", ""])


def consistent():
    disk = json.loads(run("runuser", "-u", "caddy", "--", "caddy", "adapt", "--config", CONFIG))
    with urllib.request.urlopen("http://127.0.0.1:2019/config/", timeout=5) as response:
        require(json.load(response) == disk, "Caddy runtime drift; reconcile before deploying")


def reload_proxy():
    run("runuser", "-u", "caddy", "--", "caddy", "validate", "--config", CONFIG)
    run("systemctl", "reload", "caddy")
    consistent()


def probe(slot, origin=False, client=None):
    url = f"https://{HOST}" if origin else f"http://127.0.0.1:{PORT[slot]}"
    cmd = ["curl", "-fsS", "--max-time", "8", "--noproxy", "*"]
    if origin:
        # Force the origin on loopback. Cloudflare Origin CA is not in the public trust store.
        cmd += ["-k", "--resolve", f"{HOST}:443:127.0.0.1"]
    if client:
        cmd += ["-H", "X-Deployment-Id: " + client]
    health = run(*cmd, "-i", url + "/api/health")
    require('"ok":true' in health, "Health check failed")
    if not origin:
        # Pass the credential through stdin to curl, never argv or the public proxy.
        ready = run("runuser", "-u", "medverse", "--", "/bin/bash", "-ec",
                    'source /etc/medverse/nextjs.env; printf "Authorization: Bearer %s\\n" "${CRON_SECRET:?}" | '
                    'curl -fsS --noproxy "*" --max-time 7 -H @- "$1/api/health/ready"', "probe", url)
        require(json.loads(ready).get("ok") is True, "Database API not ready")
    if origin:
        require("x-medverse-slot: " + slot in health.lower(), "Wrong upstream")
    if not client:
        html = run(*cmd, url + "/login")
        require('name="password"' in html, "Login check failed")
        expected = version(release(slot))
        if expected:
            require(f'data-dpl-id="{expected}"' in html, "Next runtime missing release ID")
        check_assets(cmd, url, html)
        run(*cmd, "-o", "/dev/null", url + "/pdf.worker.min.mjs?v=legacy-4.10.38")


def check_assets(cmd, url, html):
    paths = set(re.findall(r'(?:src|href)="(/_next/static/[^"]+\.(?:js|css)(?:\?[^"]*)?)"', html))
    require(any(".js" in p for p in paths) and any(".css" in p for p in paths), "No boot assets")
    subprocess.run([*cmd, "--parallel", "--parallel-max", "4", "--fail-early", "--globoff",
                    *(url + p for p in paths)], stdout=subprocess.DEVNULL, check=True, timeout=25)


def warm(slot):
    for _ in range(20):
        try:
            probe(slot)
            return
        except (RuntimeError, subprocess.CalledProcessError):
            time.sleep(1)
    raise RuntimeError("Candidate did not become ready")


def switch(old, new):
    require(release(old) != release(new), "Same release in both slots")
    probe(old, True)
    warm(new)
    consistent()
    prior = ROUTE.read_text()
    try:
        atomic(ROUTE, render(new, old))
        reload_proxy()
        for _ in range(3):
            probe(new, True)
        check_assets(["curl", "-kfsS", "--noproxy", "*", "--max-time", "8", "--resolve",
                      f"{HOST}:443:127.0.0.1"], f"https://{HOST}",
                     run("curl", "-fsS", "--max-time", "8", f"http://127.0.0.1:{PORT[old]}/login"))
        previous = version(release(old))
        if previous:
            probe(old, True, previous)
        if version(release(new)):
            probe(new, True, version(release(new)))
        link(CURRENT, release(new))
    except BaseException:
        atomic(ROUTE, prior)
        reload_proxy()
        link(CURRENT, release(old))
        probe(old, True)
        raise
    print(f"Live {new}: {release(new)}. Warm rollback {old}: {release(old)}.")


def retire(live, target):
    # Retire only the inactive build. Never interrupt an attempt from before the last switch.
    if (BASE / target).exists() and release(target) != release(live):
        since = int(ROUTE.stat().st_mtime) + 1
        require(time.time() - since >= GRACE, "Previous build still protected for six hours")
        sql = f"select count(*) from test_attempts where state='in_progress' and started_at <= to_timestamp({since})"
        require(run("runuser", "-u", "postgres", "--", "psql", "-XAt", "medverse", "-c", sql) == "0",
                "Pre-switch attempts still open")
    if ROUTE.read_text() != render(live):
        prior = ROUTE.read_text()
        try:
            atomic(ROUTE, render(live))
            reload_proxy()
            probe(live, True)
        except BaseException:
            atomic(ROUTE, prior)
            reload_proxy()
            raise
    if (BASE / target).exists():
        for _ in range(60):
            if not run("ss", "-Hnt", "state", "established", "sport", "=", f":{PORT[target]}"):
                break
            time.sleep(1)
        else:
            raise RuntimeError("Inactive upstream is still draining")
        run("systemctl", "stop", UNIT[target], timeout=100)


def promote(live, name):
    require(ID.fullmatch(name), "Use the release ID printed by medverse-build")
    candidate = BASE / "releases" / name
    require(candidate.resolve(strict=True) == candidate and candidate != release(live), "Invalid release")
    require((candidate / "RELEASE_READY").read_text().strip() == name and version(candidate) == name,
            "Missing completed versioned build")
    require((candidate / "RELEASE_COMMIT").read_text().strip()[:12] == name.split("-")[1], "Wrong SHA")
    require((candidate / "RELEASE_ENV").read_text().strip() == "NEXT_DEPLOYMENT_ID=" + name,
            "Missing runtime deployment ID")
    target = other(live)
    probe(live, True)
    retire(live, target)
    link(BASE / target, candidate)
    run("systemctl", "enable", "--now", UNIT[target])
    switch(live, target)


def main(args):
    require(os.geteuid() == 0, "Run with sudo")
    os.chdir("/")
    with open("/run/medverse-release.lock", "w") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        consistent()
        live = active()
        if args == ["status"]:
            probe(live)
            probe(live, True)
            print(live, release(live))
        elif args == ["rollback"]:
            require(ROUTE.read_text() == render(live, other(live)), "No verified warm rollback")
            switch(live, other(live))
        elif len(args) == 2 and args[0] == "promote":
            promote(live, args[1])
        else:
            raise SystemExit("Usage: medverse-release status | promote RELEASE_ID | rollback")


if __name__ == "__main__":
    main(sys.argv[1:])
