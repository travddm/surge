# Future work: generated code performance

Part of the [surge](../architecture.md) design. Open work on how fast the
code the transformer generates runs. What has been measured is under
[docs/research/](../research/README.md):

- [generated-code-against-hand-written.md](../research/generated-code-against-hand-written.md)
  — the inline reservation, and the gap to hand-written Luau it left.
- [per-call-overhead.md](../research/per-call-overhead.md) — the blob side
  channel and `finishWrite`'s copy.
- [file-directives-on-generated-code.md](../research/file-directives-on-generated-code.md)
  — what `--!native` and `--!optimize 2` are worth.
- [noise-in-the-speed-tier.md](../research/noise-in-the-speed-tier.md) — how
  far apart two runs of unchanged code land, which is the band every
  measurement here is read against.
- [tables-around-serialize.md](../research/tables-around-serialize.md) — the
  tables around a `serialize()` call, and the call to `finishWrite`.
- [one-reservation-per-array.md](../research/one-reservation-per-array.md) —
  reserving an array's fixed-size elements once, ahead of its loop.
- [one-reservation-per-string.md](../research/one-reservation-per-string.md) —
  reserving a string's count and bytes at once.
- [exact-sizing.md](../research/exact-sizing.md) — creating the result at its
  exact size, and the per-call gap it closed.
- [sized-read-tables.md](../research/sized-read-tables.md) — creating a read's
  table at its size and storing each element at its index.
- [per-element-encode.md](../research/per-element-encode.md) — reading a
  `CFrame`'s position once, and a numeric write loop that measured slower.
- [nested-object-values.md](../research/nested-object-values.md) — reading a
  nested object's value once.
- [exact-sizing-with-loops.md](../research/exact-sizing-with-loops.md) —
  sizing a shape by a loop ahead of its result, which pays on an array of
  unions and not on an array of strings or a dictionary.
- [size-and-read-locals.md](../research/size-and-read-locals.md) — reading a
  sized write's value through its own locals, and holding a `deserialize`'s
  read state in locals.
- [hand-written-union-and-packed-bits.md](../research/hand-written-union-and-packed-bits.md)
  — the tagged union and the packed toggles against hand-written Luau.
- [packed-bits-read-in-place.md](../research/packed-bits-read-in-place.md) —
  reading each byte of a packed region once and testing its bits in place.
- [union-write-tested-once.md](../research/union-write-tested-once.md) —
  writing a union by testing each variant once.
- [variant-index-reservation.md](../research/variant-index-reservation.md) —
  reserving a variant's index with its fields, which measured as no change.
- [size-reads-tag-once.md](../research/size-reads-tag-once.md) — a tagged
  union's size reading its tag once.
- [native-on-the-package.md](../research/native-on-the-package.md) — what
  `--!native` is worth on the package's own modules.
- [datatype-values.md](../research/datatype-values.md) — reading a
  datatype's value once, which measured as no change and was withdrawn.
- [blob-channel-inline.md](../research/blob-channel-inline.md) — appending
  and reading blobs inline, in the serializer's own state.
- [blob-array-sizing.md](../research/blob-array-sizing.md) — sizing an array
  of objects that hold a blob by its count.
- [object-array-loop-sizing.md](../research/object-array-loop-sizing.md) —
  sizing an array of objects that hold a string by a loop over them.
- [string-and-dict-loops-again.md](../research/string-and-dict-loops-again.md)
  — the loop over an array of strings and over a dict, measured again and not
  kept.
- [recursion-write-cursor.md](../research/recursion-write-cursor.md) — a
  recursion helper's write cursor passed as an argument, and what the read
  state in the closure costs on a tree.
- [blob-list-length.md](../research/blob-list-length.md) — the blob list
  created at the most blobs a value appends.
- [blob-store-by-index.md](../research/blob-store-by-index.md) — each blob
  stored at a counted index rather than with `table.insert`.
- [tagged-union-attribution.md](../research/tagged-union-attribution.md) —
  where the tagged union's gap to the hand-written codec goes, measured within
  one process.
- [tagged-union-closed.md](../research/tagged-union-closed.md) — a size loop's
  constant bytes added once, and a datatype's value read once, which closed
  it.
- [tuple-reservations.md](../research/tuple-reservations.md) — a tuple's
  fixed-size elements in one reservation, and a tuple of them fixed-size.
- [array-of-arrays-loop.md](../research/array-of-arrays-loop.md) — an array
  of arrays sized by a loop over its rows.
- [enum-and-cframe-rows.md](../research/enum-and-cframe-rows.md) — a
  `CFrame` read into one constructor from a quaternion, and an enum write
  by `Value` and a `CFrame` write from `GetComponents`, which measured
  slower.
