#!/usr/bin/env bash
set -euo pipefail
exec > >(tee -a /workspace/progress.log) 2>&1

cd /workspace

echo "==> Linking pre-built node_modules"
rm -rf /workspace/node_modules
ln -s /node_modules /workspace/node_modules

echo 'PROGRESS {"step":"building","message":"Bundling widget…"}'
echo "==> Running vite build"
node_modules/.bin/vite build

echo "==> Copying manifest"
node scripts/copy-manifest.mjs

echo "==> Verifying build output"
if [ ! -f dist/widget.js ] || [ ! -f dist/manifest.json ]; then
  echo "ERROR: build did not produce expected output files" >&2
  exit 1
fi

echo "==> Build step complete"
