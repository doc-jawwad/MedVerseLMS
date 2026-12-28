#!/bin/bash
# Run as medverse, never root. Input is an archived, reviewed Git commit.
set -euo pipefail
umask 027
[[ $(id -un) == medverse && $# == 3 && $1 =~ ^[0-9a-f]{40}$ && $3 =~ ^[0-9a-f]{64}$ ]] || exit 2
archive=$(realpath -e "$2")
[[ $(sha256sum "$archive" | cut -d' ' -f1) == "$3" ]]
[[ $(git get-tar-commit-id < "$archive") == "$1" ]]
base=/opt/medverse
exec 9>"$base/deploy-status/build.lock"
flock -n 9
(( $(df -Pk "$base" | awk 'END{print $4}') > 4194304 ))
id="$(date -u +%Y%m%d%H%M%S)-${1:0:12}"
dir="$base/releases/$id"
mkdir "$dir"
cd "$dir"
tar --no-same-owner -xf "$archive"
printf '%s\n' "$1" > RELEASE_COMMIT
npm ci --ignore-scripts --no-audit --no-fund
node scripts/patch-sonner-csp.mjs
node --experimental-strip-types --import ./tests/unit/shims/register-server-only.mjs --test --test-concurrency=1 tests/unit/ospe-*.test.ts
set -a
source /etc/medverse/nextjs.env
source /etc/medverse/next-build.env
set +a
: "${NEXT_SERVER_ACTIONS_ENCRYPTION_KEY:?missing shared build key}"
export NEXT_DEPLOYMENT_ID="$id" NEXT_TELEMETRY_DISABLED=1
nice -n 12 npm run build
test -s .next/BUILD_ID
node -e 'const c=require("./.next/required-server-files.json").config,m=require("./.next/server/server-reference-manifest.json");if(c.deploymentId!==process.env.NEXT_DEPLOYMENT_ID||m.encryptionKey!==process.env.NEXT_SERVER_ACTIONS_ENCRYPTION_KEY) process.exit(1)'
printf "NEXT_DEPLOYMENT_ID=%s\n" "$id" > RELEASE_ENV
echo "$id" > RELEASE_READY
echo "Ready for promotion: $id"
