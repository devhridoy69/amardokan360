#!/bin/bash
# AmarDokan360 cPanel Git deployment.
# Copies the repo into the Node.js application root:
#   backend/src       -> $DEST/src
#   backend/scripts   -> $DEST/scripts
#   database          -> $DEST/database
#   frontend/public   -> $DEST/public  (index.html built from repo index.html)
#   deploy/app.js     -> $DEST/app.js        (Passenger startup file)
#   deploy/package.json -> $DEST/package.json (root dependencies)
# Preserved, never touched: $DEST/.env, $DEST/node_modules, $DEST/tmp
# Overrides for local simulation: DEPLOY_SRC, DEPLOY_DEST, SKIP_NPM=1
set -eu

SRC="${DEPLOY_SRC:-$(cd "$(dirname "$0")/.." && pwd)}"
DEST="${DEPLOY_DEST:-$HOME/amardokan360}"

case "$DEST" in
  ""|"/"|"/home"|"$HOME"|"$SRC")
    echo "Refusing unsafe DEPLOY_DEST: $DEST" >&2; exit 1 ;;
esac
[ -d "$SRC/backend/src" ] || { echo "backend/src not found in $SRC" >&2; exit 1; }
[ -d "$SRC/frontend/public" ] || { echo "frontend/public not found in $SRC" >&2; exit 1; }

echo "Deploying AmarDokan360"
echo "  from: $SRC"
echo "  to:   $DEST"
mkdir -p "$DEST" "$DEST/tmp"

# Sync one managed directory (stale files removed inside it only).
sync_dir() {
  _from="$1"; _to="$2"
  mkdir -p "$_to"
  if command -v rsync >/dev/null 2>&1; then
    rsync -a --delete --exclude '.env' --exclude 'node_modules' "$_from/" "$_to/"
  else
    rm -rf "$_to"
    mkdir -p "$_to"
    cp -a "$_from/." "$_to/"
  fi
}

sync_dir "$SRC/backend/src"     "$DEST/src"
sync_dir "$SRC/backend/scripts" "$DEST/scripts"
sync_dir "$SRC/database"        "$DEST/database"
sync_dir "$SRC/frontend/public" "$DEST/public"

# Frontend entry: repo-root index.html is the approved demo UI source of
# truth; inject the API layer like frontend/scripts/sync-demo.mjs does.
# Fall back to the prebuilt frontend/public/app.html when absent.
if [ -f "$SRC/index.html" ] && grep -q 'AmarDokan360' "$SRC/index.html"; then
  sed "s/connect-src 'self'/connect-src 'self' https: http:/" \
    "$SRC/index.html" > "$DEST/public/index.html"
  if ! grep -q 'api-client.js' "$DEST/public/index.html"; then
    # Insert config + api-client before the last </body>
    VER=$( (cat "$DEST/public/api-client.js" "$DEST/public/config.js" 2>/dev/null; date +%s) | sha1sum 2>/dev/null | cut -c1-10); [ -n "$VER" ] || VER=$(date +%s)
    awk -v v="$VER" '/<\/body>/ && !done {print "<script src=\"/config.js?v=" v "\"></script>"; print "<script src=\"/api-client.js?v=" v "\"></script>"; done=1} {print}' \
      "$DEST/public/index.html" > "$DEST/public/.index.tmp"
    mv "$DEST/public/.index.tmp" "$DEST/public/index.html"
  fi
  echo "  public/index.html built from repo index.html + API layer"
elif [ -f "$DEST/public/app.html" ]; then
  cp "$DEST/public/app.html" "$DEST/public/index.html"
  echo "  public/index.html copied from frontend/public/app.html"
fi
rm -f "$DEST/public/app.html"

# App-root startup + dependencies (templates live in deploy/ so a root
# package.json never disturbs the Vercel demo deployment of this repo).
cp "$SRC/deploy/app.js"       "$DEST/app.js"
cp "$SRC/deploy/package.json" "$DEST/package.json"
[ -f "$SRC/deploy/package-lock.json" ] && cp "$SRC/deploy/package-lock.json" "$DEST/package-lock.json"
[ -f "$SRC/deploy/env.example" ] && cp "$SRC/deploy/env.example" "$DEST/.env.example"
# .env and node_modules are deliberately left exactly as they are.

# Install production dependencies when the cPanel Node virtualenv exists.
# First deploy: create the Node app in cPanel, then use "Run NPM Install"
# once; later deploys pick the virtualenv up automatically here.
if [ "${SKIP_NPM:-0}" = "1" ]; then
  echo "  npm install skipped (SKIP_NPM=1)"
else
  ACTIVATE=""
  for v in 22 24 20; do
    if [ -f "$HOME/nodevenv/amardokan360/$v/bin/activate" ]; then
      ACTIVATE="$HOME/nodevenv/amardokan360/$v/bin/activate"; break
    fi
  done
  if [ -n "$ACTIVATE" ]; then
    echo "  npm install (nodevenv: $ACTIVATE)"
    # shellcheck disable=SC1090
    ( set +u; . "$ACTIVATE"; set -u; cd "$DEST" && npm install --omit=dev --no-audit --no-fund )
  elif command -v npm >/dev/null 2>&1 && [ -n "${DEPLOY_ALLOW_SYSTEM_NPM:-}" ]; then
    echo "  npm install (system npm)"
    ( cd "$DEST" && npm install --omit=dev --no-audit --no-fund )
  else
    echo "  npm install skipped: no cPanel nodevenv yet."
    echo "  -> Create the Node.js app in cPanel, then click Run NPM Install."
  fi
fi

# Passenger restart signal.
mkdir -p "$DEST/tmp"
touch "$DEST/tmp/restart.txt"
echo "Deploy done. Restart signalled via tmp/restart.txt"
[ -f "$DEST/.env" ] || echo "NOTE: $DEST/.env missing - set env vars in cPanel or copy .env.example to .env and fill real values."
