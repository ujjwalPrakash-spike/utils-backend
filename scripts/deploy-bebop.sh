#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

backend_repo="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
frontend_repo="$(cd -- "$backend_repo/../dockstation-frontend" && pwd)"
runtime="$HOME/.local/share/dockstation"
env_file="$HOME/.config/dockstation/env"
backend_unit=dockstation-backend.service
frontend_unit=dockstation-frontend.service
container=dockstation-daily-postgres
daily_db=dockstation_daily

die() { printf '%s\n' "$*" >&2; exit 1; }

mode="${1:---check}"
[[ "$mode" == --check || "$mode" == --deploy || "$mode" == --deploy-with-ce-migration ]] ||
  die "Usage: $0 [--check|--deploy|--deploy-with-ce-migration]"
[[ -r "$env_file" ]] || die "Dockstation's environment file is unavailable."
[[ -d "$runtime/releases" && -d "$runtime/backups" ]] || die "Dockstation's installed runtime is unavailable."
[[ -w "$runtime" && -w "$runtime/releases" && -w "$runtime/backups" ]] ||
  die "Dockstation's runtime is read-only. Run this from Bebop's regular terminal."

for app in "$backend_repo" "$frontend_repo"; do
  git -C "$app" diff --quiet HEAD -- || die "Commit the tracked changes in $app first."
done
previous_backend="$(readlink -e -- "$runtime/current-backend")"
previous_frontend="$(readlink -e -- "$runtime/current-frontend")"
[[ "$previous_backend" == "$runtime/releases/"*/backend && "$previous_frontend" == "$runtime/releases/"*/frontend ]] ||
  die "The current release pointers do not point to installed releases."
needs_migration=false
if ! diff -qr -- "$previous_backend/drizzle" "$backend_repo/drizzle"; then
  [[ "$mode" == --deploy-with-ce-migration ]] ||
    die "For the tested CE migration, run this script with --deploy-with-ce-migration."
  diff -qr --exclude=_journal.json --exclude=0009_ce_session_revisions.sql --exclude=0009_snapshot.json \
    -- "$previous_backend/drizzle" "$backend_repo/drizzle" ||
    die "Existing migration files must match the installed release."
  test -s "$backend_repo/drizzle/0009_ce_session_revisions.sql"
  test -s "$backend_repo/drizzle/meta/0009_snapshot.json"
  node - "$previous_backend/drizzle/meta/_journal.json" "$backend_repo/drizzle/meta/_journal.json" <<'JS'
const fs = require('node:fs');
const [installedPath, candidatePath] = process.argv.slice(2);
const installed = JSON.parse(fs.readFileSync(installedPath, 'utf8'));
const candidate = JSON.parse(fs.readFileSync(candidatePath, 'utf8'));
const appended = candidate.entries.pop();
if (appended?.tag !== '0009_ce_session_revisions' || JSON.stringify(candidate) !== JSON.stringify(installed)) {
  throw new Error('The candidate must append only the tested CE migration.');
}
JS
  needs_migration=true
fi

# The shell must be able to reach the existing local services before any release
# is built or the backup is attempted.
set -a
# shellcheck disable=SC1090
source "$env_file"
set +a
[[ "${POSTGRES_DB:-}" == "$daily_db" && -n "${POSTGRES_USER:-}" ]] ||
  die "Dockstation's environment does not identify the expected daily database."
[[ "$(docker inspect --format '{{.State.Running}}' "$container")" == true ]] ||
  die "The daily PostgreSQL container is not running."
systemctl --user is-active --quiet "$backend_unit"
systemctl --user is-active --quiet "$frontend_unit"

backend_rev="$(git -C "$backend_repo" rev-parse --short HEAD)"
frontend_rev="$(git -C "$frontend_repo" rev-parse --short HEAD)"
printf 'Ready to install backend %s and frontend %s.\n' "$backend_rev" "$frontend_rev"
[[ "$mode" != --check ]] || exit 0

exec 9>"$runtime/deploy.lock"
flock -n 9 || die "A Dockstation deployment is already in progress."

stamp="$(date +%Y%m%d-%H%M%S)"
release="$(mktemp -d "$runtime/releases/${backend_rev}_${frontend_rev}_${stamp}_XXXXXX")"
backup="$runtime/backups/dockstation_daily_${stamp}_${release##*_}.dump"
backup_partial="$backup.partial"
switched=false
services_stopped=false
migrated=false

point_release() {
  local pointer="$1" target="$2"
  ln -s -- "$target" "${pointer}.next.$$" &&
    mv -Tf -- "${pointer}.next.$$" "$pointer"
}

