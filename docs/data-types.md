# Data types

`DataType` brands change how many bytes a value takes, without changing its
TypeScript type in any way the rest of the code sees:

```ts
import { DataType, createCodec } from "@rbxts/surge";

interface Snapshot {
	tick: DataType.u32; // 4 bytes instead of 8
	health: DataType.Range<0, 100>; // 1 byte, the narrowest that holds 0 to 100
	name: DataType.Length<string, DataType.u8>; // a 1-byte count
	code: DataType.Exact<string, 4>; // exactly 4 bytes, no count
	velocity: DataType.Vector3D<DataType.i16>; // 3 × 2 bytes
	cursor: DataType.Vector2D<DataType.u16>; // 2 × 2 bytes
	flags: DataType.Packed<{ grounded: boolean; crouching: boolean; target?: Player }>;
}

export const snapshot = createCodec<Snapshot>();
```

A branded value is still a `number`, `string` or object to the code that
builds it. What each brand does to the bytes is
[specs/wire-format.md](specs/wire-format.md) sections 4 and 6 to 8.

## Number widths

| Brand                           | Bytes | Holds                                |
| ------------------------------- | ----- | ------------------------------------ |
| `DataType.f64`, plain `number`  | 8     | any `number`                         |
| `DataType.f32`                  | 4     | a single-precision float             |
| `DataType.u8` / `DataType.i8`   | 1     | 0 to 255 / -128 to 127               |
| `DataType.u16` / `DataType.i16` | 2     | 0 to 65535 / -32768 to 32767         |
| `DataType.u24` / `DataType.i24` | 3     | 0 to 16777215 / -8388608 to 8388607  |
| `DataType.u32` / `DataType.i32` | 4     | 0 to 4294967295 / the signed 32 bits |

An integer width truncates a fraction toward zero and wraps a value outside
its range. A `u8` given 300 reads back 44, and with `writeChecks: true` on
the factory `serialize` raises instead
([errors-and-guarantees.md](errors-and-guarantees.md)). Choose a width that
holds every value the field takes, or state the range and let surge choose.

`DataType.Width` is the union of these, for a type that takes a width as a
parameter: `interface Sample<W extends DataType.Width> { x: W }`. A property
typed `DataType.Width` itself is a build error, since it names no width.

## Ranges: `Range<Min, Max, W>`

`DataType.Range<Min, Max, W>` states the values a number takes, from `Min` to
`Max`. The width `W` comes last, and is most often left out:

- `DataType.Range<0, 100>` is a whole number, stored at the narrowest width
  that holds the range: `u8` here. A range with a negative `Min` takes a
  signed width, and one past 32 bits an `f64`.
- `DataType.Range<0, 100, DataType.u16>` keeps the width it names. A range the
  width cannot hold is a build error, never a wider width.
- `DataType.Range<0, 1, DataType.f32>` admits fractions. Without a width, or
  with an integer width, the bounds must be whole numbers.

The range writes no bytes of its own. It is what `writeChecks` checks
([errors-and-guarantees.md](errors-and-guarantees.md)). Without it, nothing
checks the value, and one outside the width wraps as that width does.

## Counts: `Length<T, L>`

A string, a buffer, an array, a tuple's rest, a `Map`, a `Set` and a
`Record` write a count ahead of their contents: 1 byte below 254, 3 bytes up
to 65535, and 5 above. `DataType.Length<T, DataType.u8>`, `u16`, `u24` or
`u32` writes a count of that fixed width instead. A count too large for it
wraps, so 256 elements under a `u8` count read back as none. Set
`writeChecks: true` on the factory to have `serialize` raise instead
([errors-and-guarantees.md](errors-and-guarantees.md)).

`Length` applies to the container it wraps, not to containers inside it, and
always takes its second argument: only a container without it writes the
count that depends on its value. A tuple with no rest element takes no
`Length`, since it has no count. A number, as in `Length<string, 8>`, is a
build error: a length fixed with no count is `Exact`.

## Exact lengths: `Exact<T, N>`

