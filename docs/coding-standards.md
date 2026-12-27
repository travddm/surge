# Coding standards

The rules for code in both packages. Tooling enforces formatting, types
and the lint rules, and `mise run ci` fails on a break; review enforces the
rest.

## Tooling

| Tool         | Config                              | Run                                             |
| ------------ | ----------------------------------- | ----------------------------------------------- |
| ESLint       | `eslint.config.ts`                  | `mise run lint:check` / `mise run lint:fix`     |
| markdownlint | `.markdownlint.json`                | `mise run lint:check` / `mise run lint:fix`     |
| Prettier     | `.prettierrc`                       | `mise run format:check` / `mise run format:fix` |
| cspell       | `cspell.json`, `cspell.shared.json` | `mise run spell`                                |

Run `mise run lint:fix` and `mise run format:fix` at the repository root
before `mise run ci`; each covers the root files and both packages. Each
package keeps its own ESLint config, trimmed to what it needs: the
transformer is plain Node, so its config has no roblox-ts rules. The other
three tools share the root's settings:

- Prettier finds the root's `.prettierrc` from every file. Its `overrides`
  entry adds the import-sorting plugin for the two packages' files only.
  Prettier loads a plugin from the directory it runs in, and only the
  packages install this one: each package's run loads it from its own
  `node_modules`, and the root's `.prettierignore` keeps the root's run off
  the packages' files.
- Each package's `.markdownlint.json` extends the root's, because
  markdownlint reads no config above the directory it runs in.
- Each `cspell.json` imports the root's `cspell.shared.json`, which holds
  the word list and the other settings all three share, such as
  `ignoreRegExpList`. Each keeps its own `files`, `ignorePaths`,
  `useGitignore` and cache. cspell checks Markdown, text and YAML, and at
  the root the last commit message; add a real word to
  `cspell.shared.json`.

## Formatting

Prettier owns formatting: tabs of width 4, a print width of 120 columns, and
trailing commas everywhere. `@trivago/prettier-plugin-sort-imports` sorts
imports: a module its order does not name, such as `fs`, first, then
`typescript`, then `@rbxts/*`, then relative imports. Do not order them by
hand. markdownlint holds a Markdown line to 100 columns outside
tables and code blocks.

## Types

- `strict` is on everywhere, and `mise run compile` is the type check.
- No `any`. `roblox-ts/no-any` bans it in surge's `src/` and in `tests/`,
  which roblox-ts compiles, apart from `tests/flamework2/`, which ESLint
  skips; `@typescript-eslint/no-explicit-any` bans it in the transformer.

## Naming

- `PascalCase` for types, classes and enums; `camelCase` for variables,
  functions and methods.
- A file is named for its concept, in `kebab-case` when it takes more than
  one word.
- `Field` kind names (`num`, `bool`, `dict`, `taggedUnion`, ...) are the ones
  [specs/wire-format.md](specs/wire-format.md) uses, in the same case.

## DataType brands

Every brand in `DataType` follows these rules, so that a new one does not
have to invent an answer:

1. A brand is `T & { readonly _surge_<name>?: ... }`. It erases to `T`, so an
   unbranded value still assigns to a branded field.
2. Parameters are types, never values. A width is one of the width brands,
   except that `Range`'s width may be `number`, for the narrowest one; a form,
   as `Transform`'s `R`, is a marker type, an object type that no value has; a
   count or a bound is a number literal type; and a name, as `Guarded`'s
   `K`, is one string literal type.
3. The first parameter is the value type, and configuration follows it. A
   brand that fixes its own value type, as `Vector2D<X, Y>`,
   `Vector3D<X, Y, Z>`, `Transform<X, Y, Z, R>` and `Range<Min, Max, W>` do,
   takes configuration only, and so is never the outer brand of a composition.
4. A configuration parameter has a default wherever one value encodes exactly
   what the unbranded type encodes, and a brand with all of its defaults
   encodes that. This keeps every buffer `bytes.spec.ts` pins unchanged as a
   brand lands. `Range<Min, Max, W>` is the exception: no bounds encode what a
   bare `number` does, so its bounds have no default and no `Range` encodes an
   unbranded `number`. That leaves its width's default free to be `number`,
   the narrowest width, rather than `f64`.