on_exit() {
  local status="$?"
  trap - EXIT
  if (( status != 0 )); then
    rm -f -- "$backup_partial" "$runtime/release-info.next.$$" \
      "$runtime/current-backend.next.$$" "$runtime/current-frontend.next.$$"
    if [[ "$switched" == true ]]; then
      printf 'Deployment failed. Restoring the previous application release.\n' >&2
      if ! (point_release "$runtime/current-backend" "$previous_backend" &&
        point_release "$runtime/current-frontend" "$previous_frontend" &&
        systemctl --user restart "$backend_unit" "$frontend_unit"); then
        printf 'Automatic application rollback failed. Check the Dockstation user units.\n' >&2
      fi
    elif [[ "$services_stopped" == true ]]; then
      systemctl --user start "$backend_unit" "$frontend_unit" ||
        printf 'Could not restart the previous application release. Check the Dockstation user units.\n' >&2
    fi
    if [[ "$migrated" == true ]]; then
      printf 'The CE migration committed. The pre-migration backup is %s.\n' "$backup" >&2
    fi
  fi
  exit "$status"
}
trap on_exit EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

printf 'Building candidate release…\n'
mkdir -- "$release/backend" "$release/frontend"
(
  cd -- "$backend_repo"
  npm run build
  cp -a -- dist package.json package-lock.json drizzle "$release/backend/"
)
(
  cd -- "$frontend_repo"
  npm run build
  cp -a -- .next public package.json package-lock.json next.config.ts "$release/frontend/"
)
for app in backend frontend; do
  (cd -- "$release/$app" && npm ci --omit=dev)
done
test -s "$release/backend/dist/src/main.js"
test -s "$release/frontend/.next/BUILD_ID"
diff -qr -- "$backend_repo/drizzle" "$release/backend/drizzle"
git -C "$backend_repo" diff --quiet HEAD -- || die "Backend source changed during the build."
git -C "$frontend_repo" diff --quiet HEAD -- || die "Frontend source changed during the build."
[[ "$(git -C "$backend_repo" rev-parse --short HEAD)" == "$backend_rev" &&
   "$(git -C "$frontend_repo" rev-parse --short HEAD)" == "$frontend_rev" &&
   "$(readlink -e -- "$runtime/current-backend")" == "$previous_backend" &&
   "$(readlink -e -- "$runtime/current-frontend")" == "$previous_frontend" ]] ||
  die "A source commit or installed release changed during the build."

if [[ "$needs_migration" == true ]]; then
  test -s "$release/backend/dist/src/database/migrate.js"
  services_stopped=true
  systemctl --user stop "$frontend_unit" "$backend_unit"
fi

printf 'Taking and verifying a backup of %s…\n' "$daily_db"
docker exec "$container" pg_dump --format=custom --username="$POSTGRES_USER" \
  --dbname="$daily_db" > "$backup_partial"
test -s "$backup_partial"
# Decode the entire archive. Omitting --dbname makes pg_restore write SQL to
# a file rather than establishing a database connection.
docker exec -i "$container" pg_restore --file=/dev/null < "$backup_partial"
mv -- "$backup_partial" "$backup"
printf 'Verified backup: %s\n' "$backup"

if [[ "$needs_migration" == true ]]; then
  printf 'Applying the CE database migration…\n'
  (cd -- "$release/backend" && node dist/src/database/migrate.js "$daily_db")
  migrated=true
fi

switched=true
point_release "$runtime/current-backend" "$release/backend"
point_release "$runtime/current-frontend" "$release/frontend"
systemctl --user restart "$backend_unit" "$frontend_unit"

ready=false
for ((attempt = 1; attempt <= 30; attempt++)); do
  backend_status="$(curl --silent --max-time 2 --output /dev/null --write-out '%{http_code}' http://127.0.0.1:43171/auth/me || true)"
  if [[ "$backend_status" == 200 || "$backend_status" == 401 ]] &&
    curl --silent --fail --max-time 2 --output /dev/null http://127.0.0.1:43170/; then
    ready=true
    break
  fi
  sleep 1
done
[[ "$ready" == true ]] || die "The candidate release did not pass both health checks."
printf 'BACKEND_REV=%s\nFRONTEND_REV=%s\n' "$backend_rev" "$frontend_rev" > "$runtime/release-info.next.$$"
mv -Tf -- "$runtime/release-info.next.$$" "$runtime/release-info"
switched=false
printf 'Dockstation deployed: backend %s / frontend %s.\n' "$backend_rev" "$frontend_rev"
