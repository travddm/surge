# Future work: pack an object's bits without `Packed<T>`

Part of the [surge](../architecture.md) design.

## What

Every object packs the bits that `Packed<T>` packs today, whether or not it
is in a packed subtree: a `bool` property, an `optional` property's presence,
and the tag of a two-variant `taggedUnion` property are each a bit of the
object's packed region (Wire format 8.1 to 8.5 in
[specs/wire-format.md](../specs/wire-format.md)). The rule of 8.1 stays: only
a direct property of an object. A `bool`, an `optional` or a tag anywhere
else, such as an array's element, keeps its byte.

`Packed<T>` keeps the two encodings that are not always smaller than the form
they replace: the packed `cframe` of 8.6 and the `bitSet` of 8.8.

Two more kinds of property become bits, inside `Packed<T>` as well as
outside it:

- A `literal` of two values, such as `"left" | "right"`, is one bit, its
  index. `flag?: true` is such a `literal`, of `true` and `undefined`.
- An `optional` two-variant `taggedUnion`, such as `state?: A | B`, is two
  bits, its presence and its tag. Today its tag is a byte after the bit.

A two-item `enum` and a two-variant `guardedUnion` keep their byte. So does
a `literal` or an `enum` of more values, which would take a field of several
bits.

A shape changes wherever an object has one of these properties and writes a
byte for it today. The spare bits of a region stay unchecked under
`readChecks`.

## Why

- No shape grows. A region of n bits is ⌈n/8⌉ bytes, and the same values
  take n bytes unpacked.
- On the one shape measured, the packed form decodes at or above the
  unpacked shape's rate since the region is read in place
  ([research/packed-bits-read-in-place.md](../research/packed-bits-read-in-place.md)),
  and encodes within the noise
  ([research/packed-against-unpacked.md](../research/packed-against-unpacked.md)).
- Today the saving goes only to an author who knows to write `Packed<T>`. Zap
  packs a struct's booleans and optional presence by default, and keeps a
  byte for each element of an array of booleans
  ([research/type-coverage-across-libraries.md](../research/type-coverage-across-libraries.md)):
  the line 8.1 draws.

Not in this change:

- The packed `cframe`. An arbitrary rotation is a byte larger and slower to
  encode packed
  ([research/packed-against-unpacked.md](../research/packed-against-unpacked.md)),
  and only the author knows whether a shape's rotations are axis-aligned.
- The `bitSet`. With at most 8 values it is never larger than the `dict` it
  replaces, and above that its size against the `dict` depends on what the
  set holds. Its speed is not measured. Applied to every `Set` of literal
  values, it would make `Length` on such a set the diagnostic `walkLength`
  reports inside `Packed<T>`, for a shape that compiles today.

## Why deferred

- It changes the bytes of most shapes. The first release freezes them for a
  game that persists surge bytes
  ([schema-fingerprint.md](schema-fingerprint.md)), so it lands before that
  release.

## How, briefly

- An object with a packed region already keeps the exact size of Transformer
  5.20, and the shared reservation of Transformer 5.5 where the region holds
  only `boolean`s ([specs/transformer.md](../specs/transformer.md)). An array
  that a loop would size keeps the scratch buffer where its elements hold a
  tag bit, since the loop measured slower there
  ([research/tag-bits-sized-ahead.md](../research/tag-bits-sized-ahead.md)).
  With a tag bit in every such object, those arrays leave the loop they take
  today outside `Packed<T>`.
- `packedBits` and `isAllPackedBits` in
  `packages/rbxts-transformer-surge/src/emit/layout.ts` take every direct
  `bool`, `optional`, two-variant `taggedUnion` and two-value `literal`
  property, and the tag an `optional` holds, and the `packed`
  flag leaves those three kinds in `field.ts`. The walk's `packed` parameter
  remains for `cframe` and `bitSet`.
- Every other read of that flag takes the bit from `packedBits` instead: the
  write of a property in `emit/write.ts`, and `minBytes` in `emit/layout.ts`,
  which must not count a byte that a bit replaces. `minBytes` leaves the
  region out today, so an array of objects that hold only bits is bounded by
  the cap on elements that read no bytes, and a few hostile bytes make
  `readChecks` create a table of up to 2^24 slots. With a region in every
  object, `minBytes` must count it.
- Wire format 4.3, 5.1, 5.5, 5.6, 8.1 to 8.5 and 9.3 state the region for
  every object, and Transformer 4.1's `Packed<T>` row, 5.5, 5.19, 5.20, 5.23
  to 5.25 and 5.32, and Runtime API 5.3, follow. [data-types.md](../data-types.md)'s Packing
  section keeps only the `cframe` and the `bitSet`,
  [supported-types.md](../supported-types.md)'s `boolean` and optional rows
  drop "inside `Packed<T>`", [performance.md](../performance.md) no longer
  offers `Packed<T>` for them, and `Packed`'s JSDoc in `packages/surge/src/data-type.ts`
  follows.
- `bytes.spec.ts` pins the region outside `Packed<T>`, `mise run bench:size`
  re-records the size table, and `mise run bench:code` the code-size table.
  In the catalog, surge's `toggles (unpacked)` row writes the packed bytes;
  the row stays for the other libraries' columns, and its description
  changes.
- An optional two-value `literal` as a property, such as
  `side?: "left" | "right"`, becomes two bits, one for its presence and one for
  its value, as an `optional` `bool` is. Today it is a `literal` of three
  values, `undefined` the last, and writes a byte.
