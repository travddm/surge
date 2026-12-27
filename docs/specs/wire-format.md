# Wire format specification

Status: current
Applies to: commit `248adc5` (no tagged release yet)

## 1. Scope

This specifies the bytes a serializer writes for a value, per `Field` kind:
scalars, composites, counts and the brands that change them, `Packed<T>`,
the blob channel, and which bytes are deterministic. Which TypeScript type
walks to which `Field` kind, and which types are rejected, is classification,
and is specified in [transformer.md](transformer.md). What `serialize` and
`deserialize` return is in [runtime-api.md](runtime-api.md).

## 2. Terms

- **`Field` kind**: the intermediate form the transformer walks a type to —
  `num`, `bool`, `str`, `buffer`, `vector2`, `vector3`, `cframe`, `color3`,
  `datatype`, `colorSequence`, `numberSequence`, `enum`, `literal`,
  `literalConst`, `object`, `array`, `tuple`, `dict`, `bitSet`, `optional`,
  `taggedUnion`, `guardedUnion`, `blob`, `recursiveRef`.
- **Count**: a number written ahead of a container's contents, saying how many
  bytes or elements follow.
- **Index width**: `u8` when the list indexed has 256 entries or fewer, `u16`
  otherwise.
- **Name order**: ascending by JavaScript's `<` on strings, which compares
  UTF-16 code units.
- **Canonical literal order**: booleans, then numbers, then strings, then
  `undefined`; within one type, ascending by JavaScript's `<`, so `false`
  before `true`.
- **Packed subtree**: the type under a `DataType.Packed<T>`, including every
  type nested in it.
- **Encounter order**: the order in which a serializer reaches values while
  writing, which the read side reproduces.

## 3. General

**3.1** Every multi-byte number is little-endian, as Luau's `buffer` library
writes it.

**3.2** A value's bytes are its fields' bytes concatenated in the order this
specification gives, with no padding and no alignment, except that a packed
region and a `bitSet` (section 8) are rounded up to whole bytes.

**3.3** The bytes identify neither the shape nor a version. Reading them
requires a deserializer generated for the same type.

**3.4** A `DataType.Guarded<T, K>` writes what `T` writes. A guard changes no
byte, whatever the flags (Runtime API 3.20).

## 4. Scalars

**4.1** `num` writes one number at its width:

| Width         | Bytes | Written as                  |
| ------------- | ----- | --------------------------- |
| `f64`         | 8     | IEEE 754 double             |
| `f32`         | 4     | IEEE 754 single             |
| `u8` / `i8`   | 1     | unsigned / two's complement |
| `u16` / `i16` | 2     | unsigned / two's complement |
| `u24` / `i24` | 3     | see 4.2                     |
| `u32` / `i32` | 4     | unsigned / two's complement |

A plain `number` is `f64`. A width brand (`DataType.u8` and the rest) selects
another, and so does `DataType.Range<Min, Max, W>` (4.16).

**4.2** A `u24` or `i24` is a `u16` holding the low 16 bits followed by a `u8`
holding the high 8. An `i24` is stored in two's complement and sign-extended
on read.

**4.3** `bool` outside a packed subtree is 1 byte: `1` for `true`, `0` for
`false`.

**4.4** `str` is a count of the string's length in bytes, then those bytes.

**4.5** `buffer` is a count of its length in bytes, then those bytes. The read
side returns a new buffer, not a view of the input.

**4.6** `vector2` is 2×`f32`: `X`, `Y`, unless `Vector2D<X, Y>` sets their
widths (section 7).

**4.7** `vector3` is 3×`f32`: `X`, `Y`, `Z`, unless `Vector3D<X, Y, Z>` sets
their widths (section 7).

**4.8** `cframe` outside a packed subtree is the position, then the rotation.
The position is 3×`f32`: `X`, `Y`, `Z`, unless `Transform<X, Y, Z, R>` sets
their widths (section 7). The rotation is its matrix as 9×`f32`, column by
column: the `CFrame`'s `XVector`, `YVector` and `ZVector`, each as `X`, `Y`,
`Z`. In the names `GetComponents` gives its results, that is `R00`, `R10`,
`R20`, `R01`, `R11`, `R21`, `R02`, `R12`, `R22`. The columns are the vectors
that Roblox's `buffer.writevectorf32x3` and `CFrame.fromMatrix` take, so a later
version can write and read the same bytes a vector at a time, which measured
faster ([../research/rotation-forms.md](../research/rotation-forms.md)). The
brand's last argument can give the rotation another form (7.4). Without the
brand, a `cframe` is 48 bytes.

