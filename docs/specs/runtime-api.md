# Runtime API specification

Status: current
Applies to: commit `9241ece` (no tagged release yet)

## 1. Scope

This specifies `@rbxts/surge`, the runtime package: the API a consumer calls,
what `deserialize` does with input it did not write, the helpers generated
code calls into, and how the package's version is coupled to the
transformer's. The bytes an encoding writes are in
[wire-format.md](wire-format.md), and what the transformer emits for a call
in [transformer.md](transformer.md). How to install the two
packages is in [../getting-started.md](../getting-started.md).

## 2. Terms

- **Factory**: `createCodec`, `createSerializer`, `createDeserializer`, or
  `createCursorCodec`.
- **`serialize`** and **`deserialize`**: the functions 3.1 to 3.3 return. A
  cursor codec's functions have the same names (3.15), and a statement covers
  them only where it names a cursor codec.
- **Call site**: one call of a factory with a type argument, which the
  transformer replaces with a serializer generated for that type.
- **Generated code**: the Luau the transformer emits in place of a call site.
- **Blob channel**: the array of values a serializer passes alongside the
  buffer rather than writing into it (`blobs`).
- **Checks**: the `readChecks` option of `CodecOptions`.
- **Helper ABI**: the functions this package's `abi` module exports for
  generated code to call, as distinct from the API a consumer calls.

## 3. The consumer API

**3.1** `createCodec<T>(options?: CodecOptions<T>): Codec<T>` returns a
`serialize` and a `deserialize` function for `T`:

```ts
type Serializer<in out T> = (value: T) => Serialized<T>;
type Deserializer<in out T> = (input: Serialized<T>) => T;

interface Codec<in out T> {
	serialize: Serializer<T>;
	deserialize: Deserializer<T>;
}

// What createCodec and createDeserializer return under readChecks (3.14).
interface CheckedDeserializer<in out T> {
	(input: Serialized<T>): T;
	(input: unknown): T;
}

interface CheckedCodec<in out T> {
	serialize: Serializer<T>;
	deserialize: CheckedDeserializer<T>;
}

// One of the two, by 3.6.
type Serialized<T> = buffer | { buffer: buffer; blobs: Array<defined> };
```

**3.2** `createSerializer<T>(options?: Pick<CodecOptions<T>, "writeChecks" | "guards">)`
returns the `serialize` function alone, typed `Serializer<T>`.

**3.3** `createDeserializer<T>(options?: Pick<CodecOptions<T>, "readChecks" | "guards">)`
returns the `deserialize` function alone, typed `Deserializer<T>`.

**3.4** Every factory call site must be replaced by the transformer at compile
time. A factory that runs untransformed raises a string saying that
`rbxts-transformer-surge` is not registered in the project's `tsconfig.json`
`plugins`; it has no other behavior.

**3.5** The buffer `serialize(value)` returns, alone or as the table's
`buffer`, holds exactly the bytes written for `value` and no more: its length
is the encoded size.

**3.6** `Serialized<T>` is the table `{ buffer, blobs }` when `T` can hold a
blob field, as 3.12 decides, and `buffer` otherwise. Where it is the table,
`blobs` holds the values the encoding passed through the blob channel, in the
order the encoding met them, and is empty when there were none.

**3.7** `deserialize(input)` takes what `serialize` returned, and reads a
value of `T` from it: from `input` itself where `Serialized<T>` is `buffer`,
and otherwise from `input.buffer`, taking blob fields from `input.blobs` in
the order `serialize` produced them.

**3.8** `CodecOptions.readChecks` and `CodecOptions.writeChecks` must be
written as literals at the call site, because the transformer decides from
them what to emit. Each defaults to `false`. `readChecks` governs
`deserialize` (section 4) and `writeChecks` governs `serialize` (3.10 and
3.11). `CodecOptions.guards` must be written as an object literal at the
call site, and runs only under one of the two (3.20).

**3.9** The package exports the `DataType` namespace of width, length
(`Length`, `Exact`), range, per-component width (`Vector2D`, `Vector3D`,
`Transform`)
and packing brands, the forms of a `CFrame`'s rotation that `Transform` takes
(`Matrix`, `AxisAngle`, `Quantized`), the guard brand `Guarded` (3.20), and
`DataType.Width`, the union of the
width brands, for a type over widths to take as a constraint. What each
brand does to the bytes is in [wire-format.md](wire-format.md). A property
typed `DataType.Width` itself is a diagnostic (Transformer 7.2).

**3.10** With `writeChecks`, `serialize` raises a string beginning
`@rbxts/surge:` for a value that does not fit its type: a
`DataType.Exact<T, N>` value that is not `N` long, a count larger than the
`u8`, `u16` or `u24` width `DataType.Length<T, L>` gives it, a number that
its `DataType.Range<Min, Max, W>` does not admit
([wire-format.md](wire-format.md) 4.17), and a number with no range that its
integer width cannot hold, or a fraction in one, a component of a
`DataType.Vector2D<X, Y>`, a `DataType.Vector3D<X, Y, Z>` or the position of
a `DataType.Transform<X, Y, Z, R>` included
([wire-format.md](wire-format.md) 4.15 and 7.3). An `array` or tuple rest
under `Exact<T, N>` whose element is `optional`, or a `literal` that
includes `undefined`, may be shorter than `N`, which
[wire-format.md](wire-format.md) 6.6 makes valid; only a longer one raises.
It also raises for a value a guard rejects (3.20).