- [baseline-cframe-read.md](../research/baseline-cframe-read.md) — the
  hand-written codec's `CFrame` read through a quaternion, which leaves it
  ahead of surge's on decode.
- [variable-length-counts.md](../research/variable-length-counts.md) — a
  variable-length count by default, and the encode it slowed where the
  generated code reads a length or compares a count twice.
- [count-read-once.md](../research/count-read-once.md) — a count's length
  read once in a size loop, and a count compared once in its write.
- [enum-index-by-item.md](../research/enum-index-by-item.md) — an enum's
  index keyed by the item itself, with no read of its `Name`.
- [cold-paths-in-one-call.md](../research/cold-paths-in-one-call.md) — the
  generated code made smaller where it runs rarely or once.
- [cursor-known-values.md](../research/cursor-known-values.md) — each
  reservation at the cursor's known value, outside a loop's body, and why
  not inside one.
- [optional-length-once.md](../research/optional-length-once.md) — an
  optional string's value and length bound once, ahead of the result.
- [packed-cframe-quaternion.md](../research/packed-cframe-quaternion.md) — a
  packed `CFrame`'s general rotation read through a quaternion.
- [empty-closure-and-dead-checks.md](../research/empty-closure-and-dead-checks.md)
  — no closure where it would declare nothing, no capacity check that cannot
  fire, and a fixed-size optional read once.
- [write-state-in-locals.md](../research/write-state-in-locals.md) — a
  scratch-path `serialize`'s buffer, capacity and cursor held in locals.
- [joined-reservations.md](../research/joined-reservations.md) — a string's
  reservation joined with the fixed-size bytes beside it.

This document holds what is still open.

## What

**The per-call gap to hand-written Luau.** On the flat struct and the nested
object, surge's encode and decode are within the band that two runs of
unchanged code disagree by
([size-and-read-locals.md](../research/size-and-read-locals.md)). On the
`CFrame` array it is to be measured again: the runs cited here timed it in
the `AxisAngle` form, and it writes `Matrix`. In the `AxisAngle` form its
encode was within that band, and the hand-written codec was ahead on its
decode
([baseline-cframe-read.md](../research/baseline-cframe-read.md)). The one
difference in that read is the `Vector3` surge reads the rotation into, where
the hand-written codec held three numbers; three numbers would take two more
locals than 5.5 counts for a `cframe` of that form. The `Matrix` form reads
no `Vector3`. The gap had
a part paid once per call and a part paid per element
([generated-code-against-hand-written.md](../research/generated-code-against-hand-written.md)
and its correction), and the papers listed above measured each change that
closed it. The packed toggles are within the band on both halves
([packed-bits-read-in-place.md](../research/packed-bits-read-in-place.md)).
Both halves are within the band on the tagged union
([tagged-union-closed.md](../research/tagged-union-closed.md)), the tuples
([tuple-reservations.md](../research/tuple-reservations.md)), the
leaderboard
([object-array-loop-sizing.md](../research/object-array-loop-sizing.md)), the
tree ([recursion-write-cursor.md](../research/recursion-write-cursor.md)), the
instance references
([blob-store-by-index.md](../research/blob-store-by-index.md)) and the nested
arrays ([array-of-arrays-loop.md](../research/array-of-arrays-loop.md)) as
well. What
the other rows pay against hand-written Luau is not measured.

**What is left per call.** A shape that keeps the scratch buffer still has
two costs a shape sized exactly (Transformer 5.20 in
[specs/transformer.md](../specs/transformer.md)) does not: `finishWrite`'s
copy, and the capacity check. One that reaches a recursion helper keeps its
scratch state in the closure as well (Transformer 5.3), since the helper
reserves through it.
A nested object inside a run of Transformer 5.5 still reads its path once per
property. A sized write reads twice the length of an array whose
count has a fixed width, and what its size reads inside a loop or a branch,
such as a union's bytes, or an optional's whose value varies in size, other
than a `str`'s or a `buffer`'s with a variable-length count, its write reads
again.

One design the `finishWrite` probe did not reach: handing the caller a buffer
surge owns and reuses, which removes the allocation as well as the copy. It
would have to be an opt-in API, since a reused buffer is dead the moment
anything calls `serialize()` again, and what it is worth is unmeasured. The
cursor codec (Runtime API 3.15 in
[specs/runtime-api.md](../specs/runtime-api.md)) writes into a buffer the
caller owns and reuses instead. The speed tier's `surge (cursor)` column
times writing that way against `serialize` (Benchmark harness 4.14 in
[specs/benchmark-harness.md](../specs/benchmark-harness.md)), and no paper
has compared the two yet.

**A cursor codec's write.** A cursor codec writes every shape through the
scratch path, with a capacity check at each reservation (Transformer 5.3). A
shape sized exactly could check the room for its size once, and write with no
check per reservation. That is a second form of the body, and the
`surge (cursor)` column is the cell that measures it.