**4.9** `color3` is 3×`u8`: `R`, `G`, `B`, each written as
`math.floor(channel × 255)`. Nothing clamps a channel, so a channel outside
`[0, 1]` is outside what this encoding represents.

**4.10** `datatype` writes a Roblox datatype's numbers at fixed offsets and
rebuilds it on read:

| Type           | Bytes | Layout                                                              |
| -------------- | ----- | ------------------------------------------------------------------- |
| `Vector3int16` | 6     | 3×`i16`: `X`, `Y`, `Z`                                              |
| `UDim`         | 8     | `f32` `Scale`, `i32` `Offset`                                       |
| `UDim2`        | 16    | two `UDim`s: `X`, then `Y`                                          |
| `BrickColor`   | 2     | `u16` `Number`                                                      |
| `NumberRange`  | 8     | 2×`f32`: `Min`, `Max`                                               |
| `Rect`         | 16    | 4×`f32`: `Min.X`, `Min.Y`, `Max.X`, `Max.Y`                         |
| `DateTime`     | 8     | `f64` `UnixTimestampMillis`, rebuilt with `fromUnixTimestampMillis` |

**4.11** `colorSequence` and `numberSequence` are a `u8` keypoint count, then
each keypoint: an `f32` time and 3×`u8` color for a `ColorSequence`; an `f32`
time, `f32` value and `f32` envelope for a `NumberSequence`.

**4.12** `enum` is an index, at the index width, into the names of the items
its type admits, in name order. A whole enum, such as `Enum.KeyCode`, admits
every item. A union of some of its items, such as
`Enum.KeyCode.A | Enum.KeyCode.B`, admits only those, and is indexed from `0`
among them. One item alone, such as `Enum.KeyCode.A`, is a `literalConst`
(4.14) and writes no index.

**4.13** `literal` is an index, at the index width, into its values in
canonical literal order.

**4.14** `literalConst` is zero bytes. The value, a literal, `undefined` or one
enum item, is a constant of the type on both sides.

**4.15** An integer width truncates a number toward zero and wraps it modulo
its range, as 7.3 states for a component. Nothing raises without
`writeChecks` ([runtime-api.md](runtime-api.md) 3.11). With it, a number the
width cannot hold, or a fraction, raises before it is written, as 4.17 states
for a number under `DataType.Range<Min, Max, W>`
([runtime-api.md](runtime-api.md) 3.10).

**4.16** `DataType.Range<Min, Max, W>` writes a `num` at a width that `W`
chooses. With `W` a width brand, the width is that brand's. With `W`
`number`, the default, it is the first width that holds every whole number
from `Min` to `Max`: of `u8`, `u16`, `u24` and `u32` when `Min` is not
negative, of `i8`, `i16`, `i24` and `i32` otherwise, and `f64` when none of
the four does. The range writes nothing of its own.

**4.17** With `writeChecks` ([runtime-api.md](runtime-api.md) 3.10), a `num`
under `DataType.Range<Min, Max, W>` raises before it is written when the value
is not both at least `Min` and at most `Max`, which a NaN never is. Unless `W`
is `DataType.f32` or `DataType.f64`, it also raises when the value is not a
whole number.

## 5. Composites

**5.1** `object` is its properties' bytes in name order. It writes nothing of
its own, except the packed region of 8.2 when it is in a packed subtree.

**5.2** `array` is a count of its elements, then each element.

**5.3** `tuple` is its fixed elements in order, then, if it has a rest
element, a count and each rest element.

**5.4** `dict` is a count of its entries, then each entry: the key, then the
value. A `Set` writes the key alone and reads each back as `true`. The count
is written ahead of the entries.

**5.5** `optional` outside a packed subtree, or not a direct property of an
object in one, is a presence byte — `1` present, `0` absent — then the inner
value's bytes when present.

**5.6** `taggedUnion` is an index, at the index width, into its variants in
canonical literal order of their tag values, then the chosen variant's
properties as an `object`, without the tag property, which the read side
restores from the index. Where two properties could each serve as the tag,
the first in name order is the tag.

**5.7** `guardedUnion` is an index, at the index width, into its variants, then
the chosen variant's bytes. Variants are ordered by `Field` kind name in name
order. Two `literalConst` variants are ordered by canonical literal order,
with an enum item after every literal and two enum items by the enum's name
and then the item's name in name order. Two `datatype` variants are ordered
by the datatype's name in name order, and two `enum` variants by the enum's
name in name order. A `blob` variant, which stands for every opaque
constituent of the union, is the last, whatever its kind name.