**3.11** Without `writeChecks`, `serialize` does not examine lengths, counts
or numbers: an `Exact<T, N>` value is truncated or padded as
[wire-format.md](wire-format.md) 6.3 and 6.7 state, a count too large for its
width wraps as 6.8 states, and a number outside its width wraps as 4.15
states, whatever its `DataType.Range`. `writeChecks` examines no other value,
except through the guards of 3.20, and no number of a float width that has no `DataType.Range`: a plain
`number`, an `f32` and an `f64` hold any number.

**3.12** `Serialized<T>` decides in the type system whether `T` can hold a
blob field, by the rows of Transformer 4.1 that make a `blob`: `unknown`,
`any`, an `Instance` or another Roblox type the transformer does not encode,
an encoded Roblox type with properties of its own, and a type with no
properties. It looks through unions, arrays, tuples, `Map`, `Set`, objects,
records and the `DataType` brands, and meets each type on a recursive path
once. Where it cannot tell, it is the table, whose `blobs` is then always
empty. A type that declares its own `_nominal_*` property is one such `T`. A
call site other than a cursor codec's whose `serialize` writes, or whose
`deserialize` reads, a blob where `Serialized<T>` is `buffer` is a diagnostic
(Transformer 7.3).

**3.13** The package's own exports are the four factories, `createCursor`,
the types `Codec`, `CheckedCodec`, `Serializer`, `Deserializer`,
`CheckedDeserializer`, `Serialized`, `CodecOptions`, `Guards`, `Cursor`
and `CursorCodec`, and `DataType`. The helper ABI is a module of its own (5.1).

**3.14** With checks, `createCodec` returns `CheckedCodec<T>` and
`createDeserializer` returns `CheckedDeserializer<T>`, whose second call
signature takes `unknown` as well as the first's `Serialized<T>`.
`deserialize` reads an input of the shape `Serialized<T>` names, as 3.7
states, and any other input raises by 4.11.

**3.15** `createCursorCodec<T>(options?: CodecOptions<T>): CursorCodec<T>`
returns functions that write values of `T` into, and read them from, a cursor
the caller owns, which codecs of different types can share:

```ts
interface Cursor {
	buffer: buffer;
	offset: number;
	blobs: Array<defined>;
	blobIndex: number;
}

interface CursorCodec<in out T> {
	serialize: (cursor: Cursor, value: T) => void;
	deserialize: (cursor: Cursor) => T;
	size: number | undefined;
}
```

**3.16** A cursor codec's `serialize(cursor, value)` writes at
`cursor.offset` of `cursor.buffer` the bytes `serialize(value)` writes for
`value`, and sets `cursor.offset` past them. Where they do not fit,
`cursor.buffer` becomes a new buffer that holds every byte of the old one
before `cursor.offset`, followed by the value; a buffer the caller read from
`cursor.buffer` before the call is then not the one written to. It appends
the value's blobs to `cursor.blobs`, after the values already in it, in the
order 3.6 states. `writeChecks` governs it as it governs `serialize(value)`
(3.10 and 3.11). It does not check the cursor, which the caller builds: for
a `T` that writes bytes, an `offset` past the buffer's length raises a Luau
error, not one of the package's.

**3.17** A cursor codec's `deserialize(cursor)` reads a value of `T` at
`cursor.offset` of `cursor.buffer`, takes its blobs from `cursor.blobs`
starting at `cursor.blobIndex`, and sets both past what it read. Under
`readChecks`, each read is bounded against the length of `cursor.buffer`, and
a count against the bytes after the read cursor in it (4.2 and 4.3), not
against the end of the value: a count that the bytes of later values can
hold is admitted, and those bytes are read as its elements. It does not check
the cursor itself, which the caller builds.

**3.18** `size` is the number of bytes every value of `T` writes, where that
does not depend on the value, and `undefined` otherwise: the size of
Transformer 5.20 where it reads nothing of the value. A `T` that 5.20 does
not size has none.

**3.19** `createCursor(bytes?: buffer, blobs?: Array<defined>): Cursor`
returns a new cursor whose `buffer` is `bytes`, whose `blobs` is `blobs`, and
whose `offset` and `blobIndex` are 0. It holds `bytes` and `blobs`
themselves, not copies. `bytes` defaults to a buffer of no bytes, which a
cursor codec's `serialize` grows as 3.16 states, and `blobs` to a new empty
list on each call.
`createCursor` is not a factory: the transformer does not replace a call to
it, and 3.4 does not apply.

**3.20** `DataType.Guarded<T, K extends string>` is `T` with the name `K`
of a caller's guard on it, and writes what `T` writes. `K` is one string
literal, and one `K` names one guard, of one `T` (Transformer 4.18).
`CodecOptions<T>.guards`, typed `Guards<T>`, supplies the guards: an object
with one property for each `K` that `T` names, at any depth, each a
`(value) => boolean` that takes that `K`'s `T`. Under `readChecks`,
`deserialize` raises `@rbxts/surge: deserialize read a value its "<K>"
guard rejects` once it has read a value its guard returns a falsy value
for, before it reads anything after it. Under `writeChecks`, `serialize`
raises `@rbxts/surge: serialize given a value its "<K>" guard rejects`
before it returns, and calls each guard once for each value at its
position, though 5.9 reads a value twice. Where a `Guarded` wraps a
`Guarded`, the inner guard runs first. A guard runs only under the flag of
its side, and a `guards` given where no flag is set, a key `T` names that
`guards` lacks while a flag is set, and a key `T` does not name are
diagnostics (Transformer 7.3). Each guard expression is evaluated once,
when the factory runs.