**Kinds exact sizing leaves out.** An array of unions, of objects whose size
varies, and of arrays, is sized by a loop ahead of the result (Transformer
5.20); the loop paid on each
([exact-sizing-with-loops.md](../research/exact-sizing-with-loops.md),
[object-array-loop-sizing.md](../research/object-array-loop-sizing.md) and
[array-of-arrays-loop.md](../research/array-of-arrays-loop.md)). It did not
where an object in the array holds a tagged union's tag as a bit, so such an
array keeps the scratch buffer
([tag-bits-sized-ahead.md](../research/tag-bits-sized-ahead.md)). The
same loop measured slower than the scratch buffer over an array of strings,
twice, and over a dictionary, then as no change
([string-and-dict-loops-again.md](../research/string-and-dict-loops-again.md)),
so those keep it. Why the loop pays on unions, objects and arrays and not on
strings was not probed; the number of reservations an element makes does not account for it. A
recursive type is not sized, and a walk that counts it ahead of the write cost
more than the scratch buffer on the tree
([recursion-write-cursor.md](../research/recursion-write-cursor.md)). A
sequence and a packed `CFrame` are not sized, and neither is anything that
holds one. A sequence could be sized from its keypoint count, which reads its
`Keypoints` property a second time, and what that read costs is not
measured. A packed `CFrame`'s size is in the header its runtime function
chooses, so sizing one needs a function of the package that computes the
header without writing it, and the write would then compute the header a
second time for each `CFrame`.

**Fewer reservations.** A run of consecutive fixed-size properties of one
object shares one reservation, and a nested object whose properties all have
a fixed size joins the run around it, and so do a tuple's consecutive
fixed-size elements, and a tuple of only those (Transformer 5.5). An array of
fixed-size
elements reserves all of them at once (Transformer 5.18), and a `str` or a
`buffer` its count, its bytes and the fixed-size bytes beside it (Transformer
5.19), and a union variant's
index the fixed-size bytes that start the variant (Transformer 5.25). Outside
a loop's body, adjacent reservations move the cursor once, and at a known
offset read no position from it (Transformer 5.30), which crosses the
boundary of a nested object: the deeply nested object's `count` and `flag`
are written at 0 and 2. The places below reserve more often than the bytes
require. Merging reservations changes no byte, because reservation order is
byte order either way.

- **In a loop's body.** Folded the same way, loop bodies measured slower on
  the instance references' encode, by about a tenth, and on the guarded
  union's decode, by more than unchanged code moved, for what is not known
  ([cursor-known-values.md](../research/cursor-known-values.md)). A loop's
  body is left as the emitter wrote it.
- **A tuple's rest.** A tuple's fixed-size rest elements still reserve one at
  a time, where an array's reserve all at once (Transformer 5.18), with
  `reserveElements`. Sharing the fixed elements' reservation paid
  ([tuple-reservations.md](../research/tuple-reservations.md)), on the
  tuples row, which has no rest; the tuples with a rest row is where this
  would be measured.

**Buffer vector calls.** Roblox's `buffer.writevectorf32x3` and
`buffer.readvectorf32x3` move three `f32`s in one call. Three encodings already
hold such triples, so adopting the calls changes no byte: a `Vector3`, a
`CFrame`'s position, and the three columns of a `CFrame`'s matrix, which
`CFrame.fromMatrix` rebuilds. Each can adopt them on its own, inside
`Packed<T>` too. A component of another width keeps its own call. In a probe
interpreted by Studio they about halved the time of a `Vector3` and of a
`CFrame` ([rotation-forms.md](../research/rotation-forms.md)). A `CFrame`'s
write would also hold fewer locals than the thirteen Transformer 5.5 counts.
Two things block it: `@rbxts/types` 1.0.966 does not declare the calls, and
Lune 0.10.5, which runs the round-trip suite, does not have them.

**Smaller items.** The scratch buffer only grows, so one large
payload pins its memory for the module's lifetime. A change that shrinks it
must leave it at least the 64 bytes it is created with: a reservation known
to end within them checks no capacity (Transformer 5.30). An object large enough to be emitted in
blocks is read as `const result = {}` plus one assignment per field, so its
table grows by rehashing instead of being sized once by a table constructor.
A tuple's table is created at the number of its fixed elements (Transformer
5.21), because the rest's count follows them in the bytes, so a tuple with a
rest still grows its table as the rest is stored. Where an object's packed
region holds a two-variant tag, the region's byte compares the tag property,
and the union's write then reads the property again into a local for its own
tests (Transformer 5.25): two reads where the write could bind one local for
both. A value whose tag property has an `__index` metamethod runs it twice.