`DataType.Exact<T, N>`, with `N` a whole number, as in `Exact<string, 8>`,
writes no count: both sides use exactly `N` bytes or elements. It applies to
a string, a buffer, an array and a tuple's rest, and to the container it
wraps only. A `Map`, `Set` or `Record` cannot take it, since the write side
counts entries as it iterates them.

A value of any other length is truncated, padded, or raises, depending on
its element type, unless `writeChecks` is set, which makes it raise. An array
of optional elements, or of a literal union that includes `undefined`, may be
shorter: the missing elements read back as absent. Use `Exact` only where the
length is fixed by construction.

## Vector and CFrame widths

`DataType.Vector2D<X, Y>` sets the width of each component of a `Vector2`,
`DataType.Vector3D<X, Y, Z>` of a `Vector3`, and
`DataType.Transform<X, Y, Z>` of a `CFrame`'s position. `Y` and `Z` default
to `X`, and `X` to `f32`, so `Vector3D<DataType.i16>` is three `i16`s. An
integer component truncates and wraps as a number width does, and
`writeChecks` holds it to its width the same way. `DataType.f64` is not a
component width: all three types hold `f32` components, so it would only add
bytes, and the transformer reports it.

A `CFrame`'s rotation takes 12 bytes. `DataType.Quantized<CFrame>` stores it
in 6, as three `i16`s, and reads back a rotation within about 1e-4 radians of
the one written, so use it only where that loss is acceptable. It composes
with `Transform`: `Quantized<Transform<DataType.i16>>` is 12 bytes in all.

## Packing: `Packed<T>`

Inside `DataType.Packed<T>`, each `boolean` property, each optional
property's presence, and the tag of a two-variant tagged union become one bit
of the object's packed region instead of a byte. The region is rounded up to
whole bytes, so up to eight of them cost one byte. A tagged union that refers
to itself keeps its tag's byte
([specs/wire-format.md](specs/wire-format.md) 8.1).

A `Set` of literal values anywhere inside `Packed<T>`, such as
`Set<"read" | "write" | "admin">`, is one bit per value it can hold, with no
count: three values fit in one byte, whatever the set holds. `Length` does not
apply to it. A `Set` of anything else keeps its count.

A `CFrame` anywhere inside `Packed<T>` takes a header byte that can stand for
a rotation aligned to the axes and for a position of zero or one. It is 1 byte
when the header stands for both, 13 when it stands for one of the two, and 25,
one byte more than outside `Packed<T>`, when it stands for neither. A
`Transform` with a width other than the default, and `Quantized`, are build
errors inside `Packed<T>`, since the packed form writes its `CFrame` its own
way.

