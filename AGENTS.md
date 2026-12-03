# AGENTS.md

The entry point for anyone changing surge, person or agent. It links out
rather than explaining. surge is one repository with two packages: `packages/surge/`
holds the runtime package `@rbxts/surge` and its `tests/` project,
`packages/rbxts-transformer-surge/` holds the transformer and its own
[`AGENTS.md`](packages/rbxts-transformer-surge/AGENTS.md), and `docs/` holds all
documentation.

## Documentation

| Document                                                       | Owns                                                                               |
| -------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| [README.md](README.md)                                         | What surge is, how to install it, and where to go next                             |
| [docs/getting-started.md](docs/getting-started.md)             | Installing, registering the transformer, and a first serializer                    |
| [docs/supported-types.md](docs/supported-types.md)             | What each type is written as, passed through, or rejected                          |
| [docs/data-types.md](docs/data-types.md)                       | The `DataType` brands                                                              |
| [docs/errors-and-guarantees.md](docs/errors-and-guarantees.md) | `readChecks`, `writeChecks`, what each side raises, and what is not guaranteed     |
| [docs/performance.md](docs/performance.md)                     | The file directives, the module shape, and what to expect                          |
| [docs/contributing.md](docs/contributing.md)                   | Setup, every task, working across both packages, branches and tags, and the editor |
| [docs/coding-standards.md](docs/coding-standards.md)           | Formatting, types, naming, brands, boundaries, files, comments, generated files    |
| [docs/testing.md](docs/testing.md)                             | What `mise run ci` checks, how to write a suite, and the benchmarks                |
| [docs/contributing-docs.md](docs/contributing-docs.md)         | What kind of statement goes where, and how to write it                             |
| [docs/architecture.md](docs/architecture.md)                   | The two packages, how they are built together, and how a release reaches a user    |
| [docs/specs/](docs/specs/README.md)                            | What the code guarantees: runtime API, wire format, transformer, both harnesses    |
| [docs/research/](docs/research/README.md)                      | Dated papers on what was measured                                                  |
| [docs/benchmarks/](docs/benchmarks/)                           | The generated size, speed and code-size tables                                     |
| [docs/future-work/](docs/future-work/README.md)                | Open work, in order                                                                |

## Setup

Clone this repository, then run `mise run setup` at its root.
[docs/contributing.md](docs/contributing.md) has the rest.

## Commands

At the root, a task covers the root files and both packages; in a
package's directory, it covers that package:

| Command                                    | Does                                                                       |
| ------------------------------------------ | -------------------------------------------------------------------------- |
| `mise run setup`                           | install every tool and the root's and packages' npm projects (at the root) |
| `mise run ci`                              | every check, in order                                                      |
| `mise run lint:fix`, `mise run format:fix` | apply the lint and format fixes                                            |

In `packages/surge/`:

| Command                                                 | Does                                                                                                                                             |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `mise run compile`                                      | build `@rbxts/surge`                                                                                                                             |
| `mise run tests:test`                                   | run the round-trip suite under Lune                                                                                                              |
| `mise run bench:size`, `mise run bench:speed`           | record the size and speed tables; speed needs Roblox Studio                                                                                      |
| `mise run bench:code`                                   | record the size of each codec module's bytecode                                                                                                  |
| `mise run bench:size:only`, `mise run bench:speed:only` | measure only the rows a pattern selects, and write nothing under `docs/benchmarks/`; speed also narrows columns and halves, and writes to `out=` |
| `mise run bench:speed:render`                           | rewrite `speed.md` from its trials                                                                                                               |

The full list is in [docs/contributing.md](docs/contributing.md).

## Where to make changes

- `packages/surge/src/`: the runtime package the generated code calls, compiled by
  roblox-ts.
- `packages/surge/tests/`: a standalone npm project with its own `node_modules`. It
  depends on surge through `file:..` and on the transformer through
  `file:../../rbxts-transformer-surge`. It holds the round-trip suite
  (`tests/src/tests/`) and the benchmark harness (`tests/src/bench/`).
- `packages/surge/test/`: the golden checks, plain Node, reading `tests/out/` and
  `out/`.
- `packages/rbxts-transformer-surge/src/`: the transformer; its
  [`AGENTS.md`](packages/rbxts-transformer-surge/AGENTS.md) says where in it. A change
  there is seen in `packages/surge/tests/` only after `mise run tests:install` in
  `packages/surge/`, which `mise run ci` runs.