**The per-function `@native` attribute, and typed Luau.** Neither is reachable
through the AST roblox-ts hands a transformer. `@native` has no `ts.factory`
representation, and the only text-injection path, a synthetic leading
comment, always renders as a real `--` comment, so it would come out as an
inert `--@native`. `@roblox-ts/luau-ast`'s `SyntaxKind` has forty node kinds
and none is a type, so the emitter cannot write an annotation either.

Both are reachable by rewriting the `.luau` file after roblox-ts has written
it, which `rbxts-transform-luau` (npm, 1.0.1) does: it reads what it needs out
of the checker, finds the output path from `outDir` and `rootDir`, and
rewrites the emitted text — hoisting a `--!` line, annotating
`local function` signatures, promoting never-reassigned locals to `const`.

- **`@native` per function** would make the file-shape recommendation below
  unnecessary, by marking the generated functions instead of the module. It
  is valid before a function expression (`Parser::parseAttributedFunction`,
  no FFlag gate), so it can sit on `serialize = function(value)` and nothing
  else. But `rbxts-transform-luau` matches `local function NAME(`, which does
  not reach an anonymous function expression inside a table constructor, so
  it is a contribution there or a pass of surge's own, not something that
  works for a consumer today. This stays open.
- **Type annotations** pay only where inference fails, and on surge's shape
  that is a value arriving through `TS.import`. Annotating both sides of a
  synthetic writer and helper was worth a small fraction of what `--!native`
  is worth on the generated code, and nothing without it
  ([file-directives-on-generated-code.md](../research/file-directives-on-generated-code.md)
  and its second correction): not enough to pay for a pass which rewrites
  files roblox-ts has written.
- **`const`** measured as no change against `local`, with the directive and
  without, and Lune 0.10.5 cannot parse it, so emitting it would break the
  round-trip suite. Nothing is lost by its absence.

**Injecting the directives.** [performance.md](../performance.md) recommends
both file directives on a module that holds only serializers, and surge does
not add them itself: the generated code is inlined into the call site's own
file (Transformer 5.1 in [specs/transformer.md](../specs/transformer.md)), so
a file-level `--!native` would also compile whatever unrelated code that file
holds. If surge is ever to inject it, the check is not "one serializer call
and its export": a module may declare several serializers, and may import
types from anywhere, since none of that
reaches the Luau. What a check would have to establish is that the module
emits no other runtime code, which is a statement about what its statements
compile to and not about how many serializers it declares. `--!optimize 2` is
the weaker case, since it changes how well a file is compiled and not what it
means, but it is still not surge's to decide for a file surge does not own.

## Why deferred

Every item here is measurement-driven, and the method is settled: a change is
its own run against a reference taken in the same session, scoped as
[testing.md](../testing.md#benchmarks) requires, and read against the
untouched libraries in the same runs as controls. The
per-call gap is closed on the flat struct, the nested object, the `CFrame`
array's encode in the `AxisAngle` form, the packed toggles, the leaderboard, the tree, the instance
references, the tagged union, the tuples and the nested arrays.
Everything else is small, or has had a row to be measured on only since the
catalog gained the tuples with a rest and the sequences (Benchmark harness
3.1 in [specs/benchmark-harness.md](../specs/benchmark-harness.md)).

The items with a row come after the planned changes to the bytes, which
change the paths a packed object takes, and before the
first release, which records the speed tier on its code
([README.md](README.md)). No item changes a byte, so an item the release
does not take stays open here for a later release.

## How, briefly

- Measure each change on its own, as a probe or a before-and-after pair,
  with the untouched columns in the same run as the control. Read medians,
  not single cells: how far two runs of unchanged code differ, on a column and
  on a cell, is [noise-in-the-speed-tier.md](../research/noise-in-the-speed-tier.md).
- A golden check in `test/golden.test.mjs` for each change that lands. The
  read loop's, the tagged union's, the `CFrame`'s, the shared reservation's,
  the read table's, the blob channel's, the size's locals, the read state's,
  the packed region's, the size's tag, the blob array's count, the loop's
  boundary, the recursion helper's cursor, the blob list's length and the
  blob's counted index, the datatype's value read once and the tuple's shared
  reservation are there already, and so are the file pragmas on both sides.
- Predict nothing from the compiled output. Whether a cost is paid per element
  or per call was the heuristic this document used to lean on, and the blob
  channel broke it: a per-call allocation was measurable, and whether a
  per-call `buffer.copy` of two kilobytes costs anything is not settled. Which
  kind of work a change removes says more than when it happens.
- Keep a before-and-after pair within one compilation mode. The fixtures and
  the baseline carry `--!native`, so a comparison with a build that did not
  measures a change of compilation mode as well.
