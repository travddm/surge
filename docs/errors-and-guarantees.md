# Errors and guarantees

What each side checks, what it raises, and what it leaves to the game.

```ts
import { createCodec, createDeserializer } from "@rbxts/surge";

// Bytes this game wrote, such as its own DataStore: no checks needed.
const inventory = createCodec<Inventory>();

// What a client sent, read on the server: checked, and in a pcall.
const readRequest = createDeserializer<TradeRequest>({ readChecks: true });

const [ok, request] = pcall(() => readRequest(input));
```

## Two options

|                | `readChecks`                                                                                                                                                                                                | `writeChecks`                                                                                                                                                                                                                                                                                                                                          |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Governs        | `deserialize`, a cursor codec's included                                                                                                                                                                    | `serialize`, a cursor codec's included                                                                                                                                                                                                                                                                                                                 |
| Guards against | input a client crafted, read on the server                                                                                                                                                                  | a value of the game's own that does not fit its `DataType` brands                                                                                                                                                                                                                                                                                      |
| Rejects        | an input that is not what `serialize` returns, a read past the end, a count the rest cannot hold, an enum index past its items, a packed rotation code that names none, a value its `Guarded` guard rejects | an `Exact<T, N>` value longer than `N`, or shorter where its elements cannot be absent, a count too large for its `u8`, `u16` or `u24` width, a number its `Range<Min, Max, W>` does not admit, a number, or a component of a `Vector2D`, a `Vector3D` or a `Transform`'s position, its integer width cannot hold, a value its `Guarded` guard rejects |
| Taken by       | `createDeserializer`, `createCodec`, `createCursorCodec`                                                                                                                                                    | `createSerializer`, `createCodec`, `createCursorCodec`                                                                                                                                                                                                                                                                                                 |

Both default to `false`, and both must be written as `true` or `false` at the
call site, because they decide what code is generated. Every error either one
raises is a string that begins `@rbxts/surge:`, so a `pcall` can tell it
from an error in the game's own code.

## Reading what a client sent

A client controls what it sends: an exploiter can fire a remote with any
arguments. On the server, read what a client sent with `readChecks: true`,
and call it in a `pcall`. `deserialize` then also takes `unknown`, so what
the remote delivered can be passed to it as it is, and an input that is not
what `serialize` returns for the type raises before anything is read.

Without `readChecks`, `deserialize` trusts its input. Given bytes no
`serialize` of the same type wrote, it may raise an unrelated Luau error,
return a value its type does not allow, such as `undefined` for an enum item,
or loop and allocate for as long as a count in the input says. A `pcall`
turns the first into a rejection, and does not see the other two.

