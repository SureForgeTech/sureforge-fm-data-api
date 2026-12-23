# VSIX bundle size budget

The CI step `Enforce VSIX size budget` (in `.github/workflows/ci.yml`) caps the packaged VSIX. Current budget: **3 MiB** (`VSIX_BUDGET_BYTES`).

## Why

Marketplace download speed matters most on constrained networks (mobile tethers, corporate proxies, VPNs). The cap prevents accidental bloat: committing `node_modules`, leaving a large debug payload in the bundle, or adding a binary asset by mistake.

Measured 2026-12-10 after `npm run package:check`: about **2.373 MiB**, with about **0.62 MiB** of headroom against the 3 MiB cap. The exact byte count is not a stable number: the bundle embeds the nine-character git short SHA of the commit it was built from (`extension/scripts/esbuild-config.mjs`), so it moves by a few bytes with every commit — re-measure rather than compare figures. The cap still leaves little room for growth, so treat a large increase as a reason to trim first (see below) rather than to raise the cap. Of that payload, `extension/docs/marketplace/` is 1145080 bytes compressed — 46.6% — which makes it the largest single thing in the bundle, and most of it cannot be excluded (see "Trimming first").

## Raising the cap

If a legitimate need pushes the VSIX over the budget, raise `VSIX_BUDGET_BYTES` in its own pull request with a one-line reason in the commit message, for example:

```
ci(budget): raise VSIX cap to 4 MiB

The layout designer webview adds about 2 MB of assets; trimming to fit
under 3 MiB needs code splitting. Raise the cap for this release and
tighten it again after the split.
```

The cap lives in the workflow file, so it is reviewed like any other change. Update this page with the new number.

## Trimming first

Before raising it, ask whether the size is avoidable:

- Source maps are already external and excluded from the VSIX (`dist/**/*.map` in `.vscodeignore`); they are published as a release asset instead (see [RELEASE.md](./RELEASE.md#source-maps)). If the VSIX grows, check that no `.map` file slipped into `npx @vscode/vsce ls`.
- Webview bundles can load chunks lazily.
- Large vendored dependencies are candidates for esbuild `--external`.
- Look for files `.vscodeignore` misses: `npx @vscode/vsce ls --tree` from `extension/`.
- Most of `extension/docs/marketplace/` has to ship, so the folder is not a candidate for `.vscodeignore` as a whole. Four shipped things depend on it: `package.json` points the extension `icon` at `docs/marketplace/icon.png`, and `vsce package` fails outright when that file is missing — there is no VSIX without it; the `add-profile` walkthrough links `../marketplace/connection-setup.png`, which VS Code resolves inside the installed extension; the shipped `docs/USER_GUIDE.md` links nine of the same images; and `extension/README.md` links them too.
- `extension/README.md` is the exception that makes a trim possible: `scripts/package-vsix.mjs` passes `--baseImagesUrl`, so every relative image link in the packaged readme is rewritten to an absolute `raw.githubusercontent.com` URL, and the Marketplace page and the GitHub page both load the image from the repository rather than from the package. `connection-wizard.gif`, `query-builder-hero.png`, `portal-pages.png`, `template-match.png` and `templates.png` are linked only by that README, so they are excluded from the VSIX and still render — about 1.1 MB saved. They must stay in the repository at those paths on `main`, because every published version's listing loads them from there, and nothing in the repository checks that they still exist: deleting one would silently break the image on every published listing rather than failing a build. The other ten assets must stay in the package; re-encoding them, or raising the cap in its own pull request, are the remaining options. The `j16` e2e journey (`E2E_MARKETPLACE=1`) regenerates nine PNGs into `E2E_SHOTS_DIR`, from which they are copied in by hand, and it does not regenerate `icon.png`, `connection-wizard.gif` or `query-builder-hero.png`.

`npm run package:check` runs the same packaging path locally and inspects the resulting VSIX: all three extension bundles and the Layout Mode bundle (over 200 KiB) must be present, and no source maps may ship. A missing designer workspace, missing dependencies or a failed designer build now fails the build. `ALLOW_DESIGNER_UI_FALLBACK=1` explicitly allows a development fallback; it does not bypass the VSIX content check. The 3 MiB size cap is enforced in CI. The VSIX excludes some documentation (see `.vscodeignore`), but `extension/docs/` mostly ships, so keep documentation lean.