Packing saves bytes. What it does to speed differs between the bits and a
`CFrame`, and is in [performance.md](performance.md#what-to-expect).

## Guards: `Guarded<T, K>`

`DataType.Guarded<T, K>` names a guard of yours, `K`, at a position of `T`.
The factory's `guards` option supplies it, as a function that takes a `T`
and returns whether the value is acceptable:

```ts
interface Profile {
	name: DataType.Guarded<string, "username">;
	friends: Array<DataType.Guarded<string, "username">>;
}

export const profile = createCodec<Profile>({
	readChecks: true,
	guards: { username: (name) => typeIs(utf8.len(name)[0], "number") },
});
```

The guard writes no bytes. Under `readChecks`, `deserialize` calls it on each
value it reads at a position named `K`, and raises as soon as the guard
rejects one, before it reads the rest. Under `writeChecks`, `serialize`
calls it on each value it is given there, once, before it returns. Without
the flag of its side, the guard is not called
([errors-and-guarantees.md](errors-and-guarantees.md)).

`K` is one string literal, and one key names one guard of one type: the
same `K` at several positions calls the same guard. `guards` is an object
literal at the call site, with one guard for each `K` the type names. A key
it lacks while a flag is on, a key the type does not name, and `guards`
with no flag on, are build errors. Each guard is evaluated once, where the
factory runs, so `username: t.string` or a function you declared elsewhere
works as well as an arrow written in place.

A guard that yields, as one that calls `TextService:FilterStringAsync` does,
in a type with a recursion helper falls under the rule in
[One call at a time](errors-and-guarantees.md#one-call-at-a-time): no other
call of the same serializer may start before the guard resumes.

## Combining brands

Brands nest: `Packed<{ list: Length<Array<DataType.u8>, DataType.u16> }>`
packs the object and gives the list a `u16` count. A brand applies to the type it
wraps and to nothing that type contains, except `Packed<T>`, which covers
every object, `Set` and `CFrame` inside it. A brand on a type it cannot apply
to, such as `Length<number, DataType.u8>`, is a build error.

A brand writes only the type it wraps, so a property or an index signature
added to a branded type, as in `DataType.Packed<Flags> & { coins: number }`
or an interface that extends one, is a build error too: write
`DataType.Packed<Flags & { coins: number }>`. On a primitive, a Roblox type,
an array, a tuple, a `Map`, a `Set` or a `Record`, which have no named
fields in the bytes, a marker such as
`DataType.u32 & { readonly __brand: "PlayerId" }` is allowed
([supported-types.md](supported-types.md#rejected-when-the-project-builds)).

`Length` or `Exact` around a type that already has one replaces its count,
where the outer brand applies to that type:
`Exact<Length<string[], DataType.u8>, 3>` is exactly 3 elements with no
count, and `Length<Ids, DataType.u16>` gives an alias `Ids` a `u16` count
whatever count it had.

`Guarded` combines with every brand, inside or outside it, and changes none
of them. `Guarded<Guarded<string, "a">, "b">` calls the guard `a`, then `b`.

A mapped type goes inside a brand: `Packed<Partial<Flags>>` packs a `Flags`
whose fields are each optional. Outside it, as in `Partial<Packed<Flags>>` or
`Omit<Guarded<Profile, "profile">, "name">`, the brand would still write every
field of the type it wraps, so the build fails. `Partial` over a brand on an
object is accepted where every field already admits `undefined`, since it
changes no value there. A mapped type that gives a field more data than the
brand writes, as one that turns `{ a: boolean }` into
`{ a: boolean; c: number }` does, or a wider number than its width brand, is
accepted, and the brand writes the type it wraps: `c` is lost. `Vector2D`,
`Vector3D`, `Transform`, `Range` and `Quantized` take no mapped type inside.
`Readonly` and `Required` change no value, and are accepted on either side.
Two exceptions: `Readonly` over a class with a private member, which a mapped
type leaves out, and `Readonly` over a width brand, which it turns into an
object that is not a number.

A mapped type of your own that adds `readonly` at every depth must leave the
keys that start with `_surge_` as they are. It is then accepted over a brand
on an object, a `Map` or a `Set`, but over one on an array, a tuple or a
`Record` the build can fail. Over a brand on a `number` or a `string`, as in
`Readonly<Packed<number>>`, `Readonly<Guarded<string, K>>` or
`Required<Range<0, 10>>`, the generated code does not compile yet. Nor does it
for a codec of `Readonly<Packed<boolean>>` itself, or of
`Readonly<Guarded<boolean, K>>` with no check on; inside an object both
compile. Leave the mapped type out there. An `Omit` of a method over a brand
on an array or a tuple, as `Omit<Packed<number[]>, "push">`, is accepted: the
value is still the array, and is written exactly. Over a brand on a `Map` or a
`Set`, as `Omit<Packed<Map<K, V>>, "get">`, the build fails. With
`writeChecks` on, the generated code does not compile yet for
`Omit<Guarded<number[], K>, "push">` and its like over a tuple, nor for
`Readonly` over a `Guarded` on a `boolean`, on a union of literals or on a
tuple with a rest element, for `readonly` at every depth over a `Guarded` that
is or holds a `Map` or a `Set`, or for a `Partial` over a `Guarded` that is
accepted: the value is not assignable to the guard's parameter.
