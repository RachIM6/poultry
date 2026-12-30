# Dependency advisories

How the advisories `pnpm audit` reports are handled. The overrides live in `pnpm-workspace.yaml`, each with a one-line comment; this page has the full record. Rule: upgrade the direct dependency if a patch or minor release fixes it; otherwise override the child, inside the major its parent asks for, to the latest release of that line; leave it only with a written reason.

CI runs `pnpm audit` on every pull request and push (`audit` job in `.github/workflows/ci.yml`, T150): any advisory, of any severity, in production or development dependencies, fails it. An advisory can appear overnight with no change of ours: handle it by the rule above and record it here.

## Production or dev-only

The production image (`Dockerfile`) does a full install, devDependencies included, because the release step runs `prisma migrate deploy` from it. So every package below is **on disk in production**. The "Running app" column says whether the server process (`next start`) can load the vulnerable code, and with what input.

## T139 (2026-12-28)

`pnpm audit` before: 8 vulnerabilities, 1 low, 2 moderate, 3 high, 2 critical (`pnpm audit --prod`: the same 8, through peer dependencies). After: no known vulnerabilities.

No direct upgrade fixes any of them inside the majors in use: `prisma` 7.10.1 is the last 7.x and pins mysql2 3.24.4; `@serwist/turbopack` 9.6.0 still pins semver 7.8.5; `@prisma/dev` 0.27.1 still pins `foreground-child` 3.3.1; `eslint` 9.39.5 is the last 9.x; vite is a peer of vitest, which does not choose its version.

| Advisory | Package | Path | Running app | Action | Can go when |
|---|---|---|---|---|---|
| GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh (high), GHSA-w3gc-668g-rf8f (high): command or argument injection **on Windows** | cross-spawn 7.0.6 | `eslint`; `prisma > @prisma/dev > foreground-child` (also reached as `@prisma/client`'s peer) | No. eslint is lint only; `@prisma/dev` is `prisma dev`'s local database, which the app never runs. The server runs on Linux, where these do not apply. | Override `eslint>cross-spawn` and `foreground-child>cross-spawn` to **7.1.2** (last 7.x; both ask for ^7.0.6) | Both ask for a range the fix is in, so the lines only moved the lockfile off 7.0.6. They can go once eslint and `foreground-child` ask for ≥ 7.1.1, or earlier if, after removing them and reinstalling, `pnpm audit` stays clean |
| GHSA-f763-mv98-7rv9 (high): SQL injection under MySQL's `NO_BACKSLASH_ESCAPES` | mysql2 3.24.4 | `prisma` (exact pin); also `better-auth`'s optional peer | No. The database is PostgreSQL; nothing in `src/` imports mysql2 and Better Auth uses the Prisma adapter. | Override `prisma>mysql2` to **3.27.0** (last 3.x; fixed from 3.25.0). Better Auth's peer resolves to the same copy. | Prisma 7.x ships with mysql2 ≥ 3.25.0 |
| GHSA-p4f5-76q4-ffq7 (critical): a network-exposed Vite dev server allows remote code execution | vite 7.3.7 | `vitest` and `@vitest/mocker` (peer); `better-auth` declares vitest as an optional peer | No. Vite is only the test runner's; the app is built and served by Next.js. Vitest opens a port only for its UI, API or browser mode, and `vitest.config.ts` turns on none of them. | Override `vite@7` to **7.3.8** (last 7.x, the fixed one) After removing it and reinstalling, vitest's peer still resolves to ≥ 7.3.8 (`pnpm audit` clean). Remove it anyway before moving vitest to a line that needs vite 8 |
| GHSA-rfgr-cjwv-66j6 (moderate): ReDoS when parsing a crafted version range | semver 7.8.5 | `@serwist/turbopack` (exact pin), `next > sharp`, `@typescript-eslint/typescript-estree`, `eslint-import-resolver-typescript > is-bun-module` | Loaded, but not with outside input: `@serwist/turbopack` compares Next's own version to `"15.0.0"` and `"16.0.0"`; sharp checks the libvips and Node versions against its own `package.json`. The rest is lint. | Override `semver@7` to **7.8.6** (fixed, last 7.x) | `@serwist/turbopack` pins semver ≥ 7.8.6 (9.6.0 does not) |
| GHSA-rfgr-cjwv-66j6 (moderate), 6.x line | semver 6.3.1 | `next > styled-jsx > @babel/core`, `@babel/helper-compilation-targets`, `eslint-plugin-import`, `eslint-plugin-react`, `eslint-import-resolver-node > resolve > node-exports-info` | No. `@babel/core` is styled-jsx's optional peer for a Babel build; Next compiles with SWC. The rest is lint. | Override `semver@6` to **6.3.2** (fixed, last 6.x; not semver 7, which these did not ask for) All ask for ^6.3.1, so the line only moved the lockfile off 6.3.1: it can go once, after removing it and reinstalling, `pnpm audit` stays clean |
| GHSA-3924-r96c-gp9w (low): proto key bypasses the matcher cache's weighting | minimatch 11.0.8 | `@serwist/turbopack > @serwist/build > glob` (^11.0.5); `@typescript-eslint/typescript-estree` (already overridden from ^10, see below) | At build time: glob lists `.next/static` and `public` with fixed patterns when the service worker is bundled (`src/app/serwist/[path]/route.ts`, cached at build). No outside input. | Override `glob>minimatch` and the existing `@typescript-eslint/typescript-estree>minimatch` to **11.0.28** (last 11.x) `glob>minimatch`: glob asks for ^11.0.5, so it can go once, after removing it and reinstalling, `pnpm audit` stays clean. The typescript-estree line keeps its own condition below |

The lockfile also moved the new versions' own dependencies, all already in the tree: `brace-expansion` 5.0.12 → 5.1.6 and `@isaacs/nonrecursive-glob-match` 1.1.0 → 1.1.13 (minimatch 11.0.28), `sql-escaper` 1.5.2 → 1.10.6 (mysql2 3.27.0), and `named-placeholders` left the tree (mysql2 no longer uses it). No new package, same registry.

### Overrides from before T139

| Override | Why | Can go when |
|---|---|---|
| `browserslist: 4.29.5` | One serwist copy (a second one dropped the offline fallback) | `@serwist/turbopack` pins the same browserslist as the rest |
| `zod: 4.6.7` | `@serwist/turbopack` pinned zod 4.6.5 (memory exhaustion, fixed in 4.6.6) | `@serwist/turbopack` asks for ≥ 4.6.6 (9.6.0 asks for ~4.6.7) |
| `@serwist/build>glob: 14.0.6` | GHSA-3g3m-2fjr-6pw4 in glob 13.0.6 | `@serwist/build` asks for glob ≥ 14.0.2 (9.6.0 asks for ~14.0.6) |
| `@typescript-eslint/typescript-estree>minimatch` | GHSA-g3hv-75wg-m249, fixed in 11.0.1 with no fixed 10.x (GHSA-c859-jr93-m5j4 also affects 10.x); it asks for ^10, and only calls `minimatch()`. A cross-major override, kept because no 10.x is safe. | typescript-estree asks for minimatch ^11 |
| `@prisma/config>effect: 3.22.5` | GHSA-7589-6fvf-x4pw in effect 3.20.0 | Prisma 7.x pins effect ≥ 3.22.1 |
