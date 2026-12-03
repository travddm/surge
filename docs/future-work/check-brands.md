# Future work: built-in check brands, such as `Utf8`

Part of the [surge](../architecture.md) design.

## What

Brands that check a rule on a value under `readChecks` and `writeChecks`, with
the check written by surge, not by the caller. The first candidate is a
`Utf8` brand: a `string` that `deserialize` rejects, and that `serialize`
rejects under `writeChecks`, when it is not valid UTF-8. Like
`DataType.Guarded<T, K>` ([data-types.md](../data-types.md)), such a brand
changes no byte, and does nothing without the flag of its side.

## Why

- `DataType.Guarded<T, K>` already places a caller's rule at a position
  (Runtime API 3.20 in [specs/runtime-api.md](../specs/runtime-api.md)). A
  built-in brand is a guard the caller does not write, and does not supply in
  `guards` at each factory call.
- The UTF-8 check is easy to get wrong. In Luau, `utf8.len` returns `nil`
  and the position of the first invalid byte for a string that is not valid
  UTF-8, and Lune prints `nil 1` for `utf8.len("\xff")`. `@rbxts/types`
  declares the first result as `false` in that case, so the guard
  `utf8.len(name)[0] !== false` type-checks and accepts every string. The
  guard that works is `typeIs(utf8.len(name)[0], "number")`.
- A built-in check is emitted inline, as the `Range` comparison is, with no
  function call per value.

## Why deferred

- No consumer needs it. A game writes the `Utf8` rule today as a `Guarded`
  key with the guard above.
- A brand only earns its place where the inlined check is measurably faster
  than a guard call, or where the rule is common enough. Neither is measured
  or known yet.
- It changes no byte, and every call that compiles today still compiles, so
  it can land after the first release.

## How, briefly

- `DataType.Utf8` in `packages/surge/src/data-type.ts`, by the brand rules in
  [coding-standards.md](../coding-standards.md): a `string` with a brand
  property and no parameters. The walk gives the `str` field a flag, as
  `Range` gives a `num` its range (Transformer 4.14 in
  [specs/transformer.md](../specs/transformer.md)).
- The read side checks after the string is read, and the write side before
  it is written, where a guard is checked (Transformer 5.32). The check is
  `utf8.len(value) == nil`, and the message names the rule, as
  `@rbxts/surge: deserialize read a string that is not valid UTF-8`.
- The specs that name what each flag checks gain the rule: Runtime API 3.10
  and 4.7, and Transformer 5.10 and 5.14.
- Other candidates pass the same test before they become brands, such as a
  number that must be finite. The speed tier measures a candidate against
  the same rule written as a guard.
