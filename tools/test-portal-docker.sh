#!/usr/bin/env bash
set -euo pipefail

root="$(mktemp -d)"
image="fmweb-smoke:$(basename "$root" | tr '[:upper:]' '[:lower:]')"
container=''
cleanup() {
  if [[ -n "$container" ]]; then docker rm -f "$container" >/dev/null; fi
  docker image rm "$image" >/dev/null 2>&1 || true
  rm -rf -- "$root"
}
trap cleanup EXIT

# Use the shipped template sources and leave npm ci to verify the standalone lock.
node extension/scripts/build-fmweb-template.mjs "$root/portal"
portal="$root/portal"
mv "$portal/shared" "$portal/runtime-next/shared"
node --input-type=module - "$portal/runtime-next" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const runtime = process.argv[2];
const monorepoTools = [
  '@eslint/js', '@typescript-eslint/parser', '@typescript-eslint/eslint-plugin',
  'eslint', 'eslint-config-prettier', 'globals'
];
const readManifest = (file) => {
  const pkg = JSON.parse(readFileSync(file, 'utf8'));
  for (const tool of monorepoTools) delete pkg.devDependencies[tool];
  return pkg;
};
const manifest = path.join(runtime, 'package.json');
const pkg = readManifest(manifest);
pkg.scripts.build = 'next build';
delete pkg.scripts.lint;
delete pkg.scripts['test:coverage'];
pkg.dependencies['@fmweb/shared'] = 'file:./shared';
writeFileSync(manifest, JSON.stringify(pkg));
const sharedManifest = path.join(runtime, 'shared/package.json');
const shared = readManifest(sharedManifest);
writeFileSync(sharedManifest, JSON.stringify({
  ...shared, main: 'src/index.ts', types: 'src/index.ts', scripts: {}
}));
NODE
mkdir "$portal/intakes" "$portal/intake-layouts"
printf '%s\n' '{"version":"1","environmentId":"synthetic"}' > "$portal/portal.meta.json"
printf '%s\n' '{"version":1,"workspaces":[]}' > "$portal/workspaces.json"
printf '%s\n' '{"version":1,"intakes":{}}' > "$portal/intake-embeddings.json"

docker build -f "$portal/runtime-next/Dockerfile" -t "$image" "$portal"
container="$(docker run -d --network none \
  -e FMWEB_DATA_API_URL=http://127.0.0.1:3001/fmi/data/vLatest \
  -e FMWEB_DATA_DATABASE=Synthetic -e FMWEB_DATA_USERNAME=synthetic -e FMWEB_DATA_PASSWORD=synthetic \
  -e FMWEB_BUILD_RELEASE_VERSION=1 "$image")"

if ! docker exec "$container" node --input-type=module -e '
  import assert from "node:assert/strict";
  import { readFileSync } from "node:fs";
  import { setTimeout } from "node:timers/promises";
  assert.notEqual(process.getuid(), 0, "the portal must run as a non-root user");
  assert.deepEqual(JSON.parse(readFileSync("/portal/workspaces.json", "utf8")), { version: 1, workspaces: [] });
  assert.deepEqual(JSON.parse(readFileSync("/portal/intake-embeddings.json", "utf8")), { version: 1, intakes: {} });
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const response = await fetch("http://127.0.0.1:3000/api/health", {
      signal: AbortSignal.timeout(1000)
    }).catch(() => undefined);
    if (response) {
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { ok: true, version: "1" });
      process.exit(0);
    }
    await setTimeout(1000);
  }
  throw new Error("the portal did not answer its health check");
'; then
  docker logs "$container"
  exit 1
fi
