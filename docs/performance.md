# Performance

Put serializers in a module of their own, and mark it for native code:

```ts
// src/shared/serializers.ts
//!native
//!optimize 2
import { DataType, createCodec } from "@rbxts/surge";

export interface Move {
	position: Vector3;
	facing: DataType.u16;
}

export const move = createCodec<Move>();
```

## The two directives

`//!native` compiles the module to native code, and `//!optimize 2` compiles
it at the optimization level a published game uses. roblox-ts writes them
into the Luau as `--!native` and `--!optimize 2`, ahead of the first line of
code, where Luau reads them. Both apply to the whole file.

- **`//!optimize 2`** belongs on every module. Studio compiles at level 1 by
  default and a live game at level 2
  ([Luau comments](https://create.roblox.com/docs/luau/comments)), so pinning
  level 2 makes a profile taken in Studio a profile of what players run.
- **`//!native`** is what speeds up the generated code, and it compiles
  everything else in the file natively too. That is why the module should hold
  serializers and the types they are built from, and nothing else.

A type emits no Luau, and an import used only as a type is removed, so such a
module compiles to surge's import, each serializer's functions, and its
exports. Every line of it is code the directives are for. A module that also
holds game logic gives that logic native compilation as well, which is a
choice to make for that logic on its own terms.

Keep the module free of top-level declarations named after a Luau global the
generated code uses, such as `buffer` or `Vector3`: a module-level `const
buffer` would shadow the global for every serializer in the file
([specs/transformer.md](specs/transformer.md) 6.5). A module that holds only
serializers and types has none.

surge does not add the directives itself. The generated code is written into
the calling module, so a directive surge added would apply to code surge did
not write.

What the directives are worth on the generated code is measured in
[research/file-directives-on-generated-code.md](research/file-directives-on-generated-code.md).

## Large modules

Native code generation compiles a module up to a limit on its total size.
Each function past the limit runs interpreted, and the rest of the module
stays native. Every serializer in a module counts toward that limit, on both
sides, so a module of many serializers of large types can pass it. Studio's
Output then names each function it left interpreted:

```text
Native code generation failed to compile some of the module functions:
Function 'deserialize' at line 18740 exceeded total module instruction limit
```

Move serializers into a second module marked the same way until the message
is gone. How many properties a module holds before it reaches the limit is
measured in
[research/native-code-limits.md](research/native-code-limits.md).

## What to expect

- **Against flamework-binary-serializer**, surge encodes and decodes faster on
  every shape in the benchmark catalog that both have, and writes fewer bytes
  on most of them. The numbers are in
  [benchmarks/speed.md](benchmarks/speed.md) and
  [benchmarks/size.md](benchmarks/size.md).
- **Against hand-written Luau** that writes the same bytes, on the ten
  shapes of the benchmark catalog that have a hand-written codec, surge's
  encode and its decode each run within a tenth of it
  ([benchmarks/speed.md](benchmarks/speed.md)). The `CFrame` array among them
  is in the default `Matrix` form.
  A shape that surge cannot size ahead of its write pays a cost once per
  call
  ([research/exact-sizing.md](research/exact-sizing.md),
  [research/exact-sizing-with-loops.md](research/exact-sizing-with-loops.md)),
  and the other shapes of the benchmark catalog are not measured against
  hand-written Luau.
- **`Packed<T>`**, whose bytes are in
  [data-types.md](data-types.md#packing-packedt): packed booleans and
  optionals encode and decode at about the speed of unpacked ones
  ([benchmarks/speed.md](benchmarks/speed.md)), and an arbitrary `CFrame`
  encodes slower packed in every form, the quantized one timed as interpreted
  code only
  ([benchmarks/speed.md](benchmarks/speed.md),
  [research/packed-against-unpacked.md](research/packed-against-unpacked.md),
  [research/half-turn-rotations.md](research/half-turn-rotations.md)).
  Pack a `CFrame` when its size matters more than its encode time.
- **The form of a `CFrame`'s rotation**: the default `Matrix` form decodes
  faster than `AxisAngle` and `Quantized`, and encodes slower
  ([research/rotation-forms.md](research/rotation-forms.md#correction-2026-12-27)).

The numbers in [benchmarks/speed.md](benchmarks/speed.md) are of native code.
Studio 0.751 has native code generation off by default, and a local flag,
`FFlagLuauCodegen`, turned it on for that run. Where it is off, a module
marked `//!native` runs interpreted, and those numbers do not describe it.
Whether live servers have it on was not checked.

Each benchmark result is one shape in a warm loop on one machine. Measure a
game's own shapes before deciding on the strength of one.

## What the checks cost

`readChecks` compares what a decode reads against the input's length, and
checks the input's shape on every call, which costs a decode a few percent
([research/read-checks-cost.md](research/read-checks-cost.md)). It belongs on
the server,
for what clients send, and not where the bytes are the game's own
([errors-and-guarantees.md](errors-and-guarantees.md)).

`writeChecks` adds a comparison to every narrowed `Length`, every `Exact`,
every `Range` number, and every number or component of an integer width it
writes, and nothing to a type with none of these. Turn it on where such a
value is built at run time.
