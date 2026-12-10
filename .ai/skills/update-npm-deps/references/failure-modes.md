# Common failure modes

These three classes account for every CI failure seen on the first run of this skill. Diagnose against this list before giving up on a repo.

### 1. Lockfile out of sync (`npm ci` EUSAGE)

**Symptom:** `npm ci` (locally or in CI) errors `npm error code EUSAGE ... can only install packages when your package.json and package-lock.json ... are in sync`, listing `Missing:` / `Invalid:` packages — often optional platform packages like `@emnapi/core`, `@emnapi/runtime`, `@emnapi/wasi-threads`.

**Cause:** `ncu -u` + incremental `npm install` left the lockfile partially resolved.

**Fix:** the clean regen in step 4 (`rm -rf node_modules package-lock.json && npm install`) prevents this. If you see it after pushing, regenerate the lockfile on the branch, commit the regenerated `package-lock.json`, and push. This was the most frequent failure and is fully avoided by always doing the clean regen + local `npm ci` (step 6a).

### 2. Transitive peer conflict (two packages need incompatible versions of a shared dep)

**Symptom:** `npm ci` reports `Invalid: <pkg>@X does not satisfy <pkg>@^Y` for a *shared transitive* dependency. Example seen: `swagger-jsdoc` hard-pins `yaml@2.0.0-1`, while a bump pulled `postcss-load-config` up to a version requiring `yaml@^2.4.2`. npm hoists one `yaml` to the top level, breaking the other consumer.

**Cause:** a legitimate bump changed the dependency graph so two packages can no longer share a single hoisted copy. Confirm it's bump-introduced: a clean `npm ci` on `origin/main` passes (npm nested the versions there); after the bump npm hoists them into conflict.

**Fix:** add a scoped `overrides` block to `package.json` that forces the layout. Pin the conflicting dep for *each* consumer so both get a compatible copy. For the `yaml` case the working fix was a top-level `yaml` devDependency at the version the modern consumer needs **plus** an override keeping the legacy consumer on its pin:

```jsonc
"overrides": {
  "swagger-jsdoc": { "yaml": "2.0.0-1" }   // keep legacy consumer nested
},
"devDependencies": {
  "yaml": "^2.4.2"                          // satisfy the modern consumer at top level
}
```

A *global* `"overrides": { "yaml": "^2.4.2" }` does **not** work here — it forces the legacy consumer onto the new version and breaks it at runtime (swagger-jsdoc fails in its `specification.js`). After any override change, regen the lockfile and re-run the **full** test suite (step 6c) to confirm the legacy consumer still works — `npm ci` passing is necessary but not sufficient.

### 3. Undeclared first-party dependency exposed by re-hoisting

**Symptom:** tests fail with `Cannot find package 'X'` for a package the source imports directly (seen: `joi` in `frontend`).

**Cause:** the source imported a package that was never declared in `package.json` and only resolved by accident of transitive hoisting. A bump changed hoisting and removed the accidental path. Confirm by checking the package is missing from `package.json` but imported in `src/` and present on `origin/main` only transitively.

**Fix:** add the package as an explicit dependency, pinned to the major the code already ran against (e.g. `joi@^17.13.3`, matching the transitively-resolved version — **not** the latest major, which would be an out-of-scope upgrade). This is a latent bug the bump merely exposed; declaring the dependency is the correct fix and belongs in the PR.