5. A brand applies to the type it wraps, not to that type's subtree.
   `Packed<T>` is the one exception.

A default is part of the brand, never a project-wide setting in
`tsconfig.json`: two projects compiled with different settings could not
exchange bytes, and nothing in the type would say so. A brand is not named
after a TypeScript global such as `String`, `Map` or `Set`, which it would
shadow for the rest of the namespace.

A brand is declared in surge's `src/data-type.ts`. One that takes arguments
is also a row of `PARAMETERIZED_BRANDS` in the transformer's `detect.ts`,
which recognizes it by alias and, re-aliased, by its brand property
([specs/transformer.md](specs/transformer.md) 4.3). `Guarded<T, K>` is the
exception: it changes no byte and resolves no kind, so `guardRecords` in
`detect.ts` reads it from its brand property alone, before any other brand
(4.18). Its property is an object with one property named `K`, of type `T`,
so that two applications intersect into one object that keeps both keys.

## Package boundaries

- surge's `src/` never depends on `rbxts-transformer-surge`.
- The transformer never depends on `@rbxts/surge` at run time. It recognizes
  the runtime package's declarations through the TypeScript checker of the
  program it runs in ([specs/transformer.md](specs/transformer.md) 3.1).
- `tests/` is the one project that declares a dependency on both.
- The transformer's Jest suites compile against surge's `src/`, which their
  harness reads by path from this repository, not through a declared
  dependency. The package the transformer publishes holds no test.

Each package's declared dependencies enforce the first three; no lint rule
is needed.

## File organization

- One responsibility per module, with a name that says what it is without an
  "and". A file past about 150 lines is a prompt to ask what else it has
  taken on, not a limit.
- Entry modules stay thin: the transformer's `src/index.ts` and the test
  place's `tests/src/index.ts` call into modules that can be tested alone.
- A directory per concern, with a barrel where sibling definitions
  accumulate.
- Factor out the third copy, not the second.
- Splitting a module is a refactor: move code as it is, keep exports working,
  and verify with `mise run ci`.

## Comments

- Comments are exceptional. Prefer names and small functions that say what
  the code does.
- `/** */` on an exported function or type says what a caller needs, never
  how it works.
- `//` says why: an intent, an invariant, or a workaround. A comment should
  stay true if the implementation changes and the intent does not.
- A comment cites a document by statement and file, as in "Transformer 5.3
  in docs/specs/transformer.md", and links to a measured figure rather than
  copying it.
- `TODO` only with the follow-up it needs, stated.
- The prose rules in [contributing-docs.md](contributing-docs.md) apply to
  comments as much as to documents.

## Generated files

Never edit these by hand; regenerate them:

| Path                                                                                                              | Regenerated by               |
| ----------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `out/` in surge, `lib/` in the transformer                                                                        | `mise run compile`           |
| `node_modules/`, `package-lock.json`                                                                              | `npm install`                |
| `tests/out/`, `tests/include/`                                                                                    | `mise run tests:compile`     |
| `tests/dist/`                                                                                                     | `mise run tests:build`       |
| `server.luau` and `client.luau` under `tests/src/bench/blink/` and `tests/src/bench/zap/`, and `zap/tooling.luau` | `mise run bench:definitions` |
| `flamework2*.luau` under `tests/src/bench/codecs/`                                                                | `mise run bench:definitions` |
| `docs/benchmarks/size.md`                                                                                         | `mise run bench:size`        |
| `docs/benchmarks/speed.md`, `docs/benchmarks/speed-trials.tsv`                                                    | `mise run bench:speed`       |
| `docs/benchmarks/code-size.md`                                                                                    | `mise run bench:code`        |

The `.d.ts` files beside the Blink, Zap and Flamework 2 modules, and
`zap/deferred.luau`, are written by hand: no compiler's own TypeScript output
describes the calls the benchmark adapters make.