The game's own bytes do not need `readChecks`: what the server sends a
client, and what the game saved to its own `DataStore`. Nor does packet loss:
Roblox drops a lost `UnreliableRemoteEvent` event rather than delivering part
of it. And `readChecks` does not catch bytes written for a different type,
such as a save from before the type changed
([What the bytes do not carry](#what-the-bytes-do-not-carry)).

With `readChecks`, an input that passes deserializes to a value of the declared
type. It does not follow that the value is one the game accepts. A number
can be any number its width holds, even outside its `Range`, a string any
string, and a count any count the input has the bytes for. Validate what the
game depends on after the `pcall` succeeds, or name a guard for it at its
position with `DataType.Guarded<T, K>` ([data-types.md](data-types.md)):
with `readChecks`, `deserialize` calls the guard on each value it reads
there, and raises before it reads further when the guard rejects one.

A blob field holds whatever the `blobs` array holds at its position, and
`readChecks` does not examine it. A client can put any value there, so check a
blob field's type before using it. Reading past the end of `blobs` raises
with or without `readChecks`, and so does reading a blob field from an input
with no `blobs` array.

A cursor codec's `deserialize` with `readChecks` stays inside
`cursor.buffer`, not inside the value it reads. In a buffer that holds
several values, a count in one value can reach into the values after it, and
`deserialize` reads their bytes as its elements. It does not check the
cursor, which the caller builds.

After a call that raised, the serializer is ready for the next call: nothing
it keeps between calls is left half-read.

## Writing values

Without `writeChecks`, `serialize` writes what it is given and examines
nothing: a number outside its width, a count too large for its width, and an
`Exact<T, N>` value of another length are written as
[data-types.md](data-types.md) states for each brand.

With `writeChecks: true`, each of these raises before it is written, except a
shorter `Exact` value whose elements may be absent, which is valid. A number
is checked against its `Range<Min, Max, W>` where it has one, and otherwise
against what its integer width holds, each component of a `Vector2D`, a
`Vector3D` or a `Transform`'s position included: a value outside it, a NaN,
and a fraction where it holds whole numbers raise. A plain `number`, an `f32`
and an `f64` hold any number, and are not examined, and neither is a
`CFrame`'s rotation, in any form
([data-types.md](data-types.md#vector-and-cframe-widths)). A value at a
`DataType.Guarded<T, K>` position is passed to its guard once, and raises
where the guard rejects it.

`writeChecks` guards the game's own values, not what crosses the network.
What each option costs is in
[performance.md](performance.md#what-the-checks-cost).

An enum item's write finds the item's index by the item itself, which works
because Roblox gives each item one object. Outside Roblox, such as under
Lune, where `Enum.X.Y` returns a new object on each access, `serialize`
finds no index for an enum item. It raises, or, in a union of more than one
enum, writes the item as the union's last variant.

## What the bytes do not carry

- **No type or version.** The bytes do not say which type wrote them. Reading
  them with a different type, or with a build whose type has changed, reads
  wrong values rather than failing. Keep the two sides on the same type and
  the same surge version.
- **Enum indexes depend on `@rbxts/types`.** An enum item is written as its
  index among the items its type admits, so a `@rbxts/types` update that adds
  an item can shift the indexes of the items after it.
- **No stable order for a dictionary.** A `Map`, `Set` or `Record` is written
  in Luau's iteration order, so two equal values can produce different bytes.
  Both read back as equal values. Compare decoded values, not bytes.
- **Arrays without holes.** An array is written as Luau's length of it, which
  Luau does not define for an array with `nil` holes. Use a `Map` keyed by
  index for a sparse list.

## One call at a time

A serializer can keep its buffer and cursors between calls. A `serialize` must
not start while the same serializer's `serialize` is running, whatever its
type: the second call can reset the cursor the first one uses, or write over
the bytes the first has written in the buffer they share, and the first then
returns wrong bytes without an error. The same holds for `deserialize`, and
for a cursor codec's `serialize` and `deserialize`.

Two different serializers may overlap: one may run inside a call of the
other, and each returns what it returns when it runs alone. A cursor is the
exception: no `serialize` or `deserialize` into a cursor may start while
another into the same cursor is running, whatever codec makes it, because
each takes the cursor's offset when it starts and stores its own back when it
ends.

A serializer runs code it did not generate only through the metamethods of a
table it is given and through its guards ([data-types.md](data-types.md)), so
the rule matters only for a value with a metatable and for a guard: when one
of them serializes, or when a guard, or the iterator an `__iter` metamethod
returns, yields and another thread serializes before it resumes.

A metamethod also matters when it answers the same question differently twice.
`serialize` can read an array's length, whether an optional is there, which
variant a union holds, and a string inside an optional or a union, once to
size its result and again to write it. It also walks twice each array whose
elements are unions, objects or arrays and vary in size.
A value whose metamethods give a longer answer the second time makes
`serialize` raise, and a shorter one leaves bytes at the end of the result
that `deserialize` does not read.

## Build errors

A type the transformer cannot encode is an `error TS surge:` diagnostic at
the property that holds it, and the call is left untransformed, so the build
fails. The list is in [supported-types.md](supported-types.md). A factory
call that runs untransformed at run time raises an error that says the
transformer is not registered in `tsconfig.json`.

The full contract is [specs/runtime-api.md](specs/runtime-api.md) sections 3
and 4, 5.6 to 5.8 for calls that overlap, and 5.5 and 5.9 for a value read
more than once.