**5.8** `recursiveRef` writes exactly what the type it refers to writes.

## 6. Counts, `Length<T, L>` and `Exact<T, N>`

**6.1** `str`, `buffer`, `array`, `dict` and a tuple's rest element write a
count. It is the variable-length count of 6.9 unless `DataType.Length<T, L>`
or `DataType.Exact<T, N>` sets it.

**6.2** With `L` a width — `u8`, `u16`, `u24` or `u32` — the count is written
at that width. `Length<T, L>` has no default `L`.

**6.3** With `DataType.Exact<T, N>`, where `N` is a whole number literal, no
count is written and both sides use exactly `N` bytes (for `str` and
`buffer`) or elements (for `array` and a tuple's rest). Without
`writeChecks` ([runtime-api.md](runtime-api.md) 3.11), nothing checks the
value's length: a longer value is truncated to `N`, and a shorter `str` or
`buffer` raises. A shorter `array` or tuple rest is in 6.6 and 6.7.

**6.4** A `dict` takes `Length<T, L>` but not `Exact<T, N>`.

**6.5** `Length<T, L>` and `Exact<T, N>` apply to the container they wrap,
not to containers nested inside it.

**6.6** Under `Exact<T, N>`, a shorter `array` or tuple rest writes each
missing element as `nil`. An `optional` element, or a `literal` element whose
last value in canonical literal order is `undefined`, writes `nil` as absent,
and the value reads back at its own length.

**6.7** Without `writeChecks`, under `Exact<T, N>`, a missing element
that 6.6 does not cover raises or changes the value without raising:

- a `bool` is written as `false`;
- a `literal` is written as its last value in canonical literal order;
- a `literalConst` writes nothing and reads back as its constant;
- a `guardedUnion` is written as its last variant in the order of 5.7, which
  raises unless that variant's write reads nothing of the value: a
  `literalConst`, or an `object` or a tuple whose members are all
  `literalConst`, which read back present, or a `blob`, which does as the
  next item states;
- a `blob` appends nothing to `blobs`, so a `deserialize` given those `blobs`
  reads past the end of `blobs` and raises
  ([runtime-api.md](runtime-api.md) 4.5);
- every other kind raises when its write reads the missing element. One whose
  write does not read it, such as an `object` whose properties are all
  `literalConst`, reads back as a present value.

Each element that does not raise and is not a `blob` reads back present, so
the value reads back at length `N`. With `writeChecks`, such a value raises
before any of its elements is written ([runtime-api.md](runtime-api.md) 3.10).

**6.8** A count is written at its width modulo that width's range. Without
`writeChecks`, a count too large for a `u8`, `u16` or `u24` width therefore
wraps, and the read side reads the wrapped count: 256 elements under a `u8`
count read back as none. With `writeChecks`, such a count raises
([runtime-api.md](runtime-api.md) 3.10).

**6.9** A variable-length count below 254 is one byte holding it. A count
from 254 to 65535 is the byte 254, then the count as a `u16`. A larger count
is the byte 255, then the count as a `u32`. The write uses the shortest form
that holds the count. The read accepts any form, so the byte 254 followed by
a `u16` below 254 reads as that count.

## 7. Per-component widths

**7.1** `DataType.Vector2D<X, Y>` writes a `Vector2`'s components at the
given widths, in `X`, `Y` order, and `DataType.Vector3D<X, Y, Z>` a
`Vector3`'s, in `X`, `Y`, `Z` order. `DataType.Transform<X, Y, Z, R>` does the
same for a `CFrame`'s position, and writes its rotation in the form `R` (7.4).
A form may be given in place of any of its arguments, and is the last one: in
`Transform<R>` and `Transform<X, R>`, the widths left out are the defaults of
7.2.

**7.2** `Y` and `Z` default to `X`, `X` to `f32`, and `R` to
`DataType.Matrix`, so an all-default brand produces the same bytes as the
unbranded type. A component width is never
`f64`: the transformer reports it ([transformer.md](transformer.md) 7.2).

**7.3** An integer width truncates a component toward zero and wraps it
modulo its range. Nothing raises without `writeChecks`; with it, a component
the width cannot hold, or a fraction, raises before it is written, as 4.15
states for a number ([runtime-api.md](runtime-api.md) 3.10).

**7.4** The form of a `cframe`'s rotation is one of three:

- `DataType.Matrix`, 36 bytes: 9×`f32`, as 4.8 states.
- `DataType.AxisAngle`, 12 bytes: the axis-angle vector, which is the unit
  axis scaled by the angle, from 0 to π, as 3×`f32`.
- `DataType.Quantized`, 6 bytes: 3×`i16`. Each is a component of the
  axis-angle vector, multiplied by 32767/π and rounded to the nearest
  integer, a half away from zero. The vector is rounded to `f32`s before the
  multiplication and after it. The read side multiplies each by π/32767,
  and rebuilds the rotation from that vector as it does for `AxisAngle`.

The axis and the angle are those `ToAxisAngle` returns where that angle is
between 0.1 and π − 0.1. Elsewhere they are computed from the rotation matrix
(Runtime API 5.10), because `ToAxisAngle` returns a wrong axis for a rotation
near a half turn, and an angle of 0 for a small one. At a half turn the vector
and its opposite are the same rotation, and either may be written. A `cframe`
whose rotation holds a NaN or an infinity has no axis-angle vector: what either
form writes for it is not specified, and nothing raises.

## 8. `Packed<T>`

**8.1** Inside a packed subtree, a `bool` property, an `optional` property's
presence, and the tag of a two-variant `taggedUnion` property are bits in the
enclosing object's packed region rather than bytes. This applies only to
direct properties of an object; a `bool`, an `optional` or a two-variant
`taggedUnion` anywhere else in the subtree is encoded as outside it. A
property whose type is a recursive union (Transformer 4.2) is written by its
recursion helper, as an element is, so a two-variant `taggedUnion` of that
kind keeps its index. An optional property of a recursive type keeps its
presence bit.

**8.2** An object in a packed subtree begins with its packed region: the bits of
8.4 and 8.5 for each of its properties, in name order, rounded up to whole
bytes. The bytes of its properties follow in name order.

**8.3** Bit `i` of a region is the bit of value `2^(i mod 8)` in byte
`floor(i / 8)`: least significant first. Bits past the last property are `0`.

**8.4** A packed `bool` is one bit, `1` for `true`, and writes no bytes. A
packed `optional` is a presence bit, `1` present. When present, its value's
bytes are the property's bytes in the order of 8.2. An `optional` `bool` is two
adjacent bits, presence then value, with the value bit `0` when absent, and
writes no bytes.

**8.5** A packed two-variant tag bit is `1` for the second variant in the
order of 5.6. A `taggedUnion` with more than two variants keeps its index.

**8.6** A `cframe` anywhere in a packed subtree uses the packed form, whether
or not it is a direct property:

- one header byte: bits 0–4 the rotation, `0`–`23` for an axis-aligned
  rotation and `31` for any other; bits 5–6 the position, `1` for
  `Vector3.zero`, `3` for `Vector3.one`, `0` for any other;
- then the position as 3×`f32`, unless the header gives it;
- then the rotation in the form `Transform<X, Y, Z, R>` gives it (7.4),
  `Matrix` without the brand, unless the header gives it.

So a packed `cframe` is 1, 13, 37 or 49 bytes in the `Matrix` form, 1, 13 or
25 in the `AxisAngle` form, and 1, 7, 13 or 19 in the `Quantized` form. The
header holds no form, since the type gives it. The widths of
`Transform<X, Y, Z, R>` do not apply inside a packed subtree.

**8.7** The rotation index is `xCode × 4 + rank`. The code of an axis-aligned
unit vector is `axis × 2 + negative`, where `axis` is `0` for X, `1` for Y and
`2` for Z, and `negative` is `1` when the vector points along the negative
axis. `xCode` is the code of the rotation's X vector. `rank` is the position,
from `0`, of the Y vector's code among the four codes not on the X vector's
axis, in ascending order. A vector is axis-aligned when both of its other
components are within `1e-6` of zero and the one along the axis is above 0.5
or below -0.5. A rotation is axis-aligned when its X and Y vectors both are,
and it is written as the exact rotation its index names, whatever its form.
The vectors' lengths are not compared beyond that, and the Z vector is not
compared at all.

**8.8** A `Set` anywhere in a packed subtree whose key is a `literal` without
`undefined`, or a `literalConst` other than `undefined` or an enum item, is a
`bitSet`: one bit per value the key admits, in canonical literal order, `1`
when the set holds that value. The bits are numbered as 8.3 numbers a
region's, rounded up to whole bytes, and bits past the last value are `0`. A
`bitSet` writes no count. Any other `Set` in a packed subtree is a `dict` (5.4).

## 9. The blob channel

**9.1** A `blob` writes no bytes. Its value is appended to the `blobs` array
in encounter order, and read back from `blobs` in the same order.

**9.2** A blob inside a branch that writes only when taken — an `optional`'s
inner value, or one variant of a `taggedUnion` or `guardedUnion` — is appended
only when that branch is taken.

**9.3** `unknown` and `any` are `optional(blob)`: the `optional`'s presence,
then an appended blob when the value is not `undefined`. The presence is a
byte (5.5), or a bit where 8.1 applies. A `blob` has no presence of its own;
one inside another `optional`, such as `a?: Instance`, has that `optional`'s.

**9.4** A blob inside an `array`, a tuple's rest, or a `dict` is appended once
per element or entry, in the order the elements or entries are written.

## 10. Determinism

**10.1** The bytes of a value depend only on the value and the type, not on
the file the type is declared in, other files in the program, or the order
in which the compiler created types.

**10.2** The same value serialized twice by the same build produces the same
bytes, unless the value contains a `dict`. A `dict`'s entries are written in
Luau's table iteration order, which is unspecified, so two equal values
containing one may produce different bytes. Both still deserialize to equal
values.

## 11. Conformance

A test file named `*.spec.ts` is under `tests/src/tests/`; `bytes.spec.ts`
compares whole buffers against pinned bytes. `walk.ts` and a path starting
`emit/` are under `src/` of `rbxts-transformer-surge`, and `walk.test.ts` is
its `test/walk.test.ts`, cited by `describe` block. A path starting `src/` is
in `@rbxts/surge`.

| Statement          | Pinned by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1, 4.1           | `bytes.spec.ts`: `pinsPrimitivesInNameOrder`, `pinsFloats`, `pinsFixedSizeDatatypes`; the `u32` and `i32` widths: round trip only, `numbers.spec.ts`: `roundTripsRandomIntegers`                                                                                                                                                                                                                                                                                                                                        |
| 3.2, 5.1           | `bytes.spec.ts`: `pinsPrimitivesInNameOrder`                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 3.3                | Source only: the emitter writes no header                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 3.4                | `guards.spec.ts`: `writesTheBytesOfTheUnbrandedType`; `rbxts-transformer-surge` `test/transform.test.ts`, `transform guards option`: without checks, a guarded type emits what its unbranded type does                                                                                                                                                                                                                                                                                                                  |
| 4.2                | `bytes.spec.ts`: `pinsThe24BitWidths`; the sign extension on read: `numbers.spec.ts`: `roundTripsRandomIntegers`                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.3, 5.5           | `bytes.spec.ts`: `pinsPrimitivesInNameOrder`, `pinsAnOptional`; an unpacked `false`: source only, `writeBool` in `emit/write.ts`                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.4, 5.2, 5.3, 6.1 | `bytes.spec.ts`: `pinsContainers`, `pinsABuffer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.5                | `bytes.spec.ts`: `pinsABuffer`; the new buffer: `strings.spec.ts`: `roundTripsBuffers`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4.6, 4.7           | `bytes.spec.ts`: `pinsFixedSizeDatatypes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4.8                | `bytes.spec.ts`: `pinsACFrame`, `pinsPerComponentWidths` (the order beside a narrowed position); `roblox.spec.ts`: `roundTripsACFrameExactly`                                                                                                                                                                                                                                                                                                                                                                           |
| 4.9                | The layout: `bytes.spec.ts`: `pinsFixedSizeDatatypes`. The `math.floor`: source only, `writeColor3` in `emit/write.ts`                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4.10               | `bytes.spec.ts`: `pinsVector3int16`, `pinsUDim`, `pinsUDim2`, `pinsBrickColor`, `pinsNumberRange`, `pinsRect`, `pinsDateTime`                                                                                                                                                                                                                                                                                                                                                                                           |
| 4.11               | `bytes.spec.ts`: `pinsSequences`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.12               | A whole enum: `bytes.spec.ts`: `pinsLiteralAndEnumIndexes`; `walk.test.ts`, `TypeWalker classification with fixture packages`. One item: `bytes.spec.ts`: `pinsAnEnumItemAsNoBytes`; `walk.test.ts`, `TypeWalker classification with fixture packages`. A union of some items: source only, `walkEnum` in `walk.ts` takes the members from the union's items                                                                                                                                                            |
| 4.13               | `bytes.spec.ts`: `pinsLiteralAndEnumIndexes`; `walk.test.ts`, `TypeWalker wire-format determinism`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.14               | `bytes.spec.ts`: `pinsLiteralAndEnumIndexes`; `literals.spec.ts`: `writesNoBytesForASingleLiteral`                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.15               | Source only: `writeNumberAt` in `emit/context.ts` passes the number unconverted to Luau's `buffer` writes and `bit32`. Under `DataType.Range`: `checks.spec.ts`: `wrapsANumberOutsideItsRangeWithoutWriteChecks`; a width brand: `checks.spec.ts`: `wrapsANumberOutsideItsWidthWithoutWriteChecks`, `rejectsANumberItsWidthCannotHold`                                                                                                                                                                                  |
| 4.16               | `bytes.spec.ts`: `pinsRangeWidths`; `numbers.spec.ts`: `roundTripsRangesAtTheirNarrowedWidths`; each width's edge: `walk.test.ts`, `TypeWalker Range<Min, Max, W>`                                                                                                                                                                                                                                                                                                                                                      |
| 4.17               | `checks.spec.ts`: `rejectsANumberItsRangeDoesNotAdmit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5.4                | A `Record`: `bytes.spec.ts`: `pinsContainers`. A `Set`: source only, `writeDict` in `emit/write.ts` writes the key alone, and `readDict` in `emit/read.ts` sets it to `true`; `collections.spec.ts`: `roundTripsDictionaries` round-trips one                                                                                                                                                                                                                                                                           |
| 5.6                | `bytes.spec.ts`: `pinsATaggedUnion`; the choice of tag: `walk.test.ts`, `TypeWalker wire-format determinism`; the `u16` index: source only, `writeVariants` in `emit/write.ts`                                                                                                                                                                                                                                                                                                                                          |
| 5.7                | `bytes.spec.ts`: `pinsAGuardedUnion`, `pinsAnEnumNextToAnotherType`, `pinsItemsOfTwoEnums`, `pinsAnEnumItemAsNoBytes`; `roblox.spec.ts`: `writesAnOpaqueUnionMemberAsTheLastVariantAndABlob`; the `literalConst` and `datatype` order: `walk.test.ts`, `TypeWalker wire-format determinism` and `TypeWalker classification with fixture packages`. The `u16` index: source only, `writeVariants` in `emit/write.ts`                                                                                                     |
| 5.8                | Source only: `ensureHelper` in `emit/index.ts` builds the helper from the write functions an inlined field uses; `recursion.spec.ts` round-trips recursive shapes                                                                                                                                                                                                                                                                                                                                                       |
| 6.2                | `bytes.spec.ts`: `pinsBoundedContainers`, `pinsU32LengthAsFourBytes`; a `u24` count: `walk.test.ts`, `TypeWalker Length<T, L> and Exact<T, N>`                                                                                                                                                                                                                                                                                                                                                                          |
| 6.3                | `bytes.spec.ts`: `pinsExactLengthContainers`. Truncation and a shorter `str` or `buffer`: source only, `writeStr`, `writeBuffer`, `writeArray` and `writeTuple` in `emit/write.ts` write exactly `N`                                                                                                                                                                                                                                                                                                                    |
| 6.4                | `walk.test.ts`, `TypeWalker Length<T, L> and Exact<T, N>`                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 6.5                | `bytes.spec.ts`: `pinsBoundedContainers`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 6.6                | An `optional`: `collections.spec.ts`: `padsAShortExactArrayOfOptionalsInsteadOfRaising`. A `literal`: `checks.spec.ts`: `letsAnExactArrayOfOptionalsBeShorterButNotLonger`; `literalIndexExpr` in `emit/write.ts` maps `nil` to the last index                                                                                                                                                                                                                                                                          |
| 6.7                | Source only: `writeBool`, `literalIndexExpr` and `writeVariants` in `emit/write.ts`; `pushBlob` in `emit/context.ts` stores a blob only when it is not `nil`. With `writeChecks`: `checks.spec.ts`: `rejectsAnExactLengthValueOfAnyOtherLength`                                                                                                                                                                                                                                                                         |
| 6.8                | `checks.spec.ts`: `wrapsACountPastItsWidthWithoutWriteChecks`, `rejectsACountPastItsWidth`                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 6.9                | `bytes.spec.ts`: `pinsTheLongFormsOfACount`, and the one-byte form in every pin of a count; `counts.spec.ts`: `roundTripsEachKindAtTheEdgesOfTheLongForms`; the read of a long form of a short count: `checks.spec.ts`: `rejectsAStringCutInItsCountOrItsBytes`                                                                                                                                                                                                                                                         |
| 7.1, 7.2           | `bytes.spec.ts`: `pinsPerComponentWidths`, `pinsThatDefaultedComponentWidthsMoveNoBytes`; no `f64`: `walk.test.ts`, `TypeWalker Vector2D<X, Y>, Vector3D<X, Y, Z> and Transform<X, Y, Z, R>`; the position of a form in the arguments: `walk.test.ts`, `TypeWalker Transform's rotation`                                                                                                                                                                                                                                |
| 7.3                | Source only: `writeNumberAt` in `emit/context.ts` passes the component unconverted to Luau's `buffer` writes and `bit32`; with `writeChecks`: `checks.spec.ts`: `rejectsANumberItsWidthCannotHold`, `wrapsANumberOutsideItsWidthWithoutWriteChecks`                                                                                                                                                                                                                                                                     |
| 7.4                | `bytes.spec.ts`: `pinsACFrame`, `pinsAQuantizedRotation`; `roblox.spec.ts`: `roundTripsACFrameExactly`, `roundTripsAnAxisAngleRotationWithinF32Precision`, `roundTripsAQuantizedRotationWithinItsStep`. `rotation.spec.ts`: `findsTheAxisOfAHalfTurn`, `findsTheAxisAndTheAngleOfAnyTurn`, `keepsASmallTurn`, `writesTheComputedVectorNearNoTurnAndNearAHalfTurn`. That `ToAxisAngle` is wrong there: a run in Roblox ([../research/half-turn-rotations.md](../research/half-turn-rotations.md)), which no test repeats |
| 8.1–8.4            | `bytes.spec.ts`: `pinsPackedBooleans`, `pinsPackedOptionals`, `pinsAPackedTagBit`, `pinsAnOptionalRecursiveObjectsPresenceAsABit`; a recursive union's index: source only, `packedBits` in `emit/layout.ts`                                                                                                                                                                                                                                                                                                             |
| 8.5                | `bytes.spec.ts`: `pinsAPackedTagBit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 8.6, 8.7           | `bytes.spec.ts`: `pinsAPackedCFrame`, `pinsAPackedRotationInEachForm`; `packed.spec.ts`: `snapsARotationWithinTheToleranceInEveryForm`, `packsEachAxisAlignedRotationIntoItsOwnHeaderByte`, `writesOnlyThePartsOfACFrameThatTheHeaderDoesNotGive`, `doesNotSnapARotationThatIsOnlyNearlyAxisAligned`. The rest of the rotation index: source only, `rotationIndex` in `src/cframe.ts`                                                                                                                                   |
| 8.8                | `bytes.spec.ts`: `pinsABitSet`; `packed.spec.ts`: `roundTripsRandomBitSets`; which sets: `walk.test.ts`, `TypeWalker bit sets inside Packed<T>`                                                                                                                                                                                                                                                                                                                                                                         |
| 9.1                | `roblox.spec.ts`: `passesUnknownAndInstanceValuesThroughTheBlobChannel`, `keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined`, `writesNoBlobForAnAbsentOptionalBlob`                                                                                                                                                                                                                                                                                                                                                        |
| 9.2                | The `optional` branch: `roblox.spec.ts`: `writesNoBlobForAnAbsentOptionalBlob`. The union branches: source only, `writeTaggedUnion` and `writeGuardedUnion` in `emit/write.ts` write each variant inside its branch                                                                                                                                                                                                                                                                                                     |
| 9.3                | Outside `Packed<T>`: `roblox.spec.ts`: `passesUnknownAndInstanceValuesThroughTheBlobChannel`, `keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined`; `walk.test.ts`, `TypeWalker classification with fixture packages`. The presence bit: source only, `walk.ts` gives `unknown` the `packed` flag, and `packedBits` in `emit/layout.ts` makes it a bit                                                                                                                                                                      |
| 9.4                | An `array`: `roblox.spec.ts`: `keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined`. A tuple's rest and a `dict`: source only, `writeTuple` and `writeDict` in `emit/write.ts`                                                                                                                                                                                                                                                                                                                                               |
| 10.1               | `walk.test.ts`, `TypeWalker wire-format determinism`: literal, numeric-literal and `guardedUnion` order are each sorted canonically, independent of unrelated earlier declarations                                                                                                                                                                                                                                                                                                                                      |
| 10.2               | Source only: `writeDict` in `emit/write.ts` iterates the value with no sort                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Changes

- `248adc5`: 7.4 leaves a rotation that is not finite unspecified in the
  `AxisAngle` and `Quantized` forms. No byte changes.
- `e877172`: 4.8 writes a `cframe`'s matrix column by column, where it wrote
  the rows, in every `Matrix` form, that of 8.6 included. No size changes.
- `4a05a31`: 7.4 computes the axis-angle vector from the matrix near no turn
  and near a half turn, in a packed subtree too, where it took every one from
  `ToAxisAngle`. It rounds the vector to `f32`s before it scales it, so a
  `Quantized` component can come out one step away. No size changes, and the
  read side is as it was.
- `33660ff`: 8.7 states what the header's rotation does not compare.
- `d1572b5`: 4.8 writes a `cframe`'s rotation as its matrix, 9×`f32`, where it
  wrote an axis-angle, so a `cframe` outside a packed subtree is 48 bytes, and
  8.6 a packed one whose rotation the header does not give 37 or 49. 7.1, 7.2
  and 7.4 give `DataType.Transform<X, Y, Z, R>` the form of the rotation as its
  last argument, in place of `DataType.Quantized<T>`, and 8.6 applies it in a
  packed subtree. The `AxisAngle` and `Quantized` forms write the bytes 4.8 and
  7.4 stated before.
- `9a846f8`: adds 3.4 (`DataType.Guarded<T, K>` writes what `T` writes). No
  byte changes.
- `a5d8094`: 4.6, 4.7 and 7.1 spell `DataType.Vector3D<X, Y, Z>`, where they
  spelled `DataType.Vector<X, Y, Z>`, and add `DataType.Vector2D<X, Y>` for a
  `Vector2`'s widths; 7.2 leaves `f64` out of the component widths. No byte
  of an unbranded type changes.
- `bc9b386`: 4.1, 4.15, 4.16, 4.17 and the 4.16 row of Conformance spell
  `DataType.Range<Min, Max, W>`, whose width `W` is last and defaults to
  `number`. No byte changes.
- `9a131ce`: 6.1 and 6.3 to 6.7 state the exact form as
  `DataType.Exact<T, N>`, where `Length<T, L>`'s `L` took a whole number
  literal. No byte changes.
- `6742343`: 8.8 leaves a `literalConst` that is an enum item out of a
  `bitSet`, as Transformer 4.16 does; 6.3 cites Runtime API 3.11 for a value
  without `writeChecks`. 6.7 lets a `guardedUnion`'s last variant that reads
  nothing of the value write a missing element, and raises before any element
  is written. Conformance cites `writeVariants`, the 6.6 fact of a `literal`,
  and what the cited pins leave to a round trip or the source. 8.1 gives an
  optional property of a recursive type its presence bit, and states that a
  property of a recursive union keeps its index.
- `8e086a1`: 4.15 and 7.3 raise under `writeChecks` for a number or a component
  its integer width cannot hold.
- `ca5e2ba`: adds 6.9 (the variable-length count); 6.1 makes it the count of
  an unbranded container, where it was a `u32`, and 6.2 gives `L` no
  default.
- `324c701` / `e6325ac`: no statement changes. The 6.7 row names how `pushBlob`
  leaves out a `nil` blob.
- `a99101d` / `6bf86ea`: 4.12 and 4.14 write one enum item as a
  `literalConst`, in no bytes, and 5.7 orders an enum item after the literals.
- `fb2fe0b` / `68b528a`: 5.7 puts a `blob` variant last; 6.7 follows it.
- `1cca9c2` / `a3baf44`: 5.7 orders two `enum` variants by the enum's name.
- `b7b0746` / `7422117`: 6.7 and 9.1 read blobs back from the input's
  `blobs`, since `deserialize` takes no separate `inputBlobs`.
- `86f729b` / `c8481d3`: adds 4.16 and 4.17 (`DataType.Range<T, Min, Max>`),
  7.4 (`DataType.Quantized<T>`) and 8.8 (a `bitSet`); 2, 3.2, 4.1, 4.8, 4.15 and
  8.6 follow them.
- `be5d3e6` / `04cda66`: adds 4.15 (an integer width truncates and wraps a
  number, as 7.3 states for a component).
- `fec89a8` / `e402a49`: 6.3 and 6.7 state what `writeChecks`
  changes, and 6.7 is no longer a known defect but the unchecked behavior;
  adds 6.8 (a count too large for its width wraps).
- `a597b56` / `9fc05be`: 6.7 names the future-work document that tracks it.
- `aff15c3` / `b8ace27`: corrected against the code: 4.8 (24 bytes only without
  `Transform`), 4.12 (a union of some items indexes those items), 5.7 (index
  width; `datatype` order), 6.3 (a shorter `array` or tuple rest moves to the
  new 6.6 and 6.7), 8.1 (a two-variant `taggedUnion` elsewhere), 8.2 and 8.4
  (bits per property; where a packed `optional`'s value goes), 8.7 (codes and
  `rank` order defined), 9.3 (presence bit inside `Packed<T>`); Conformance
  rows corrected.
- `378ef30` / `058495f`: first version, from Type coverage in the former
  `docs/transformer.md`.
