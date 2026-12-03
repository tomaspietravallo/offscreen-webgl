# Contributing to React Offscreen WebGL

If you want to contribute to this project, be sure to check the [issues](https://github.com/tomaspietravallo/offscreen-webgl/issues).

> [!NOTE]
> This project is porting / taking heavy inspiration from the shader setup used on tomaspietravallo.com

## Issues

If you are using React Offscreen WebGL in your app and find an issue, [let me know!](https://github.com/tomaspietravallo/offscreen-webgl/issues). Please be sure to check your use case is not covered by an existing issue

## Code contributions

### Architecture

The repository is an npm workspace with one folder per published package:

```
packages/
  core/                @offscreen-webgl/core
    src/
      index.ts         Public API
      element/         <offscreen-webgl>: config, the controller holding all behaviour, the element shell, define()
      renderer/        createRenderer, the shared surface, WebGL helpers
      worker/          createWorkerHost (adapts the engine to worker messages) and the worker entry
      engine.ts        createEngine: runs renderers that share one WebGL context, in order per session
      backends/        Where the engine runs: main-thread.ts (in-process) and worker.ts (Web Worker)
      fx/              Result, Scope and pipe: the small Effect-inspired toolkit
      runtime.ts       createRuntime: sessions, proxies with the renderer's methods over a backend
      ...              errors, uniforms, uniform streams, the frame scheduler, the protocol
  react/               @offscreen-webgl/react
    src/               OffscreenWebGL, a thin shim that sets element properties through a ref
tests/                 Unit, browser, type and package tests for both packages
scripts/               Release and build helpers
```

Each package has its own `package.json`, `tsconfig.json` (extending `tsconfig.base.json`), `vite.config.ts`, and `build`, `typecheck` and `lint` scripts. From the root, `npm run build`, `npm run typecheck` and `npm run lint` cover every package; add `-w @offscreen-webgl/react` to run a script for one package.

- The React shim imports the core only by package name (`@offscreen-webgl/core`). TypeScript, Vitest and the dev apps resolve that to `packages/core/src/index.ts`; the build keeps it external, so the React package never bundles its own copy of the core.
- Behaviour belongs in the element controller. The React shim only forwards props and events.
- The renderer host runs either in the worker or in-process on the main thread. Both transports use the same protocol, so a feature implemented once works in both modes.
- Expected failures are returned as `Result` values carrying an `OffscreenWebGLError` with a `kind`. Throwing is reserved for programmer errors at public API boundaries.
- Resources (listeners, observers, timers, sessions) are registered on a `Scope` when acquired, so teardown happens in one place.
- Avoid module-level state. The only exception is `getDefaultRuntime()`, which memoises the shared runtime.

### Commit style

This repository follows the [conventional commits style guide](https://www.conventionalcommits.org/en/v1.0.0/) (mostly, most of the time). Each commit shall be named as follows:

```
<type>(optional scope): <description>

<type> : feat | fix | chore | docs | test | refactor | perf | build | ci
scope : publishing, types, webgpu, or other general labels coherent within this project
```

### Code style

Be sure to format the code before submitting changes in order to preserve the codebase style

> [!TIP]
> Run `npm run lint` (ESLint) and `npm run format` (Prettier). The pre-commit hook runs both on staged files.

### Tests

Install dependencies with `npm install --no-package-lock`, then run the type checks and Attest benchmarks with:

```sh
npm run test:types
npm run test:attest
npm run bench:types
```

The benchmark fails when type instantiations exceed a checked-in baseline by more than 20%. Lockfiles are ignored; dependency ranges are resolved on each clean install. If the benchmark changes after an install, check the resolved TypeScript and Attest versions before updating the baseline.

Install Chromium for the browser tests, then run the unit and browser suites:

```sh
npx playwright install chromium
npm test
```

`npm test` and `npm run test:browser` run the browser suite both without isolation and with COOP/COEP headers. Run only the isolated pass with `npm run test:browser:isolated`. The tests verify rendered pixels, message coalescing, shared-memory snapshots, fallback, and cleanup.

## Publishing

Core and the React, Vue, Svelte, Solid, and Angular adapters ship at the same version. Semantic-release publishes core first and pins each adapter's core dependency to that version in `scripts/release-pin-core.ts`. Each npm package trusts the GitHub Actions workflow `publish.yml` for `tomaspietravallo/offscreen-webgl`. The workflow publishes with npm provenance.

For a coordinated release, review the adapter PRs on their stacked branches and merge the integration PR into `main` once. Use a merge commit, or use a squash commit with a conventional `feat:` title. Main's publish workflow sees all four adapters in one push and computes one release version.

Pushes to `main` run the tests and semantic-release. `fix` and `hotfix` bump the patch version, `feat` bumps the minor version, and conventional breaking changes (such as `feat!:` or a `BREAKING CHANGE` footer) bump the major version. `ci`, `docs`, and `chore` commits are excluded. Include `[skip release]` in a work-in-progress commit message to prevent it from triggering a release. The highest eligible bump wins, and eligible commit summaries become the GitHub release notes.

After semantic-release creates a GitHub release, the same workflow publishes that release to npm with provenance. The repository's package version and description are not changed by the workflow.
