# surge

[![CI](https://github.com/travddm/surge/actions/workflows/ci.yml/badge.svg)](https://github.com/travddm/surge/actions/workflows/ci.yml)

Binary serializers for roblox-ts, generated from a TypeScript type at compile
time. Each `createCodec<T>()` call is replaced by code written for
`T`, where
[flamework-binary-serializer](https://github.com/Fireboltofdeath/flamework-binary-serializer)
interprets a schema at run time.

```ts
import { DataType, createCodec } from "@rbxts/surge";

interface PlayerState {
	name: string;
	health: DataType.u8;
	position: Vector3;
}

export const playerState = createCodec<PlayerState>();

export function roundTrip(state: PlayerState): PlayerState {
	return playerState.deserialize(playerState.serialize(state));
}
```

surge is two packages, both in this repository: the runtime package
[`@rbxts/surge`](packages/surge/), which the generated code calls, and
[`rbxts-transformer-surge`](packages/rbxts-transformer-surge/), the transformer that
generates the code. Neither is released yet; until the first release, a
project installs a pre-release build of both from this repository, at the
same build, and registers the transformer in `tsconfig.json`
([docs/getting-started.md](docs/getting-started.md)).

## Documentation

- [Getting started](docs/getting-started.md): install, register the
  transformer, and write a first serializer.
- [Supported types](docs/supported-types.md): what each type is written as,
  what is passed through, and what is rejected.
- [Data types](docs/data-types.md): the `DataType` brands that choose widths,
  counts and packing.
- [Errors and guarantees](docs/errors-and-guarantees.md): `readChecks`,
  `writeChecks`, and what the bytes do not carry.
- [Performance](docs/performance.md): the file directives, and what to
  expect.
- [Specifications](docs/specs/README.md): the runtime API, the wire format,
  and the transformer, statement by statement.

## Contributing

Start with [AGENTS.md](AGENTS.md), which indexes every document and states
the rules, then [docs/contributing.md](docs/contributing.md) for setup.