- `docs/`: every document, for both packages.
- `scripts/tag-packages.mjs`: the one-package tags CI makes once the checks
  pass ([docs/contributing.md](docs/contributing.md#branches-and-tags)).

## Rules

Enforced by tooling, so breaking one fails `mise run ci`:

- No `any`.
- `packages/surge/src/` never imports the transformer, the transformer never depends
  on `@rbxts/surge` at run time, and only `packages/surge/tests/` declares a
  dependency on both.
- Every word in a Markdown file is one cspell knows, or one added to
  `cspell.shared.json`. Locally, so is every word in the last commit
  message; CI checks out no commit message.

Not checked by a machine, and load-bearing:

- A change to any byte an encoding writes changes
  `tests/src/tests/bytes.spec.ts` and the size table in the same commit.
- A measurement is a paper under `docs/research/`, never an edit to a number
  in a page.
- Speed is researched with scoped runs wherever they can measure the change,
  and a branch whose scoped runs moved a row beyond noise records one full
  `mise run bench:speed` at its end, before it merges to `master`
  ([docs/testing.md](docs/testing.md#benchmarks)).

Enforced by review:

- One responsibility per module; generated files are never edited by hand
  ([docs/coding-standards.md](docs/coding-standards.md)).
- `docs/future-work/` holds open work only, and is updated in the same
  change that starts, finishes or reorders any of it.

## Verifying changes

Before a change is complete, run `mise run lint:fix` and
`mise run format:fix`, then `mise run ci`, at the repository root.
[docs/testing.md](docs/testing.md) says what each step checks and how to fix
a failure.

## Updating documentation

Documentation changes in the same commit as the change that makes it
necessary. If a reader after the change would be misled, the document is
part of the change.

| Changed                                                                | Update                                                                                                                                                                                                                                                         |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a mise task or an npm script                                           | [docs/contributing.md](docs/contributing.md), and [docs/testing.md](docs/testing.md) if `mise run ci` runs it                                                                                                                                                  |
| the repository layout, or where a package lives                        | [docs/architecture.md](docs/architecture.md) and [docs/contributing.md](docs/contributing.md)                                                                                                                                                                  |
| the runtime package's exports, or what a factory or `deserialize` does | [docs/specs/runtime-api.md](docs/specs/runtime-api.md), [docs/getting-started.md](docs/getting-started.md), [docs/errors-and-guarantees.md](docs/errors-and-guarantees.md)                                                                                     |
| any byte an encoding writes                                            | [docs/specs/wire-format.md](docs/specs/wire-format.md), [docs/supported-types.md](docs/supported-types.md) or [docs/data-types.md](docs/data-types.md), `bytes.spec.ts`, and [docs/benchmarks/size.md](docs/benchmarks/size.md) through `mise run bench:size`  |
| type classification, a diagnostic, or an emission rule                 | [docs/specs/transformer.md](docs/specs/transformer.md), [docs/supported-types.md](docs/supported-types.md) for what a user sees, and [docs/benchmarks/code-size.md](docs/benchmarks/code-size.md) through `mise run bench:code` where the emitted code changes |
| a `DataType` brand                                                     | [docs/data-types.md](docs/data-types.md), [docs/specs/wire-format.md](docs/specs/wire-format.md)                                                                                                                                                               |
| the benchmark catalog, an adapter, the timing protocol, or a recorder  | [docs/specs/benchmark-harness.md](docs/specs/benchmark-harness.md), and re-record the table under [docs/benchmarks/](docs/benchmarks/) it affects                                                                                                              |
| how `ci` runs, the Lune shim, a sentinel line, or an exit code         | [docs/testing.md](docs/testing.md) and [docs/specs/test-harness.md](docs/specs/test-harness.md)                                                                                                                                                                |
| something measured: a probe, an A/B, or a run worth keeping            | a paper under [docs/research/](docs/research/README.md); a page links to it and never copies the number                                                                                                                                                        |
| what the generated code costs, or what a file directive does to it     | [docs/performance.md](docs/performance.md), with a paper under [docs/research/](docs/research/README.md) for the measurement                                                                                                                                   |
| a lint, format, type or naming rule, or the `DataType` brand rules     | [docs/coding-standards.md](docs/coding-standards.md)                                                                                                                                                                                                           |
| how or when documentation is updated                                   | this table and [docs/contributing-docs.md](docs/contributing-docs.md)                                                                                                                                                                                          |
| the tag script, the tag job, or a branch or tag rule                   | [docs/contributing.md](docs/contributing.md#branches-and-tags), and [docs/getting-started.md](docs/getting-started.md) where the install from a tag changes                                                                                                    |
| deferred work started, finished or re-scoped                           | [docs/future-work/](docs/future-work/README.md) and its index                                                                                                                                                                                                  |

How to write each kind of document is in
[docs/contributing-docs.md](docs/contributing-docs.md).