## 4. What `deserialize` does with input it did not write

**4.1** Without checks, `deserialize` does not examine its input. On bytes
that no `serialize` of the same `T` produced, its behavior is unspecified: it
may raise a Luau `buffer` error, return a wrong value, or run a loop for as
long as a count in the input says.

**4.2** With checks, every read is bounded against the length of `input`. A
`CFrame` inside `Packed<T>` is bounded in two steps, because its size is in
its header: the header byte, then the bytes the header says follow.

**4.3** With checks, the count ahead of an `array`, a tuple's rest or a `dict`
is bounded against the bytes left in `input`: the count times the element's
minimum size must not exceed them. Where that minimum is zero, the count must
not exceed 2^24 instead. The minimum is a lower bound: it is zero for an
element that reads no bytes, and also for some elements that do, such as a
`recursiveRef`. The length ahead of a `str` or `buffer`, and the keypoint count
of a `ColorSequence` or `NumberSequence`, are bounded only by 4.2, through the
reads they lead to.

**4.4** With checks, an input that fails a bound in 4.2 or 4.3 raises a string
beginning `@rbxts/surge:`.

**4.5** Reading past the end of `blobs` raises a string beginning
`@rbxts/surge:`, with or without checks.

**4.6** Reading a blob field from an input that has no `blobs` raises a
string beginning `@rbxts/surge:`, with or without checks.

**4.7** Checks examine lengths and counts, the two indexes of 4.9, and what
the guards of 3.20 accept. An input
that passes them deserializes to a value of the right type, except in its blob
fields: each holds whatever `blobs` holds at its position, which checks
do not examine. Which value of the right type it is, such as a number outside
the range a caller expects, is the caller's to check, and that includes a
number outside its `DataType.Range<Min, Max, W>`: checks do not compare it.
A guard (3.20) is where a caller checks the value at a position.

**4.8** The input buffer and the read cursor are reset at the start of every
`deserialize` of a `T` that reads bytes, and the blob index at the start of
every `deserialize` of a `T` that has a blob field — which is every call that
can read one. A call that raised leaves no state that a later call reads, so a
`pcall` around `deserialize` is sufficient to reject an input.

**4.9** With checks, an `enum` index past the items its type admits, and a
packed `CFrame` header whose rotation code is from 24 to 30, raise a string
beginning `@rbxts/surge:`.

**4.10** Without checks, the two indexes of 4.9 are not examined, as 4.1
states: an `enum` index past its items reads back as `undefined`, and a packed
rotation code from 24 to 30 raises a Luau error that does not begin
`@rbxts/surge:`.

**4.11** With checks, an input that is not of the shape `Serialized<T>`
names raises a string beginning `@rbxts/surge:` before anything is read:
where `Serialized<T>` is `buffer`, any input but a buffer, and where it is
the table, any input but a table whose `buffer` is a buffer and whose
`blobs` is a table.

## 5. The helper ABI

**5.1** Generated code calls only the following exports of the package's
`abi` module, which it imports as `@rbxts/surge/abi`: a subpath that the
package's `typesVersions` maps to its compiled `out/abi`, so that the import
names no build directory. Their signatures are part of the coupling in
section 6. Generated code also imports the type `Guards` (3.20) from that
module, type-only, which compiles to nothing.

