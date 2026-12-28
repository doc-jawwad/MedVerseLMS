# Production app releases

Use this procedure for every production app change. It keeps live exams on their independent PostgREST route. Schema changes still require separate approval and a migration compatible with both app versions. Do not combine a destructive schema change with an app switch.

## Release

1. From a clean checkout of the reviewed commit, run the following in PowerShell. Use the same terminal for both steps.

```powershell
$revision = git rev-parse HEAD
$archive = Join-Path $env:TEMP "medverse-$revision.tar"
git archive --format=tar --output=$archive $revision
$digest = (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash.ToLowerInvariant()
scp $archive "medverse-vps:deploy-$revision.tar"
ssh medverse-vps "medverse-build $revision ~/deploy-$revision.tar $digest"
```

2. Check that the build printed a release ID. Substitute that ID for RELEASE_ID below. Use a durable SSH session for promotion. Only one operator should change Caddy or deploy at a time.

```sh
sudo medverse-release status
sudo medverse-release promote RELEASE_ID
sudo medverse-release status
```

3. Check public health, login, an existing student tab and the changed workflows. Check Caddy and Next logs for new errors. Record release ID, version, evidence and rollback status under docs/validation. Remove the transferred archive. Retain both slot directories.

If verification fails and the previous version remains safe, run `sudo medverse-release rollback`. It checks the previous app, swaps routing back and preserves the other process. Do not roll back an incompatible schema. For an unplanned failure of the serving process, systemd restarts it. This procedure protects planned cutovers, not a host, database or network outage.

## How the switch works

- Blue uses medverse-next on loopback 3000. Green uses medverse-next-green on 3002. Systemd follows /opt/medverse/blue and /opt/medverse/green, never the moving current link. Public traffic goes through Caddy. Use the public health endpoint or medverse-release status to check the serving version. Port 3000 alone may be the standby.
- Caddy imports /etc/caddy/medverse-app.caddy only in the production app fallback. Auth and REST bypass the app completely. The operator checks the on-disk config against the admin API before changing it. Promotion validates and gracefully reloads Caddy, probes the selected slot and restores the old route on a failed check.
- Each build and its runtime use the same unique NEXT_DEPLOYMENT_ID (systemd loads RELEASE_ENV from the slot directory) and the protected host-only NEXT_SERVER_ACTIONS_ENCRYPTION_KEY in /etc/medverse/next-build.env. The first installation reused the deployed key. Preserve this file securely alongside the environment backups. Never log or commit its contents.
- Static filenames found only in the previous build go to that slot, even without a query string. The previous browser version is routed by x-deployment-id and dpl asset queries. The transition from unversioned clients also handles untagged Server Actions, RSC and static requests. The previous instance stays warm until reuse. Reuse is blocked for at least six hours and while any pre-switch attempt remains in progress. After that, very old tabs may need a refresh. If an urgent security fix requires retiring old code, coordinate a separate maintenance decision.
- Keep app storage, database contracts and job scripts compatible throughout overlap. Do not delete a slot target during disk cleanup. Do not stop PostgREST, Caddy or the active service for deployment. Avoid restarting Caddy to change routing.

## Host setup

The installed commands correspond to deploy/scripts/build-production.sh and medverse-release.py. Install as root-owned executable files in /usr/local/bin/medverse-build and /usr/local/sbin/medverse-release. Keep tools outside application release directories. Update them only from reviewed source. Install dependencies and build as medverse. Use Unix line endings.

For a recovery host with the original single 3000 upstream, restore the protected build environment first. Install the controller and run install-rolling.py as root once. It requires the original production block, backs up the Caddyfile and creates the blue pointer without restarting Node. Install deploy/systemd/medverse-next-blue.conf under /etc/systemd/system/medverse-next.service.d/blue.conf and deploy/systemd/medverse-next-green.service under /etc/systemd/system. Run systemctl daemon-reload. The first promotion enables green. A failed candidate leaves live traffic on the current slot. Resolve the underlying build or readiness issue before retrying.
