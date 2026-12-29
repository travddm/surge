# Contributing

Clone the repository, install the pinned tools, and run the checks before
every change is finished:

```sh
git clone https://github.com/travddm/surge
cd surge && mise run setup && mise run ci
```

The repository holds two packages, each in a directory of its own: `packages/surge/`
is `@rbxts/surge`, and `packages/rbxts-transformer-surge/` is the transformer.
`docs/` and the files at the root belong to both. `mise run setup` installs
the tools that the root's `mise.toml` pins (Node) and each package's
(surge's Rojo, Lune, Blink and Zap), and runs `npm install`
in the root and in each package. Run it again after a tool's version
changes. mise asks to trust each `mise.toml` the first time it reads it.

## Commands

At the root, each task covers the root files and both packages:

| Task                                           | Does                                                                      |
| ---------------------------------------------- | ------------------------------------------------------------------------- |
| `mise run setup`                               | install every tool, and the npm projects of the root and both packages    |
| `mise run ci`                                  | every check, in order; must pass before a change is done                  |
| `mise run lint:fix`, `mise run format:fix`     | apply ESLint, markdownlint and Prettier fixes                             |
| `mise run lint:check`, `mise run format:check` | the same checks, reporting without fixing                                 |
| `mise run spell`                               | cspell over the documentation, the last commit message, and both packages |
| `mise run hooks:install`                       | opt in to a pre-push hook that runs `mise run ci`                         |

In a package's directory, a task of the same name covers that package only,
and these tasks are added. Both packages:

| Task               | Does                                                   |
| ------------------ | ------------------------------------------------------ |
| `mise run compile` | build the package                                      |
| `mise run test`    | the transformer's unit tests, or surge's golden checks |

surge only:

| Task                                                    | Does                                                                                                                                                     |
| ------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mise run tests:install`                                | reinstall `tests/` with fresh copies of both packages                                                                                                    |
| `mise run tests:compile`, `mise run tests:test`         | build the test place, and run the round-trip suite under Lune                                                                                            |
| `mise run bench:size`, `mise run bench:speed`           | record the size and speed tables ([testing.md](testing.md))                                                                                              |
| `mise run bench:code`                                   | record the size of each codec module's bytecode                                                                                                          |
| `mise run bench:size:only`, `mise run bench:speed:only` | measure only the rows a pattern selects, and write nothing under `docs/benchmarks/`; speed also takes `columns=`, `halves=`, `runs=`, `out=` and `code=` |
| `mise run bench:speed:render`                           | rewrite the speed table from its trials, without a run                                                                                                   |
| `mise run bench:definitions`                            | recompile the Blink and Zap definitions and the Flamework 2 serializers the benchmark drives                                                             |
| `mise run dev:tests`                                    | watch-compile the test place and serve it to Studio with Rojo                                                                                            |
| `mise run tests:compile:watch`, `mise run tests:serve`  | the two halves of `dev:tests`, one at a time                                                                                                             |
| `mise run tests:sourcemap`                              | write the test place's Rojo sourcemap                                                                                                                    |
| `mise run tests:build`                                  | build the test place into a `.rbxl`                                                                                                                      |

## Working across both packages

- `packages/surge/tests/` holds copies of both packages, not links. After a change to
  either one, `mise run tests:install` copies it again; `mise run ci` and the
  benchmark tasks that build `tests/` do that first
  ([specs/test-harness.md](specs/test-harness.md) section 6).
- A change that spans both packages is one commit. CI checks both packages
  at the same commit (see CI in [testing.md](testing.md)).
- The transformer's Jest suites compile against surge's declarations in
  `packages/surge/src/`, so a change there can fail them. `mise run ci` at the root
  runs them; inside `packages/surge/`, it does not.
- A change that moves bytes changes `tests/src/tests/bytes.spec.ts` and the
  size table in the same commit.
- Documentation changes in the same commit as the code it describes; the
  table of which document each kind of change updates is Updating
  documentation in [AGENTS.md](../AGENTS.md).

## Branches and tags

`master` takes a change only through a pull request whose two `CI` jobs
pass, and merges it with a merge commit, never a squash or a rebase. An
admin can bypass the rule.

npm installs a package from git only from the root of a commit
([architecture.md](architecture.md)), so CI makes, for each package, a
commit whose root is the package's directory, with the tag's version in its
`package.json`, and tags it:

| Tags                                                                  | Made                                                     |
| --------------------------------------------------------------------- | -------------------------------------------------------- |
| `surge-v<version>-next.<N>` and `transformer-v<version>-next.<N>`     | for each push to `master`, after its checks pass         |
| `surge-v<version>-dev-<hash>` and `transformer-v<version>-dev-<hash>` | on request, for a branch's commit, after its checks pass |

`<version>` is the version in the package's `package.json`, or its next
patch once that version is released. `N` counts the commits on `master` that
no release holds. `scripts/tag-packages.mjs` makes both kinds. A consumer's
lockfile records the commit a tag names, so a tag ruleset keeps anyone from
moving or deleting a pre-release tag. Dev tags are outside it, so that a
release can delete old ones.

To make the dev tags of a branch's latest commit, run the workflow on the
branch with `dev-tag` set:

```sh
gh workflow run CI --ref <branch> -f dev-tag=true
```

GitHub runs the workflow file of the branch it runs on, so the branch must
hold the `dev-tag` input: merge `master` into a branch made before the input
landed.

## Editors

Each package's `.vscode/tasks.json` maps its `mise` tasks to VS Code tasks,
labeled `surge: <task>` or `transformer: <task>`, except surge's
`bench:code`, `bench:definitions` and the two `:only` tasks. The root's adds
`repository: <task>` for `setup`, `ci`, `lint:fix` and `format:fix`. Each has
a Windows shell override to Git Bash, because the tasks assume a POSIX shell.

`surge.code-workspace` opens three folders in one window: surge, the
transformer, and the repository root, which shows `docs/` and the root files
and hides `packages/`. It carries its own `settings` block
because VS Code reads window-scoped settings, such as the task buttons, the
TypeScript SDK path and the icon theme, only from the workspace file when
more than one folder is open. The labels carry each folder's name so that
the task buttons can tell the folders' tasks apart in that window. The
transformer and the root disable `luau-lsp`'s sourcemap in their own
settings, since neither has Luau. Nothing depends on the workspace file;
opening the repository root, or one package's directory, alone works the
same way.

## Where to look

- [coding-standards.md](coding-standards.md): formatting, types, naming, file
  organization, comments, and which files are generated.
- [testing.md](testing.md): what each step of `mise run ci` checks, how to
  write a suite, and how to run the benchmarks.
- [architecture.md](architecture.md): the two packages, how they are built
  together, and how a release reaches a user.
- [specs/](specs/README.md): what the code guarantees, statement by statement.
- [future-work/](future-work/README.md): what is open, in order.