| Export                                                              | Called                                                                                                      | Contract                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grow`                                                              | when a reservation passes the capacity                                                                      | `grow(current, live, needed)` returns a buffer of at least `needed` bytes, and no shorter than `current`, whose first `live` bytes are `current`'s, and its length. `current` may have no bytes.                                                                    |
| `finishWrite`                                                       | once per `serialize`, except as 5.4 and 5.9 state                                                           | `finishWrite(written, size)` returns a new buffer of exactly `size` bytes holding `written`'s first `size`.                                                                                                                                                         |
| `writePackedMatrix`, `writePackedAxisAngle`, `writePackedQuantized` | per `CFrame` inside `Packed<T>`, the one of its form                                                        | writes the packed form at the given offset and returns the bytes it used.                                                                                                                                                                                           |
| `readPackedMatrix`, `readPackedAxisAngle`, `readPackedQuantized`    | per `CFrame` inside `Packed<T>`, the one of its form                                                        | reads the packed form at the given offset and returns the value and the bytes it used.                                                                                                                                                                              |
| `rotationVector`                                                    | per `CFrame` in the `AxisAngle` or `Quantized` form outside `Packed<T>` whose angle is near 0 or π (5.10)   | `rotationVector(value)` returns the axis of `value`'s rotation times its angle, computed from the matrix.                                                                                                                                                           |
| `writeLongCount`                                                    | per variable-length count of 254 or more of an `array` or a tuple's rest in a sized buffer, and of a `dict` | `writeLongCount(target, offset, count)` writes the long form of Wire format 6.9 at `offset`: the marker byte, then a `u16` or a `u32`. It returns the offset after it.                                                                                              |
| `writeLongString`                                                   | per `str` of 254 or more bytes in a sized buffer                                                            | `writeLongString(target, offset, source, len)` writes `len` as `writeLongCount` does, then `source`'s `len` bytes, and returns the offset after them.                                                                                                               |
| `writeLongBuffer`                                                   | per `buffer` of 254 or more bytes in a sized buffer                                                         | as `writeLongString`, for a `buffer` `source`.                                                                                                                                                                                                                      |
| `growLongCount`, `growLongString`, `growLongBuffer`                 | as `writeLongCount`, `writeLongString` and `writeLongBuffer`, in the scratch buffer                         | each takes the buffer and its `capacity` ahead of the offset, grows the buffer as `grow` does where what it writes passes `capacity`, writes as the `writeLong` function of its kind does, and returns the buffer, its capacity and the offset after what it wrote. |
| `readLongCount`                                                     | per variable-length count whose first byte is 254 or more                                                   | `readLongCount(source, offset, marker)` reads the long form whose marker, at `offset`, is `marker`, and returns the count and the offset after it.                                                                                                                  |

**5.2** The package owns no scratch buffer and no byte cursor. Each generated
serializer declares, in the closure it is emitted into, the scratch buffer,
capacity and write cursor its `serialize` uses and the read cursor its
`deserialize` uses, and reserves bytes inline, and the blob channel's state
of 5.5. A `serialize` sized exactly declares its own, in 5.9,
and so does a `deserialize` of a `T` that holds no recursive type
(Transformer 4.2 and 5.3). A `serialize` of such a `T` that is not sized
exactly declares its own cursor, and copies the scratch buffer and its
capacity from the closure on each call and stores them back before it
returns. A cursor codec's `serialize` and `deserialize` take this
state from the cursor on each call, as locals of their own where `T` holds no
recursive type, and into the closure otherwise (3.16 and 3.17).

**5.3** Neither side of a `Packed<T>` bit region calls a helper. The write
side is emitted inline, one whole byte at a time, and the read side reads
each of the region's first 32 bytes once, and a later byte once per bit, and
tests its bits inline (Transformer 5.24).

**5.4** A `serialize` of a `T` that reserves no bytes, such as a `T` whose
every field is a `blob`, has no scratch buffer. It calls neither `grow` nor
`finishWrite`, and its `buffer` is `buffer.create(0)`.

**5.5** The blob channel's state belongs to the serializer, as 5.2 states:
the list a `serialize` returns, and the list a `deserialize` was given and
the index of its next blob. A `serialize` creates a new list each call, and
blobs are appended and read inline. A serializer whose `T` holds no recursive
type declares this state in `serialize` and `deserialize` themselves, so it
belongs to a call (Transformer 5.9). Such a `serialize` creates its list at
the most blobs its value appends, where Transformer 5.9 counts them, for
which it reads the length of each `array` that holds a blob one more time,
unless the size bound that length to a local (Transformer 5.20), and, before
it reads one inside an `optional`, the presence of that `optional`.
Otherwise it creates the list empty. A value whose `__len`
metamethod answers that read differently changes only the length the list is
created at, unless `table.create` does not accept the answer, which raises.

**5.6** The state of 5.2 belongs to a serializer, not to a call. A
`serialize` must not start while a `serialize` of the same serializer is
running, and a `deserialize` must not start while a `deserialize` of the same
serializer is running, whatever `T` is, and neither may a cursor codec's
`serialize` or `deserialize` while a call of the same function of that codec
is running. No cursor codec's `serialize` or `deserialize` may start into a
cursor while another into the same cursor is running, whatever codec makes
it: each takes the cursor's offset when it starts and stores its own back
when it ends, so the running call overwrites what the other wrote or read.
A call that starts anyway resets the cursor that the running call uses,
where the serializer holds it, and a `serialize` that copies the scratch
buffer from the closure (5.2) writes over the bytes the running call has
written in it. The running `serialize` then returns wrong bytes without an
error, and the running `deserialize` reads the rest of its value from the
other call's input.

**5.7** A serializer runs code that it did not generate only through the
metamethods of a table it is given, and through its guards (3.20). Only a
metamethod or a guard can therefore start a call that 5.6 forbids: by calling
a serializer itself, or, in the case of a guard and of the iterator function
that an `__iter` metamethod returns, by yielding while another thread calls
one. A guard is a Luau function, which may yield. Luau lets that iterator
yield from release 0.736, and from release 0.722 behind a flag; in an earlier
release, the yield raises. `__index`, `__newindex` and `__len` cannot
yield.

**5.8** A call of one serializer may start while a call of a different
serializer is running. Each call then returns what it returns when it runs
alone.

**5.9** A `serialize` of a `T` that the transformer sizes exactly (Transformer
5.20) creates its result at that size and writes into it. It calls neither
`grow` nor `finishWrite`, and its buffer and write cursor belong to the call.
It reads each length, count and presence it sizes the result from twice, once
to size the result and once to write it, except one that the size binds to a
local (Transformer 5.20), which it reads once: the length of a `str`, of a
`buffer`, or of an `array` whose count is variable-length, and the presence
of an `optional` whose value it binds. It reads the length of an `array`
that holds a blob one more time for its blob list, as 5.5 states. It makes
the tests of each union whose variants differ in size, a tag's comparisons or
a guarded union's guards, twice. It iterates twice each `array` whose
elements are unions, objects or arrays whose size varies, so an `__iter`
metamethod's iterator runs twice in one call. A value whose metamethods answer
the second read or iteration differently gets a result of the wrong size: a
longer answer raises, and a shorter one leaves bytes at the end that
`deserialize` does not read.

**5.10** `rotationVector` takes the nine rotation components from one
`GetComponents` call, forms the quaternion from a component of at least a
half, and returns its axis times its angle, which is from 0 to π, and
`Vector3.zero` for no rotation. For a `CFrame` whose X and Y vectors are
exactly the axes it returns `Vector3.zero` without computing it, which for a
rotation is the same result.
The packed writes of the `AxisAngle` and `Quantized` forms call it for the
same angles as generated code does (Transformer 5.27), where the header does
not already give the rotation (Wire format 8.7).

## 6. Version coupling

**6.1** Generated code calls the helper ABI of section 5 with no version
negotiation. A consumer must pin `@rbxts/surge` and `rbxts-transformer-surge`
to the same release and must update them together.

**6.2** Nothing checks, at compile time or at run time, that the two pinned
versions match. A mismatch surfaces as a call to a helper that does not exist
or whose contract has changed.

## 7. Conformance

A test file named `*.spec.ts` is under `tests/src/tests/`. A path starting
`emit/` is under `src/` of `rbxts-transformer-surge`, and a path starting
`src/` is in `@rbxts/surge`.

| Statement                   | Pinned by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1–3.3                     | `factories.spec.ts`: round trip through a codec and through a separate serializer and deserializer                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 3.4                         | Source only: `notConfigured` in `src/serializer.ts`; no test runs a factory untransformed                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3.5                         | `bytes.spec.ts`, which compares every pinned encoding's whole buffer, except the long forms of a count, whose head and length it compares                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3.6                         | `roblox.spec.ts`: `passesUnknownAndInstanceValuesThroughTheBlobChannel`, `keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined`, `writesNoBlobForAnAbsentOptionalBlob`; the buffer alone: `factories.spec.ts`: `passesTheBufferAloneForAShapeWithNoBlob`, and `test/golden.test.mjs`: a shape with no blob field returns the buffer alone; the empty array: `rbxts-transformer-surge` `test/transform.test.ts`, `transform (end-to-end)`                                                                                                                                                                                              |
| 3.7                         | `factories.spec.ts`: `passesTheBufferAloneForAShapeWithNoBlob`; `test/golden.test.mjs`: `deserialize` takes what `serialize` returned; `rbxts-transformer-surge` `test/transform.test.ts`, `transform (end-to-end)`: the declared table at a `createDeserializer` call site                                                                                                                                                                                                                                                                                                                                                     |
| 3.8                         | `test/golden.test.mjs`: a serializer without `readChecks` carries no read-side check, and one with it carries them; `rbxts-transformer-surge` `test/transform.test.ts`: `transform readChecks option`, `transform writeChecks option`                                                                                                                                                                                                                                                                                                                                                                                           |
| 3.9                         | Source: `src/data-type.ts`; `bytes.spec.ts` pins the bytes of each brand but `DataType.i32`, which `numbers.spec.ts` round-trips                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3.10                        | `checks.spec.ts`: `rejectsAnExactLengthValueOfAnyOtherLength`, `letsAnExactArrayOfOptionalsBeShorterButNotLonger`, `rejectsACountPastItsWidth`, `rejectsANumberItsRangeDoesNotAdmit`, `rejectsANumberItsWidthCannotHold`                                                                                                                                                                                                                                                                                                                                                                                                        |
| 3.11                        | `checks.spec.ts`: `wrapsACountPastItsWidthWithoutWriteChecks`, `wrapsANumberOutsideItsRangeWithoutWriteChecks`, `wrapsANumberOutsideItsWidthWithoutWriteChecks`; a float width: `rejectsANumberItsWidthCannotHold`; `collections.spec.ts`: `padsAShortExactArrayOfOptionalsInsteadOfRaising`                                                                                                                                                                                                                                                                                                                                    |
| 3.12                        | `rbxts-transformer-surge` `test/transform.test.ts`, `transform (end-to-end)`: the declared result has a blobs array exactly when the walk finds a blob, on fourteen shapes; every call site under `tests/src/`, each of which Transformer 7.3 would reject. Source: `Serialized` in `src/serializer.ts`                                                                                                                                                                                                                                                                                                                         |
| 3.13                        | `test/golden.test.mjs`: generated code imports its helpers from the package's abi module, whose second half reads `out/index.d.ts`. Source: `src/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 3.14                        | `checks.spec.ts`: `rejectsAnythingButABufferForAShapeWithNoBlob`, `rejectsAnythingButItsTableForAShapeWithABlob`; `rbxts-transformer-surge` `test/transform.test.ts`, `transform readChecks option`: a caller passing `unknown`, and without `readChecks` it does not type-check                                                                                                                                                                                                                                                                                                                                                |
| 3.15                        | `cursor.spec.ts`: every test; `rbxts-transformer-surge` `test/transform.test.ts`, `transform generated code`: a cursor codec's generated code passes the type check, and takes its state from the cursor                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 3.16                        | `cursor.spec.ts`: `writesTwoCodecsIntoOneCursorAndReadsThemBackInOrder` (the same bytes as `serialize`), `growsTheBufferAndKeepsTheBytesBeforeTheValue`, `appendsBlobsAfterTheOnesAlreadyInTheCursor`; `test/golden.test.mjs`: a cursor codec writes into the caller's buffer and gives its state back                                                                                                                                                                                                                                                                                                                          |
| 3.17                        | `cursor.spec.ts`: `writesTwoCodecsIntoOneCursorAndReadsThemBackInOrder`, `appendsBlobsAfterTheOnesAlreadyInTheCursor`, `boundsAReadByTheBufferNotByTheValue`                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 3.18                        | `cursor.spec.ts`: `givesTheConstantSizeOfATypeThatHasOne`; `rbxts-transformer-surge` `test/transform.test.ts`: a cursor codec's generated code (`size: 5`, `size: undefined`)                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 3.19                        | `cursor.spec.ts`: `createsACursorAtTheStartOfItsBufferAndBlobs`, and every other test, whose cursors `createCursor` makes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 3.20                        | `guards.spec.ts`: every test; `rbxts-transformer-surge` `test/transform.test.ts`: `transform guards option`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 4.1                         | Source only: the unchecked read path under `emit/`; a statement of what is not guaranteed has nothing to pin                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 4.2–4.4                     | `checks.spec.ts`: `rejectsATruncatedPayload`, `rejectsATruncatedPackedCFrame`, `rejectsACountTheInputCannotHold`, `rejectsACountOfElementsThatReadNoBytes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.3 (no over-rejection)     | `checks.spec.ts`: `acceptsWhatSerializeWrote`, `acceptsEveryKindThatReadsACount`, `acceptsEmptyContainers`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.3 (minimum size, lengths) | Source only: `minBytes` in `emit/layout.ts`; `readStr`, `readBuffer` and `readSequence` in `emit/read.ts` check no count                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.5                         | With checks: `checks.spec.ts`: `rejectsAReadPastTheEndOfTheBlobs`. Without: source only, `nextBlob` in `rbxts-transformer-surge` `src/emit/context.ts`, which emits the check whatever `readChecks` is                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4.6                         | Source only: `nextBlob` in `rbxts-transformer-surge` `src/emit/context.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.7                         | `checks.spec.ts`: `acceptsWhatSerializeWrote`; a `DataType.Range`: `rbxts-transformer-surge` `test/emit.test.ts`, `Emitter write-side checks`. Source only for what checks do not examine: the emitter compares no value but the two indexes of 4.9, and `nextBlob` in `rbxts-transformer-surge` `src/emit/context.ts` reads the element of the input's `blobs` as it is                                                                                                                                                                                                                                                        |
| 4.8                         | Source only: the generated `deserialize` prologue, with `beginReadBlobsStatements` in `rbxts-transformer-surge` `src/emit/context.ts`; no test raises and then deserializes again                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4.9                         | `checks.spec.ts`: `rejectsAnEnumIndexPastItsItems`, `rejectsAPackedRotationCodeThatNamesNoRotation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 4.10                        | Source only: `enumFromIndexExpr` in `emit/read.ts`; `readPackedMatrix`, `readPackedAxisAngle` and `readPackedQuantized` in `src/cframe.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.11                        | `checks.spec.ts`: `rejectsAnythingButABufferForAShapeWithNoBlob`, `rejectsAnythingButItsTableForAShapeWithABlob`; `test/golden.test.mjs`: a serializer with `readChecks` carries them. Source only for the order: `buildCheckedDeserialize` in `src/index.ts` of `rbxts-transformer-surge` checks before the body                                                                                                                                                                                                                                                                                                               |
| 5.1                         | `test/golden.test.mjs`: generated code imports its helpers from the package's abi module. Source: the calls the emitter makes under `emit/`, and the exports of `src/abi.ts`; a buffer of no bytes: `cursor.spec.ts`: `growsTheBufferAndKeepsTheBytesBeforeTheValue`; a buffer no shorter than `current`: `cursor.spec.ts`: `growsNoBufferSmallerThanItWasGiven`; the long counts: `counts.spec.ts`: `roundTripsEachKindAtTheEdgesOfTheLongForms`, on both paths, for each kind; the capacity `grow` returns: `test/golden.test.mjs`: a reservation past the capacity grows the buffer and takes its capacity in one assignment |
| 5.2                         | `test/golden.test.mjs`: consecutive fixed-size fields share one reservation, inline, a deserialize that reaches no recursion helper holds its input and cursor in locals, and a serialize on the scratch path that reaches no recursion helper holds its state in locals; a cursor codec: `rbxts-transformer-surge` `test/transform.test.ts`, a cursor codec's generated code                                                                                                                                                                                                                                                   |
| 5.3                         | `test/golden.test.mjs`: a packed region is written and read inline, with no per-bit helper                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 5.4                         | Source only: `finishWriteExpression` and `writeStateDecls` in `emit/context.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5.5                         | `test/golden.test.mjs`: a blob is appended and read inline, with no call into the package, and a blob list is created at the most blobs its value appends; `rbxts-transformer-surge` `test/transform.test.ts`: a shape with a blob field, a blob reachable only through a recursion helper, and an optional that holds an array of blobs; `roblox.spec.ts`: `roundTripsOptionalListsOfBlobsThatAreAbsent`                                                                                                                                                                                                                       |
| 5.6                         | Source only: `writeStateDecls` and `readStateDecls` in `emit/context.ts` declare the state once per closure where the serializer holds it, and `beginWriteStatements` and `beginReadStatements` reset it per call, or declare it where the call holds it, and `endWriteStatements` gives the closure back its scratch buffer; no test re-enters a serializer                                                                                                                                                                                                                                                                    |
| 5.7                         | Source only: the emitter reads a value's properties, lengths and `for … in` iterations under `emit/`, and calls nothing else of the value's. Which metamethods may yield is Luau's: `luaD_call` and `luaD_performcally` in its `VM/src/ldo.cpp`. No test yields inside `serialize`, because Lune 0.10.5 bundles Luau 0.709                                                                                                                                                                                                                                                                                                      |
| 5.8                         | `overlap.spec.ts`: `runsAnotherSerializerInsideAnIterator`, a call from inside an `__iter` iterator. A call while an iterator is suspended is not run, as the 5.7 row states                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5.9                         | `test/golden.test.mjs`: a shape sized exactly creates its result at that size and checks no capacity, and a size binds the locals its write reads, ahead of the result; `overlap.spec.ts`: `iteratesAnArrayOfUnionsOnceForItsSizeAndOnceForItsWrite`, `iteratesAnArrayOfObjectsOnceForItsSizeAndOnceForItsWrite` and `iteratesAnArrayOfArraysOnceForItsSizeAndOnceForItsWrite`. Source only for a second read that differs: `exactSize` in `emit/size.ts`                                                                                                                                                                       |
| 5.10                        | `rotation.spec.ts`: `findsTheAxisOfAHalfTurn`, `findsTheAxisAndTheAngleOfAnyTurn`, `keepsASmallTurn` (and `Vector3.zero` for no rotation), `writesTheComputedVectorNearNoTurnAndNearAHalfTurn`. Source only for the early return, `rotationVector` in `src/rotation-vector.ts`: without it, every fact gives the same result                                                                                                                                                                                                                                                                                                    |
| 6.1–6.2                     | Source only: no version field is read or written by either package                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |

## Changes

- `9241ece`: 5.5 reads the presence of an `optional` before the length of an
  `array` of blobs inside it.
- `a74c5de`: 3.18 no longer names an object whose packed region holds a tag
  bit as one with no size, since Transformer 5.20 sizes it.
- `248adc5`: 3.10 names a `Transform`'s position, which is all of it that
  `writeChecks` examines. 5.10 states the early return of `rotationVector` as
  one with the same result.
- `4a05a31`: 5.1 adds `rotationVector`, and 5.10 states it.
- `d1572b5`: 3.9 names the forms of a `CFrame`'s rotation, and 5.1 has one
  function per form for a packed `CFrame`, where it had one for all.
- `9a846f8`: adds 3.20 (`DataType.Guarded<T, K>` and the `guards` option);
  3.1 to 3.3 and 3.15 type the options by `T`, 3.8, 3.10, 3.11 and 4.7 name
  the guards, 3.9 lists the brand, 3.13 exports `Guards`, 5.1 imports it, and
  5.7 counts a guard as code the serializer did not generate.
- `adf3119`: 3.15 to 3.17, 3.19, 5.2 and 5.6 name a cursor codec's functions
  `serialize` and `deserialize`, where they named them `write` and `read`;
  section 2 adds the two names as terms, which cover a cursor codec's only
  where a statement names one.
- `a5d8094`: 3.9 and 3.10 name `DataType.Vector2D<X, Y>`, and spell
  `DataType.Vector3D<X, Y, Z>` where they spelled `DataType.Vector<X, Y, Z>`.
- `bc9b386`: 3.10 and 4.7 spell `DataType.Range<Min, Max, W>`.
- `9a131ce`: 3.9 lists `DataType.Exact<T, N>` among the length brands, and
  3.10 and 3.11 name it for the exact form, which was `Length<T, N>` with a
  whole number literal.
- `6742343`: 3.11 excepts a float width under a range from what `writeChecks`
  leaves unexamined; 5.9 reads once every length and presence the size binds
  (Transformer 5.20), not only a `str`'s or a `buffer`'s length, and names the
  unions and arrays it reads twice. 3.9 names the per-component brands; 3.12
  adds the read side to its diagnostic; 3.16 limits its Luau error to a `T`
  that writes bytes; 3.18 gives no size to a `T` Transformer 5.20 does not
  size; 5.3 reads a region's bytes past its first 32 once per bit; 5.5 reads a
  bound length from its local; 5.7 names `__newindex`. Conformance 3.5 and 3.9
  name what `bytes.spec.ts` leaves out.
- `7915680`: 5.6 adds that a `serialize` that copies the scratch buffer from
  the closure writes over the bytes a running call has written in it.
- `5745202`: 5.2 has a `serialize` that is not sized exactly, of a `T` that
  holds no recursive type, declare its own cursor and copy the scratch buffer
  and its capacity from the closure on each call.
- `8e086a1`: 3.10 adds a number with no range that its integer width cannot
  hold, a `Vector` or `Transform` component included; 3.11 excepts only a
  float width.
- `15cc851`: 3.9 names `DataType.Width` among the exports.
- `e189678`: 2 and 5.1 name the helper module `abi`, imported as
  `@rbxts/surge/abi`, a subpath mapped to `out/abi`, where they named
  `out/abi` itself.
- `085f4ea`: 5.1's `grow` returns a buffer no shorter than the one it was
  given, which Transformer 5.30 relies on.
- `766cb9a`: 5.1 adds `writeLongString`, `writeLongBuffer`, `growLongCount`,
  `growLongString` and `growLongBuffer`; `writeLongCount` returns the offset
  after the count, and `grow` the new buffer's length with it.
- `ca5e2ba`: 5.1 adds `writeLongCount` and `readLongCount`, the long forms of
  Wire format 6.9.
- `dcf78f4`: adds 3.19 (`createCursor`) and names it in 3.13, and section 2
  names `createCursorCodec` among the factories.
- `d3fd281` / `fbdc265`: 5.6 forbids overlapping calls into one cursor, and
  3.16 states that `write` does not check the cursor.
- `c783929` / `fbdc265`: adds 3.15 to 3.18 (the cursor codec), names its exports in 3.13 and its
  state in 5.2 and 5.6, and lets `grow` take a buffer of no bytes (5.1).
- `8375f07` / `46bffef`: 5.9 names an `array` of arrays among those a sized `serialize` iterates
  twice.
- `11b4a64` / `680cff4`: 5.5 creates the list at its count only where
  Transformer 5.9 counts it, and 5.9 names the third read of an `array` that
  holds a blob.
- `693f5ce` / `680cff4`: 5.5 creates a serializer's blob list at the most blobs
  its value appends.
- `685401a` / `8727491`: 5.9 names an `array` of objects among those a sized
  `serialize` iterates twice.
- `54cd356` / `9056ffd`: no statement changes. The 4.7 row names where
  `nextBlob` is now.
- `c298e3b` / `9cbe5e5`: 5.1 drops the five blob exports, 5.5 gives the blob channel's state
  to the serializer, inline, and 5.2, 5.7 and 5.8 no longer except it.
- `5b102af` / `c006601`: 5.3 has the read side of a bit region call no
  helper either; 5.1 drops `unpackBit`.
- `68f9922` / `499d768`: 5.2 has a `deserialize` of a `T` that holds no
  recursive type declare its own read state.
- `4338a95` / `bdabc6c`: 5.9 reads once the length of a `str` or a `buffer`
  that the size binds to a local.
- `d60c411` / `9bce939`: 5.9 iterates only an `array` of unions twice.
- `a59fabc` / `01801d5`: 5.9 states that a union's tests are made twice.
- `5c83147` / `5cd0208`: 5.9 states that a `dict`, and an `array` whose
  elements vary in size, are iterated twice.
- `bea5fc0` / `015e1f3`: adds 5.9 (a `serialize` sized exactly owns its
  buffer and cursor for the call); 5.1, 5.2 and 5.6 follow it.
- `a564714` / `642062d`: 3.14 states what `readChecks` makes `createCodec`
  and `createDeserializer` return, which an unnumbered paragraph after 3.3
  said; Conformance rows 3.1–3.3 and 4.7 corrected.
- `85f2241` / `642062d`: 3.14 and 4.11 accept only the shape `Serialized<T>`
  names, where they accepted either; 3.1, 3.3 and 3.13 name `CheckedCodec<T>`
  and `CheckedDeserializer<T>` in place of the types' second parameter.
- `0849e60` / `802a94f`: adds 3.14 (with checks, `deserialize` takes
  `unknown`) and 4.11 (the input's shape is checked); 3.1 and 3.3 give the
  types a second parameter for what `deserialize` takes.
- `b7b0746` / `7422117`: 3.1–3.3 name `createCodec`, `Codec<T>`,
  `Serializer<T>`, `Deserializer<T>` and `CodecOptions`; 3.7:
  `deserialize` takes what `serialize` returned; 3.8 names `readChecks`;
  adds 3.13 (what the package exports); 5.1: the helpers are in `out/abi`;
  5.3: `packBit` is removed; 2 and 4.5–4.7 follow them.
- `4801267` / `32ca81c`: 3.1, 3.5, 3.6 and 3.12: `Serialized<T>` is the
  buffer itself for a `T` that can hold no blob; 3.1 no longer describes
  fbs's `Serializer<T>`.
- `984a9cc` / `08bd04e`: 3.1 and 3.6 give `serialize` the result type
  `Serialized<T>`, which has no `blobs` array for a `T` that can hold no blob;
  adds 3.12 (how `Serialized<T>` decides).
- `9fcca62` / `0710f5d`: adds 5.8 (a call of a different serializer may
  overlap), pinned by `overlap.spec.ts`; 5.7 names the Luau release from
  which an `__iter` iterator may yield.
- `1bfb702` / `0710f5d`: adds 5.6 (a serializer is not re-entrant, whatever
  `T` is) and 5.7 (what can start a second call, including an `__iter`
  iterator that yields); 5.5 points at 5.7.
- `86f729b` / `c8481d3`: 3.9 names the range and quantization brands; 3.10
  and 3.11 add a number under `DataType.Range<T, Min, Max>` to what
  `writeChecks` examines, and 4.7 states that checks do not.
- `be5d3e6` / `04cda66`: the Scope points at `getting-started.md` for
  installation.
- `fec89a8` / `17fda41`: adds `writeChecks`. 3.2, 3.3 and 3.8 give
  each factory the options of its own side; adds 3.10 (what `writeChecks`
  rejects) and 3.11 (what `serialize` does without it).
- `a7cb730` / `84e0abb`: the two gaps in `checks` closed. 4.2 (a
  packed `CFrame` is bounded) and 4.9 (checks reject an `enum` index past its
  items and a rotation code that names no rotation) now state guarantees;
  4.7 (a value of the right type, blob fields excepted) and 4.10 follow them.
- `a597b56` / `9fc05be`: 4.9 and 4.10 name the future-work document that tracks them.
- `aff15c3` / `b8ace27`: corrected against the code: 4.2 (a packed `CFrame`
  read is not bounded), 4.3 (which counts are bounded, and how), 4.7 (unchecked
  indexes), 4.8 (a `T` that reads bytes), 5.1 (`finishWrite` for a `T` that
  reserves no bytes), 5.2 (the blob channel is the exception); adds 4.9, 4.10,
  5.4 and 5.5; Conformance rows corrected.
- `c1cb304` / `058495f`: 5.3 states that `packBit` is a public primitive and
  that the bit region is written one whole byte at a time; the Scope and 3.9
  point at the new specifications.
- `78af06a` / `058495f`: first version, from `docs/serde.md`. Corrects that
  document's statement that the factories have no runtime body (3.4).
