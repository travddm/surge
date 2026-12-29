# Transformer specification

Status: current
Applies to: commit `9241ece` (no tagged release yet)

## 1. Scope

This specifies `rbxts-transformer-surge`: which calls it transforms, which
TypeScript types it accepts and what each becomes, what it emits, and what it
reports when it cannot encode a type. The bytes the emitted code writes are
in [wire-format.md](wire-format.md). The runtime functions the emitted code
calls, and what `deserialize` does with bad input, are in
[runtime-api.md](runtime-api.md).

## 2. Terms

- **Factory**, **call site**, **generated code**, **`serialize`** and
  **`deserialize`**: as in [runtime-api.md](runtime-api.md).
- **Walk**: the transformer's pass from a type argument to a `Field` tree.
- **`Field` kind**, **packed subtree**, **packed region**: as in
  [wire-format.md](wire-format.md), the last in its 8.2.
- **Table-shaped**: an `object`, `array`, `tuple`, `dict` or `bitSet`, all of
  which are a Luau table at run time and cannot be told apart by `typeIs(value, "table")`.
- **Opaque**: a type that walks to `blob`.
- **Reservation**: the inline code that advances a serializer's write or read
  cursor by a number of bytes. On the write side it grows the scratch buffer
  when the write cursor passes the capacity.
- **Diagnostic**: an error the transformer reports through the TypeScript
  program instead of emitting code.

## 3. Detection

**3.1** A call is a call site when its callee resolves, following import
aliases, to the declaration of `createCodec`, `createSerializer`,
`createDeserializer` or `createCursorCodec` in `@rbxts/surge`. A declaration of the same name that
does not resolve to one of those is not transformed.

**3.2** A call site must have exactly one explicit type argument. The type is
never inferred from the call's contextual type.

**3.3** A call site may pass one options argument. It must be an object
literal whose properties, if it has any, are `readChecks`, `writeChecks` and
`guards`, each written as an identifier key: a quoted key, a shorthand
property and a spread are rejected. `readChecks` and `writeChecks` take the
literal `true` or `false`. `guards` takes an object literal of one guard per
key (5.32), each written as `key: expression` with the key an identifier or a
string literal, or as a shorthand property; a spread, a method and a computed
key are rejected. `createSerializer` takes only `writeChecks`,
`createDeserializer` only `readChecks`, and `createCodec` and
`createCursorCodec` both; each takes `guards`, which needs one flag it takes
set to `true`.

**3.4** Each call site is transformed independently of every other: two call
sites for one type generate two serializers, and write the same bytes.

## 4. Classification

**4.1** The walk classifies a type by the first row of this table that
matches it. An optional property's type is its declared type with `undefined`
added. In the union rows, `undefined` is set aside: a union that includes it
and matches the `taggedUnion`, all-opaque or `guardedUnion` row is `optional`
of that kind. The type that remains, `T` alone or the union of the rest, is
walked as that type itself, so 4.2 meets a recursive `T` as `T` and a brand's
alias stays on it, unless the union also holds `null`, which is reported
(7.2). The rows that name a Roblox type or an enum item match only a
declaration in `@rbxts/types`, and a user type with the same name falls
through to a later row. The `Map` and `Set` rows match only the built-in
declarations (4.10).

| TypeScript type                                                                                                                                  | `Field` kind                                                                |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------- |
| a type that depends on a type parameter, such as `T`, `keyof T` or `T["a"]`                                                                      | a diagnostic (4.9)                                                          |
| a type that carries a `DataType` brand and does not hold its base, as `Partial<DataType.Packed<T>>` does not                                     | a diagnostic (4.20)                                                         |
| a type that carries a `DataType` brand and adds a property or an index signature to the type the brand is applied over                           | a diagnostic (4.19)                                                         |
| `DataType.Packed<T>`                                                                                                                             | `T`'s kind, with `T` walked as a packed subtree                             |
| `DataType.Length<T, L>`                                                                                                                          | `T`'s kind, with the count `L` sets                                         |
| `DataType.Exact<T, N>`                                                                                                                           | `T`'s kind, with the exact length `N`                                       |
| `DataType.Vector2D<X, Y>`, `DataType.Vector3D<X, Y, Z>`, `DataType.Transform<X, Y, Z, R>`                                                        | `vector2` or `vector3` with component widths, or a `cframe`, as 4.21 states |
| `DataType.Range<Min, Max, W>`                                                                                                                    | `num` with a range (4.14)                                                   |
| `DataType.Guarded<T, K>`                                                                                                                         | `T`'s kind, with the guard `K` (4.18)                                       |
| a `DataType` width brand: `f32`, `f64`, `u8`, `u16`, `u24`, `u32`, `i8`, `i16`, `i24`, `i32`                                                     | `num(width)`                                                                |
| `DataType.Width`, the union of the width brands                                                                                                  | a diagnostic (7.2)                                                          |
| `boolean`                                                                                                                                        | `bool`                                                                      |
| `boolean \| undefined`, including an optional `boolean` property                                                                                 | `optional(bool)`                                                            |
| a union of literal values, which may include `undefined`, including an optional property whose type is one literal value                         | `literal`                                                                   |
| one item of an enum, `Enum.X.Y`, which may include `undefined`                                                                                   | `literalConst` of that item, or `optional` of it with `undefined`           |
| a whole enum, or a union of two or more items of one enum, which may include `undefined`                                                         | `enum`, or `optional(enum)` with `undefined`                                |
| `T \| undefined` with one `T`, including an optional property                                                                                    | `optional` of `T`'s kind                                                    |
| a union of object types sharing one property whose type is a different literal value in each, where no constituent is a tuple or an array (4.12) | `taggedUnion`                                                               |
| a union whose constituents are all opaque                                                                                                        | `blob`                                                                      |
| any other union, subject to 4.4                                                                                                                  | `guardedUnion`                                                              |
| `unknown`, `any`                                                                                                                                 | `optional(blob)`                                                            |
| `undefined`, `void`                                                                                                                              | `literalConst` of `undefined` (4.8)                                         |
| `never`                                                                                                                                          | a diagnostic (4.8)                                                          |
| one literal value, such as `"a"`, `1` or `true`, in any position                                                                                 | `literalConst`                                                              |
| `string`                                                                                                                                         | `str`                                                                       |
| `number`                                                                                                                                         | `num(f64)`                                                                  |
| `buffer`                                                                                                                                         | `buffer`                                                                    |
| `Vector2`, `Vector3`, `CFrame`, `Color3`                                                                                                         | `vector2`, `vector3`, `cframe`, `color3`                                    |
| `ColorSequence`, `NumberSequence`                                                                                                                | `colorSequence`, `numberSequence`                                           |
| `Vector3int16`, `UDim`, `UDim2`, `BrickColor`, `NumberRange`, `Rect`, `DateTime`                                                                 | `datatype`                                                                  |
| `Instance` and its subclasses, and every other `@rbxts/types` type with a `_nominal_` brand property, such as `Vector2int16`                     | `blob`                                                                      |
| a template literal type, `symbol`, `bigint`, `null`, a function or constructor type                                                              | a diagnostic (7.2)                                                          |
| `T[]`, `ReadonlyArray<T>`                                                                                                                        | `array`                                                                     |
| a tuple whose rest element, if it has one, is last                                                                                               | `tuple`                                                                     |
| `Map<K, V>`, `ReadonlyMap<K, V>`                                                                                                                 | `dict` with a key and a value                                               |
| `Set<V>`, `ReadonlySet<V>` in a packed subtree, with `V` walking to a `literal` or `literalConst` that is not `undefined` or an enum item (4.16) | `bitSet`                                                                    |
| `Set<V>`, `ReadonlySet<V>`                                                                                                                       | `dict` with a key only                                                      |
| a type with both declared properties and an index signature                                                                                      | a diagnostic (7.2)                                                          |
| an interface or object type with declared properties                                                                                             | `object`                                                                    |
| `Record<string, V>`, `Record<number, V>`, an index-signature type                                                                                | `dict` with a key and a value                                               |
| a type with no properties and no index signature: `{}`, `object` or `defined`                                                                    | `blob`                                                                      |

A type with no properties is a `blob` and not zero bytes: TypeScript admits
any value but `undefined` into it, a number or a string included, and zero
bytes would read that value back as an empty table.

**4.2** An object type, a union, an array, a tuple, a `Map`, a `Set`, a type
with an index signature, a `DataType.Length<T, L>` or a `DataType.Exact<T, N>`
that reappears on its own walk path is a `recursiveRef` to its first
occurrence.

**4.3** `DataType.Packed<T>`, `DataType.Length<T, L>`, `DataType.Exact<T, N>`,
`DataType.Vector2D<X, Y>`, `DataType.Vector3D<X, Y, Z>`,
`DataType.Transform<X, Y, Z, R>` and `DataType.Range<Min, Max, W>` are recognized both
by alias identity and, for a re-aliased brand, by their brand property. Alias
identity is tried for all seven brands before any brand property, and a width
brand's property is tried after theirs, because a brand over a width brand,
such as `Packed<DataType.u8>`, carries both. In a composition of brands, the
walk resolves the outermost brand and then walks its inner type, which
resolves the next. A re-aliased composition resolves the same way, one that
repeats a brand included, as in
`type Ids16 = DataType.Length<Ids, DataType.u16>` where `Ids` is a `Length`,
or a re-aliased `Exact<Length<Exact<T[], 2>, DataType.u8>, 3>`. An
intersection of brands where none wraps the others, as in
`Vector3D<DataType.i16> & Vector3D<DataType.u8>`, has no outermost brand, so none
of them applies. `DataType.Guarded<T, K>` is resolved before all of them, by
4.18. A type that carries a brand and adds a property to the type the brand
is applied over is reported by 4.19. A mapped type over a brand is walked
as the brand only under 4.20.

**4.4** A union is a `guardedUnion` only if the write side can tell every
constituent that is not opaque apart at run time: at most one constituent is
table-shaped, and no two constituents other than literal values share a
runtime type. A literal value and one enum item are guarded by `===`, a
primitive by its
`typeIs` tag, a Roblox datatype by its own type name, the items of one enum
by `"EnumItem"`, and a table-shaped or recursive constituent by `"table"`. The
items of one enum in a union are one `enum` constituent, whether the union
names the enum or some of its items, and one item alone is a `literalConst`
of that item. Where a union holds an enum beside another enum's items, a
second enum or one item of another enum, each enum is also guarded by
membership in its own items' index (5.29), as
`typeIs(value, "EnumItem") && <index>.has(value)`. The opaque
constituents of a union are one `blob` variant, which has no guard and is the
last variant, so the write takes it when no guard passes (5.25). A union whose
constituents are all opaque is a `blob` (4.1).

**4.5** Each generic instantiation is walked on its own: `Box<number>` and
`Box<string>` are two types, whatever declaration they share.

**4.6** A `Record` whose key is a finite union of literals is an `object` with
one property per key, not a `dict`.

**4.7** A `dict`'s key may be of any kind the walk produces, including a
`bool`, `enum`, `object`, `buffer`, Roblox datatype, `literalConst` or
`literal` key, and the generated code type-checks whatever the key's kind.

**4.8** `undefined` and `void` walk to a `literalConst` of `undefined`, which
writes nothing and reads back as `undefined`. `never` is a diagnostic (7.2).

**4.9** A type that depends on a type parameter is a diagnostic (7.2), because a
serializer is generated for one concrete type. This covers a type parameter
with or without a constraint, which is not walked as its constraint, an
intersection with one, such as `T & { a: number }`, a mapped type whose keys
depend on one, such as `Partial<T>`, `Record<keyof T, V>` or
``Record<`id-${K}`, V>``, which is not walked as the constraint's properties,
and a type that reaches one, such as `{ v: T }` inside a generic function.

**4.10** The `Map` and `Set` rows of 4.1 match `Map`, `ReadonlyMap`, `Set` and
`ReadonlySet` only as `@rbxts/compiler-types` declares them, or as
TypeScript's own lib does in a program compiled without it. A user type with
one of those names is walked as any other type.

**4.11** A cycle with no object type of properties and no union on it, such as
`type Nest = Nest[]`, `type Tree = [number, Tree[]]` or
`interface Names { [name: string]: Names }`, is a `recursiveRef` by 4.2, and
its helper's body is the array, the tuple or the `dict` (5.2). A
`Length<T, L>` around the container such a cycle runs through, as in
`type Rows = DataType.Length<Rows[], DataType.u8>`, is where the cycle closes,
so the helper's body keeps the count.

**4.12** A tuple or an array is never a `taggedUnion` constituent: its
`length` is not a discriminant. A union of two or more of them has two or
more table-shaped constituents and is a diagnostic (4.4, 7.2).

**4.13** A `Record` whose key is a `DataType` width brand, such as
`Record<DataType.u8, V>`, is a `dict` whose key is written at that width.

**4.14** `DataType.Range<Min, Max, W>` walks to a `num` at the width of Wire
format 4.16, carrying `Min` and `Max` for 5.14. `Min` and `Max` must be
number literals, with `Min` not greater than `Max`, and `W` must be `number`
or a width brand. A width brand `W` must hold both. Unless `W` is
`DataType.f32` or `DataType.f64`, both must be whole numbers. A width put
first, as in `Range<DataType.u16, 0, 100>`, type-checks, and is reported with
the order the brand takes, `Range<0, 100, DataType.u16>`. A bound that is not
a number literal is reported together with a `W` that names no width.

**4.16** In a packed subtree, a `Set` or `ReadonlySet` whose key walks to a
`literal` without `undefined`, or to a `literalConst` other than `undefined`
or an enum item, is a `bitSet` of those values (Wire format 8.8). Any other `Set`, and every
`Set` outside a packed subtree, is a `dict`. `Set<boolean>` is a `dict`,
because `boolean` walks to `bool`; `Set<true>` is a `bitSet`.

**4.17** A `Length<T, L>` or `Exact<T, N>` whose `T` is itself a `Length` or
an `Exact` walks to the container the inner brand wraps, with the outer
brand's count. The inner brand's count has no effect, and the walk reports no
diagnostic for it: `Exact<Length<string[], DataType.u8>, 3>` is an `array` of
exactly 3 elements, with no count written. Where the outer brand does not
apply to that container, as `Exact` does not to a `dict`, the walk reports
that diagnostic (7.2) and keeps the inner brand's count.

**4.18** `DataType.Guarded<T, K>` walks to `T`'s kind, with `K` added to
the field's guards (5.32). It is recognized by its brand property
`_surge_guarded`, an object whose one property is named `K` and has the
type `T`, so a re-aliased `Guarded` and a `Guarded` inside a union
constituent are recognized. A `Guarded` over a `Guarded` gives the field
both keys, the inner one first, and a `Guarded` over another brand, or
under one, keeps that brand's effect. `K` must be one string literal, and
one key names one guard of one type: the walk records the type each key is
first met with, and a key met again with another type is a diagnostic
(7.2). Two types each assignable to the other, as two `{ x: number }`
literals written apart are, are one type, unless either holds an `any`,
which is assignable both ways to every type. `Guarded<any, K>` is `any`,
which carries no brand property, so it guards nothing. A `Guarded` on a variant of a
tagged union guards that variant, and on one member of a `Guarded` union
that member alone, with its own keys. A `Guarded` on an opaque member of a
union guards the one blob variant that every opaque member shares (4.4), so
it is a diagnostic where the union has another opaque member (7.2): one key
names one type, and a guard on the whole union runs on every member. The element of a `Set`
packed as bits keeps its guards, checked on each member present. An
interface that extends a guarded object, or an intersection with one, keeps
the properties it adds, a property it declares again with more in it
included, and the guard. An intersection with a guarded union distributes
over it: each member keeps what the intersection adds, and the guard runs
once, on the whole union. The brand property is never walked as
data. A field's guards change no byte, and nothing that sizes or lays out a
field reads them. A mapped type over a `Guarded` is subject to 4.20.

**4.19** A brand encodes only the type it is applied over, its base: the
type `Packed<T>`, `Length<T, L>` and `Exact<T, N>` wrap,
`number` for `Range` and a width brand, and `Vector2`, `Vector3` or `CFrame`
for `Vector2D`, `Vector3D` or `Transform`. A type that carries a brand,
through an intersection such as `DataType.Packed<Flags> & { coins: number }`
or as an interface that extends a branded type, can have a property its base
lacks, or one whose declarations are not the base's, as `inner` in
`Packed<{ inner: { a: boolean } }> & { inner: { coins: number } }`. A
property that repeats one of the base's declarations, as one merged from two
instantiations of one generic interface or from a mapped type over the base
does, is the base's only where its type is the base property's type. It can
also have an index signature that its base lacks, or one with another key or
value type. The `_surge_` markers `@rbxts/surge` declares are not counted.
The base is compared without `undefined` and `null`, since
`Packed<T | undefined>` carries `T`'s properties. A union is compared member
by member, each member with the member of the base it adds fewest
properties and index signatures to, markers included, so a property that only
some members add is found. Each such property or index
signature is a diagnostic (7.2), because the brand would leave it out of the
bytes, with this exception: a property that is a marker is allowed where the
base has no named fields in the bytes. Such a base is a primitive, a Roblox
type (a `@rbxts/types` type, such as `CFrame`), or a collection: an array, a
tuple, a `Map`, a `Set` or a `Record`. A part of the base whose properties
are all markers, as the one a brand leaves, does not count, so a marker on
`Packed<DataType.u8>` is allowed. Any other base is an object, a union with an
object member included, and a marker added to it is a diagnostic: it belongs
inside the type the brand wraps, typed as a string literal, as in
`Packed<Flags & { readonly __brand: "Save" }>`. A marker's type, `undefined`
aside, is one literal value, one TypeScript enum member, a unique symbol or
`never`, so `DataType.u32 & { readonly __brand: "PlayerId" }` walks to
`num(u32)`. A Roblox `EnumItem`, such as `Enum.Material.Plastic`, is not a
marker. An index signature is never a marker. A brand around a type that this
statement reported reports nothing more for it. An intersection of brands
where none wraps the others carries no brand (4.3) and is not checked.
`Guarded` is not checked here: 4.18 walks a type that adds to a guarded type
whole. A brand under or over a `Guarded`, as `Packed` in
`Guarded<Packed<Flags>, K> & { coins: number }`, is checked.

**4.20** A mapped type keeps the brand property of the type it maps, so
`Partial<DataType.Packed<T>>` and `Omit<DataType.Packed<T>, K>` carry the
brand property that surge declared on `Packed` while they make a property of
`T` optional or leave one out. A type that carries a brand property that surge
declared is walked as the brand only where it holds the brand's base (4.19)
or, for `DataType.Guarded<T, K>`, `T`. A type holds a type it is assignable
to, also where it has more data than that type, as `{ a: boolean; c: number }`
has than `{ a: boolean }`: the brand writes its base, so that data is not in
the bytes. An object also holds a type, or the apparent type of a primitive
other than `undefined` or `null`, that has no property or index signature the
object leaves out, makes optional where that type's does not admit
`undefined`, or gives a type that admits `undefined` where that type's does
not, or a type that does not hold that type's. `readonly` is not compared, nor
is a brand property or a property whose type is a function, with one
exception: a mapped type over a `DataType.Guarded` on an array, a tuple, a
`Map` or a `Set` does not hold `T` where it gives a method a type that the
method of `T` is not assignable to, as a `get` that returns a wider object. A
`Map`, a `Set`, a `ReadonlyMap` or a `ReadonlySet` holds one of these whose
type arguments its own hold, since a collection carries them only in its
methods. A mapped type over one is an object and no collection. It holds the
collection where it has every member of it, none optional, and each member
that is still a function is assignable to the collection's, or takes and
returns types that hold those of the collection's. A mapped type that turns
the methods into objects shows no key or value type, so a difference there has
no diagnostic. A union holds a type where each of its members holds a member
of that type. So an `Omit` of a method over a brand on an array or a tuple, as
`Omit<DataType.Packed<number[]>, "push">`, holds the base: the value is still
the array, and is written exactly. Over a brand on a `Map` or a `Set`, as
`Omit<DataType.Packed<Map<K, V>>, "get">`, the result leaves a member of the
collection out, and is a diagnostic.

The comparison stops at 100 pairs of types inside one another, and at 1,000
pairs in all, not counting a pair found not to hold. Past either, a type is
taken to hold the other, with no diagnostic. So a mapped type that gives a new
type at each level of a recursive base is walked as the brand. A pair decided
earlier in the same walk is reused and not counted again, so past 1,000 pairs
one use of a type can be a diagnostic where an earlier use of it was not.

`Readonly` and `Required` over a brand hold its base, `Range` and
`DataType.Packed<boolean>` included, and so do an intersection with the brand,
an interface that extends it and a brand applied again. A mapped type that
adds `readonly` at every depth holds its base, a `Map` or a `Set` included,
where it leaves the brand property as it is. One that maps the brand property
too holds an object of primitives, arrays, tuples and `Record`s. Over a brand
on an array, a tuple or a `Record`, 4.18 and 4.19 compare the element types by
identity: it is a diagnostic where it leaves the brand property as it is and
maps the elements to new types, and over an array or a tuple also where it
maps the brand property. `Readonly<DataType.Packed<C>>`, for a class `C` with
a private member, does not, since a mapped type leaves a private member out. A
type that does not hold the base is a diagnostic (7.2): the brand writes every
property as its base declares it, and a guard is called with a value of `T`.
4.20 applies only to a type that carries a brand property that surge declared:
a mapped type that changes the type of the brand property, as
`{ [K in keyof DataType.Packed<T>]: string }` does, or renames it is not
checked here. A mapped type over a width brand carries no brand (4.3); it is
walked as an object, whose methods and symbol-keyed members are diagnostics. The mapped
type applied to the brand's argument, as in `DataType.Packed<Partial<T>>`, is
walked as any brand is; `Vector2D`, `Vector3D`, `Transform` and `Range` have
no argument to take it. 4.20 is checked before 4.19, so a type that both maps
a brand and adds to it reports 4.20 alone.

**4.21** `DataType.Transform<X, Y, Z, R>` walks to a `cframe`. Its arguments
before the first form are the widths of the position, and that form is the
form of the rotation (Wire format 7.4). A form is an object type with the
property `_surge_rotation` that surge declared, whose literal type names it.
An argument after a form must be the `never` the declaration defaults it to.
The walk reports any other (7.2). The declaration accepts a width or a form
there, and in the fourth place a form, so that a type parameter can stand for
a width.
An all-default `Transform` walks to the field of an unbranded `CFrame`. In a
packed subtree the form applies, and a width other than the default is a
diagnostic (7.2).

## 5. Emission

**5.1** A call site is replaced by generated code for its type: a
`serialize` function, a `deserialize` function, or both, according to the
factory. Both are generated from the same `Field` tree, and `deserialize`
reads fields in the order `serialize` writes them. They are returned from a
closure that declares what 5.2, 5.3, 5.9 and 5.29 place in it, and takes
the guards of 5.32 as its parameters. Where that closure would declare
nothing and take no guard, the call site is replaced by the functions
alone.

**5.2** Each function is one flat body with no run-time dispatch on `Field`
kind. Nested objects, arrays and tuples are inlined. A recursive type is the
one exception: it compiles to a named helper function for each side the
factory returns, declared in the closure the serializer is generated into,
and called at the type's first occurrence and at each `recursiveRef`.

**5.3** Each generated serializer owns its scratch buffer, its capacity and
its write and read cursors, declared in the closure it is generated into.
The runtime package owns none of them. A factory that returns one function
declares only that side's state, and a side that reserves no bytes declares
none: a shape of only `blob` fields declares no state at all. A `serialize`
sized exactly (5.20) declares its buffer and write cursor in itself instead,
the cursor only where 5.31 leaves it declared. Any other `serialize` that
reaches no recursion helper (5.2) declares its scratch buffer, capacity and
write cursor in itself as well: the closure keeps only the buffer and its
capacity, under other names, which `serialize` copies into its own on entry,
with its cursor at 0, or at the number 5.30 gives it, and stores back before
it returns, so that the next call starts from the buffer it grew. A call that
raises after a grow stores neither, and the closure keeps the smaller buffer. A
`deserialize` that reaches no recursion helper (5.2) declares its input buffer
and read cursor in itself, the cursor only where 5.31 leaves it declared, and
under `readChecks: true` the input's length (5.10) as well. A cursor codec's
`serialize` declares the scratch buffer, its capacity and the write cursor from
the cursor's buffer, that buffer's length and the cursor's offset, and its
`deserialize` the read state from the cursor's buffer and offset, as locals
where the shape reaches no recursion helper and into the closure's otherwise.
Its `serialize` stores the buffer and the write cursor back into the cursor,
and its `deserialize` the read cursor and, where it reads a blob, the blob
index, with the blob list's count starting at the cursor's list's length and
the blob index at the cursor's. A cursor codec's `serialize` is never sized
exactly (5.20), and its `size` is the constant of 5.20's size where that size
reads nothing of the value. A recursion helper's
write function takes the write cursor as a parameter and returns it past what it
wrote, and its caller sets its own cursor from what it returns; the scratch
buffer and its capacity stay in the closure.

**5.4** Every write-side reservation is emitted inline, except in the long
form of a variable-length count (5.28). Outside 5.20, it calls
`grow` only when the write cursor passes the capacity, and a top-level
`serialize` whose shape reserves bytes returns the result of one call to
`finishWrite`. One whose
shape reserves none, such as a shape of only `blob` fields, returns
`buffer.create(0)` and calls no `finishWrite`. It still binds the locals of
5.20 that its write reads.

**5.5** A run of consecutive fixed-size properties of one object shares one
reservation. A fixed-size property is a `num`, `vector2`, `vector3`, `color3`,
`datatype`, `enum`, `literal`, `literalConst` or `bitSet`, a `bool` outside
the packed region, a `cframe` outside a packed subtree, an `object` that is
not emitted as a recursion helper (5.2), whose packed region, if it has one,
holds only `boolean`s, optional or not, and whose other properties are all
fixed-size, or a tuple with no rest whose elements are all fixed-size. Such an
object's packed region and then its other properties, and such a tuple's
elements, take their bytes from the run; the tuple binds nothing there, and is
read into one table constructor. A run ends before its properties would
declare more than 31 locals in the Luau roblox-ts compiles, counted on the
side that declares more, under the call site's `writeChecks`. A property
declares one, and one more where it has guards (5.32), whatever the flags; a
`cframe` thirteen in the `Matrix` form and five in the other two; an `enum`, a
`literal`, a `vector2`, a `vector3`, a `color3`, and a `datatype` of more than
one component two (5.26); a `bitSet` two, and one more for each of its bytes;
and, under `writeChecks: true`, a `num` with a range or of an integer width
two, and a `vector2`, a `vector3`, or the position of a `cframe` in the
`AxisAngle` or `Quantized` form, one more for each component of an integer
width (5.14). A nested object declares what its properties outside its packed
region declare, at any depth, and a tuple what its elements declare. A packed
region declares one, one more for each of its first 32 bytes, and one for each
property it holds that has guards. A tuple's consecutive fixed-size elements
share a reservation, as an object's properties do. A run next to a `str` or a
`buffer` with a count shares that one's reservation (5.19).

**5.6** A `dict`'s count is reserved before its entries, the entries are
counted as they are written, and the count is written back once known. A
variable-length count (5.28) is reserved at one byte. Where the count needs a
long form, the write reserves the bytes that form adds at the end of the
entries, moves the entries along by them, and writes the count where they
started. Every other count is written before its contents, from the size of
the value.

**5.7** A count-driven read loop is emitted as `for (const i of $range(1, count))`,
which roblox-ts lowers to a Luau numeric `for`.

**5.8** The emitter counts the locals each generated function declares, and
counts a local declared in a loop or a branch as live to the end of the
function. Past 120, it wraps an object's properties, or a tuple's fixed
elements, in blocks. A block ends before the next property or element would
take it past 32 locals, and one that counts more than 32 on its own gets a
block to itself. Such an object is built on the read side by assignment
rather than with one table constructor. The limits of native code generation
are not handled: a module past its instruction limit runs the functions past
it interpreted, and Studio names each one
([research/native-code-limits.md](../research/native-code-limits.md)).

**5.9** A blob is stored in the list `serialize` returns at the index a
count of the blobs stored so far gives, and the count moves past it. A blob
that is `nil` is neither stored nor counted, so the list has no hole; an
optional's presence test is that test for the blob it holds. A blob is read
from the list `deserialize` was given at an index, after the two checks of
Runtime API 4.5 and 4.6. Both are emitted inline, and call nothing of the
package. The list and its count, and the read side's list and index, are
declared only where the body writes or reads a blob, including
from inside a recursion helper: in `serialize` and `deserialize` themselves
where the shape reaches no recursion helper (5.2), and in the closure
otherwise, where each call resets them. Where the shape reaches no recursion
helper, `serialize` creates the list with `new Array(length)`, which compiles
to `table.create(length)`, at the most blobs its value appends: one for each
`blob`, and an `array`'s count times its element's, read through the locals
the size bound (5.20). An `optional` counts as present where what it holds
appends a number of blobs that reads nothing of the value. Otherwise, as for
one that holds an `array` of blobs, it adds that number only where its value
is there, which it tests before it reads it.
Where that length would need a loop, or a union, a tuple or a `dict` holds
a blob, it creates the list empty.

**5.10** Read-side checks are emitted only at a call site that sets
`readChecks: true`: one `buffer.len` per `deserialize`, a bound after every
read-side reservation, a bound before the count of a `str` or a `buffer` is
read (5.19), and a bound on the count an `array`, a `dict` or a
tuple's rest element reads back. That bound is the count times the element's
minimum size against the bytes left, or a fixed cap where the element's
minimum size is zero. A `str` or `buffer` length is bounded by the
reservation it sizes. A sequence's `u8` keypoint count gets no count bound, and each keypoint's
reservation is bounded. An `enum` index is bounded by the number of items its
type admits.

**5.11** Blob pushes inside a branch that writes only when taken are emitted
inside that branch, so encounter order is the same on both sides.

**5.12** A `cframe` in a packed subtree is written and read by the two runtime
functions of its form (Runtime API 5.1). The write reserves the largest size
of the form ahead of its call. The read makes no reservation: its function
reads a rotation that is not axis-aligned into one `CFrame`, as 5.27 does.
Under `readChecks: true` it is bounded before that call, in two steps: its
header byte, then the size the header gives in the field's form. A header
whose rotation code is from 24 to 30 is rejected.

**5.13** A `createSerializer` or `createDeserializer` call site emits only the
side it returns, recursion helpers included, so its generated code refers to
no state its closure does not declare (5.3).

**5.14** Write-side checks are emitted only at a call site that sets
`writeChecks: true`: a comparison of each `Exact<T, N>` value's length with
its `N` before it is written, which is `>` for an `array` or tuple rest whose
element is `optional` or a `literal` that includes `undefined`, and `!==`
otherwise, and a comparison of each count with
the largest its `u8`, `u16` or `u24` width holds. A `dict`'s count is compared
once the entries are written, before it is written back. A `u32` count, a
variable-length count and a sequence's keypoint count are not compared. A
`num` under `DataType.Range<Min, Max, W>` is compared with `Min` and `Max` as
`!(n >= Min && n <= Max)`, which a NaN fails, and, unless `W` is a float
width, with its whole part, before it is written (Wire format 4.17). A `num`
of an integer width with no range is compared the same way with the
lowest and highest values its width holds, and with its whole part, and so
is each component of an integer width of a `vector2`, a `vector3` or a `cframe`'s
position (Wire format 4.15 and 7.3). A `num` of a float width with no
range is not compared.

**5.15** The value a generated `deserialize` returns is asserted as the call
site's type argument, so it types as that argument, literal properties
included, and is assignable wherever the caller's own type is. A literal is
asserted to be of its own literal type where it is read, so a local that holds
it, or an object around it, keeps that type: a guard (5.32) is called on such a
local.

**5.16** A generated `serialize` returns, and a generated `deserialize` takes
as its one parameter, the `Serialized<T>` `@rbxts/surge` declares for the
call site (Runtime API 3.6): the buffer alone where that is `buffer`, and
otherwise a table of `buffer` and `blobs`. It is read from the type of
`serialize`'s result, or, at a `createDeserializer` call site, of the
parameter of `deserialize`'s first call signature. `serialize`'s `blobs` is
the blob channel's list if the body writes a blob, and a new empty array if
it does not. `deserialize` reads `blobs` only if the body reads a blob, and
names
its parameter `_input` if it reads neither bytes nor `blobs`. Under
`readChecks: true`, `deserialize`'s parameter is `unknown` instead (5.17).

**5.17** Under `readChecks: true`, a generated `deserialize` takes `unknown`
and, before the body runs, rejects an input that is not of the shape the
declared `Serialized<T>` names (Runtime API 3.14 and 4.11): anything but a
buffer where that is `buffer`, and otherwise anything but a table whose
`buffer` is a buffer and whose `blobs` is a table. For the table it declares
two locals, for its `buffer` and its `blobs`, ahead of the body, which count
toward 5.8.

**5.18** An `array` whose element is fixed-size (5.5), reserves at least one
byte, and declares no more than 31 locals by the rule of 5.5 reserves all of
its elements at once, after its count and before its loop, and each element
takes its bytes from that reservation in turn. Under `readChecks: true`, that
reservation's bound (5.10) replaces one per element. A tuple's rest element
reserves each element on its own.

**5.19** A `str` or a `buffer` that writes a count takes the value's length once
and reserves the count and the bytes at once, in a variable-length count's
one-byte form inline and in its long form in the call that writes it
(5.28). The read side reads the count, then moves the read
cursor past the count and the bytes in one step. One under `Exact<T, N>`,
which writes no count, reserves its bytes alone.

Such a `str` or `buffer` next to a run of fixed-size properties of the same
object (5.5), with a variant's index at the run's head where 5.25 puts one
there, or a `dict`'s key whose value is fixed-size, or its value whose key
is, shares its reservation with that run, or with that key or value; of a run
on each side, the one before it. A run before it is reserved from the write
cursor's position ahead of both: with the count and the bytes in a
variable-length count's one-byte form and in a count of a fixed width, and on
its own ahead of the long form's call. A run after it is reserved with the
count and the bytes in the same forms, and on its own after the long form's
call, and starts that many bytes before the cursor. The run is written after
the bytes, and the write reads the `str` or `buffer` from its value before
the run's properties. The read side moves the read cursor past both in one
step: a run before the count is read from the position read ahead of both,
after the count, and a run after the bytes from where they end. Under
`readChecks`, the bound before the count covers a run before it, and the
bound after the bytes a run after them. The two declare at most the 31 locals
of 5.5: the run's, as 5.5 counts them, one for a variant's index on the write side,
and five for the `str` or `buffer`.

**5.20** A `serialize` whose shape can be sized from its value before it is
written creates its result at that size and writes into it. The size is one
sum of at most 32 terms, or, past that, sums of 32 terms added in pairs: Luau
holds a register for each level of a nested addition, and a function has 255. Its buffer and
write cursor are locals of `serialize`, no reservation checks the capacity or
calls `grow`, and it returns that buffer and calls no `finishWrite`. Such a
shape is built only of the fixed-size kinds of 5.5, `str`, `buffer`, `blob`,
`optional`, an `object` that is not emitted as a recursion helper, a
`guardedUnion` and a `taggedUnion`, whose variants are such shapes, an `array`
whose element is of a constant size or, outside `Exact<T, N>`, such a union,
such an `object` or such an `array`, and a tuple whose rest element, if it has
one, is of a constant size. An element of a constant size is fixed-size, or is
such a shape whose size reads nothing of its value, such as an `object` that
holds a `blob` and fixed-size properties: a `blob` is not fixed-size, so the
object is not either. Such an `array` is sized by its count times that size.
Each count adds the bytes it takes: its width's, or, for a variable-length
count, what 5.28 computes from it. An `array` of unions, of objects whose size
varies, or of arrays, is sized by a loop over its elements ahead of the result,
which iterates them as the write does. The bytes every element writes, such as
a union's index, are added once for all of them, ahead of the loop, which adds
only what varies. A union adds its index, unless a packed region holds its tag
as a bit, and the size of the variant its write picks, chosen by the
write's own tests in the write's order: a tag's comparisons or a guarded
union's guards. A size that compares a `taggedUnion`'s tag more than once
reads it into a local once: one of the locals below outside a loop or a
branch, and a local declared ahead of the comparisons inside one. Outside a
loop or a branch and past the 32 locals below, it reads the tag for each
comparison. An `array` of any other element whose size varies, and a `dict`,
keep the scratch buffer: a loop measured slower than it on an array of
strings, twice, and on a `dict`, then as no change
([research/exact-sizing-with-loops.md](../research/exact-sizing-with-loops.md)
and
[research/string-and-dict-loops-again.md](../research/string-and-dict-loops-again.md)),
and faster on an array of objects that hold a string
([research/object-array-loop-sizing.md](../research/object-array-loop-sizing.md))
and on an array of arrays
([research/array-of-arrays-loop.md](../research/array-of-arrays-loop.md)).
So does an `array` that takes the loop and whose elements hold, at any depth,
an object with a `taggedUnion`'s tag as a bit of its packed region: the loop
measured slower than the scratch buffer there too
([research/tag-bits-sized-ahead.md](../research/tag-bits-sized-ahead.md)). An
`array` whose elements are of a constant size takes no loop and is sized,
whatever its elements hold.
Ahead of the result, the size binds to locals, where it reads them, what the
write binds outside a loop or a branch: an object's value (5.23), an `array`'s value, and its
length where its count is variable-length, a tuple's value, a `str`'s or a
`buffer`'s value and its length (5.19), an `optional` `str`'s or `buffer`'s
with a variable-length count, its value and its length, 0 where it is
absent, an `optional`'s value where what it holds is of a constant size, and
a `taggedUnion`'s tag that it compares more than once, until those locals
number 32. It reads the value through them, and the write, and a presence
bit of a packed region, read the same locals instead of binding their own.
The write takes again an `array`'s length that the size did not bind, and a
tuple's. What the size reads inside a loop or a branch, such as a union's
bytes, or an `optional`'s other than those above, or past the 32 locals, the
write reads again, and the size's loops visit each element, and the write
visits it again.
In a loop's body, and in a branch inside one, the size reads the length that
a variable-length count's bytes read more than once into a local declared
ahead of the terms that read it, and a union there whose variant declares one
is sized by an if chain. Outside a loop, a branch reads the length for each
term, and its size stays one expression.

**5.21** A read of an `array`, a tuple, or a sequence's keypoints creates its
table with `new Array(size)`, which roblox-ts compiles to `table.create(size)`,
and stores each element at its index, except a tuple inside a run of 5.5,
which is one table constructor. The size is the count an `array` reads
back or its `N` under `Exact<T, N>`, the keypoint count a sequence reads back,
and the number of fixed elements for a tuple, whose rest elements are stored
past them. An
element read back as absent leaves its index empty, and the elements after it
keep their indexes. Under `readChecks: true`, the bound (5.10) of the count
that sizes the table comes before the table is created.

**5.22** An element that the write side reads at an index, in an `array`
under `Exact<T, N>` or in a tuple's rest, is cast to the element's type, so the
generated code type-checks under a consumer's `noUncheckedIndexedAccess`.

**5.23** An `object` of more than one property, written outside a run of 5.5
or with a packed region, whose value is not a local, reads its value once into
a local and writes its properties from that local. A property of a nested
object is then one property read from its object's local, not a read of the
whole path from the value `serialize` was given.

**5.24** A `Packed<T>` region is read with one reservation of its bytes, or
from the reservation its object shares with its neighbors (5.5). Each of its
first 32 bytes is then read into a local once, and each bit is `bit32.btest`
of its byte and the bit's mask. A byte past the first 32 is read in place for
each of its bits. The read calls no function of the package.

**5.25** A union's write tests its variants once, in their order: a
`taggedUnion` reads its tag into a local once, or reads the local the size of
5.20 bound for it, and compares it with each variant's tag value, and a
`guardedUnion` evaluates each variant's guard. Where the enclosing object's
packed region holds the tag, the region's byte also compares the tag property
with the second variant's tag value (Wire format 8.5). The branch a test selects
writes the variant's index, unless the enclosing object's packed region holds
the tag, and then the variant. On the write side, the index shares the
reservation of the fixed-size properties that start a `taggedUnion`'s variant,
or of a `guardedUnion`'s variant of a fixed size, when the run of 5.5 holds them
within its bound, and reserves on its own otherwise; the read side reserves it
on its own. The last variant is written when no test passes, as the size of 5.20
takes it.

**5.26** A `vector2`, a `vector3`, a `color3`, and a `datatype` of more than
one component each read more than one property of their value. When the value
is not a local, the write reads it into a local once and reads each property
from that local, inside a run of 5.5 as outside one, and 5.5 counts that
local. A component reached through two properties, such as a `UDim2`'s
`X.Scale`, reads the first of them from that local.

**5.27** A `cframe` outside a packed subtree is read into one `CFrame`. In the
`Matrix` form, the write takes its twelve numbers from one `GetComponents`
call, and the read passes twelve to the constructor. Both of those take the
matrix row by row, and the bytes hold its columns (Wire format 4.8), so each
number is written, and read, at its place among the columns. In the other two
forms, the write reads `Position` once and calls `ToAxisAngle` once, and calls
`rotationVector` (Runtime API 5.10) only where the angle that returns is not
between 0.1 and π − 0.1. The read passes its position and a unit quaternion,
which it computes from the axis-angle vector of Wire format 7.4: the
quaternion's vector part is the axis-angle scaled by `sin(angle / 2) / angle`,
or by `0.5` at an angle of at most `1e-6`, and its scalar part is
`cos(angle / 2)`.

**5.28** A variable-length count (Wire format 6.9) is written and read with
its one-byte form inline. The write compares the count with 254 once. Below
it, it reserves one byte, and a `str`'s or a `buffer`'s bytes after it, and
writes the count in that byte. Otherwise one call writes the long form, and
a `str`'s or a `buffer`'s bytes after it, and sets the write cursor past
them: `writeLongCount`, `writeLongString` or `writeLongBuffer` into a buffer
sized by 5.20, and `growLongCount`, `growLongString` or `growLongBuffer`
into the scratch buffer, which also set the buffer and its capacity. A
`dict` writes its long form as 5.6 states. The read reads one byte and, at
254 or more, calls `readLongCount` for the count and the position after it;
under `readChecks: true`, it bounds the long form before the call. Where a
size needs the bytes the count takes, they are a conditional expression of
the count. The count of an `array` or a tuple's rest is bound to a local
first where it is not one, since the write reads it more than once.

**5.29** An `enum`'s write finds the item's index in a table keyed by the
`EnumItem` itself, and reads no property of the item. The table is filled
when the call site's closure (5.1) runs, from the list of items in index order that the read
indexes, so each item's index is fixed when the module is compiled (Wire
format 4.12). The key finds an item because Roblox gives each item one
object. The loop that fills it runs to the list's length where the enum
admits four or five items, and to the number of items where it admits three
or fewer. Where
the enum admits more than five items, the list is not written out: one
string holds the items' names in index order, and the loop over its words
looks up each item by its name and fills both the list and the table.

**5.30** In a `serialize` or a `deserialize`, a cursor codec's included,
whose codec has no recursion helper (5.2), each reservation's
position is the cursor's value where the transformer knows it: a number,
from where the function sets the cursor to one until a size it does not
know moves the cursor, or a position read from the cursor plus a number.
Such a reservation reads no position from the cursor, and a position
computed from a known one is written as its value. The cursor is set to
the value it is known as only before a statement that reads it as a position
plus a number, before a branch or a loop that assigns it, at the end of a
branch that moved it, and at the end of a block that declared the position
it is known from. A statement that assigns the cursor in another form reads
the value the cursor is known as, with no assignment before it. Where nothing
has read the cursor since the function set it to a number, that number is
changed instead.
A read of a cursor known as a number reads the number. A loop's body is
left as the emitter wrote it, but for the positions known before the loop,
which it reads as their values. In a `serialize` not sized exactly (5.20),
a reservation known to end at a number of at most 64 checks no capacity:
its scratch buffer is created at 64 bytes, and `grow` never makes it
shorter (Runtime API 5.1).

**5.31** In a function of 5.30, an assignment of the cursor that nothing
reads before the cursor is assigned again or the function returns is not
emitted, except inside a loop. Where it held a call, the call is emitted on
its own. A cursor that nothing reads or assigns is not declared. A
declaration that is emitted keeps the number 5.30 gives it, even where an
assignment replaces that number before anything reads it.

**5.32** Each guard in the options' `guards` (3.3) is evaluated once, when
the factory runs, as the argument of a parameter `__surge_guard<N>` of the
closure (5.1), annotated `__surge_Guards<T>["<key>"]` (6.1), which gives a
guard written as an arrow function its parameter's type. The argument is
evaluated where the call site is, so an arrow keeps the `this` of the
method it is written in. Where `readChecks: true` is set,
`deserialize` calls each guard of a field on the value it read there, once
the value is built and before anything after it is read; where
`writeChecks: true` is set, `serialize` calls each guard of a field on the
value it is given there before that value is written, once for each value,
in the pass that writes it, a shape sized exactly (5.20) included. A field's
guards are called innermost first (4.18). A guard that returns a falsy
value raises `@rbxts/surge: deserialize read a value its "<key>" guard
rejects` or `@rbxts/surge: serialize given a value its "<key>" guard
rejects` at level 0. A guarded `bool` or `optional` in the packed region,
and a tagged union whose tag is one of its bits, are checked once the
region is read and before the region is written, and the inner `bool` of a
packed `optional` only where the value is present. A guarded `str` or
`buffer` that shares its reservation with a run (5.19) is checked before the
run's fields. A guarded variant of a tagged union is checked once its object
is read and before its object is written, and a packed `Set`'s element on
each member present. A recursion helper (5.2) checks no guard of its own
type: each call of the helper is checked where it is called, so a value is
checked once. Without the flag of its side, a guard is not called and the
side emits what the unbranded type emits, except that 5.5 counts a guarded
field's local whatever the flags, so a run near the limit of locals may end
sooner.

## 6. Injected imports

**6.1** The transformer adds one import of `@rbxts/surge/abi`, the
package's helper module (Runtime API 5.1), to each file where a transformed
call site uses an export, with every name aliased to a `__surge_`
prefix. A user declaration that does not use the prefix cannot collide with
or shadow an import. The buffers, cursors and input length of 5.3 carry the
same prefix. The type `Guards`, which annotates the locals of 5.32, is
imported with a type-only specifier.

**6.2** The imports are named imports, which roblox-ts compiles to one local
each.

**6.3** A file's leading comments move onto the injected import, so a `--!`
directive stays ahead of the first line of code and a file header keeps its
order.

**6.4** The import names only the exports that the sides the factory returns
use. A `createDeserializer` call site imports no write-side export.

**6.5** The generated code refers to globals such as `buffer`, `Vector3`,
`CFrame`, `typeIs`, `error`, `Enum` and `$range` by their own names, with no
prefix.
A user declaration of one of those names in a scope that encloses a call site
shadows the global in that call site's generated code.

## 7. Diagnostics

**7.1** A diagnostic is a TypeScript diagnostic of category `Error` whose code
is the string `" surge"`, with a leading space, so roblox-ts prints it as
`error TS surge: …`. A type the walk cannot see into, such as `{}`, `object`,
`defined` or an `Instance`, is a `blob` by 4.1 rather than a diagnostic.

**7.2** The walk reports a diagnostic for:

- a type that depends on a type parameter (4.9);
- `never` (4.8);
- a template literal type, `symbol`, `bigint`, `null`, or a function or
  constructor type;
- a type with both declared properties and an index signature;
- a bare `EnumItem`, with no specific enum;
- a tuple whose rest element is not last;
- a union the write side cannot guard (4.4): a constituent of a kind no guard
  covers, two or more table-shaped constituents with no discriminant, or two
  or more constituents other than literal values with the same runtime type;
- a `Length<T, L>` whose `T` writes no count, a `bitSet` included, whose `L`
  is not `u8`, `u16`, `u24` or `u32`, a number literal included, or whose `T`
  is a tuple with no rest element;
- an `Exact<T, N>` whose `T` is not a `str`, a `buffer`, an `array` or a
  tuple with a rest element, or whose `N` is not a whole number literal that
  is not negative;
- a `Vector2D<X, Y>`, `Vector3D<X, Y, Z>` or `Transform<X, Y, Z, R>` component
  width that is not a `DataType` number width, or that is `DataType.f64`;
- a `Transform<X, Y, Z, R>` whose arguments break 4.21, as a width after a form
  does, or with a width other than the default inside a packed subtree;
- a form of a rotation, such as `DataType.AxisAngle`, anywhere but as
  `Transform`'s last argument, a type that carries one included, such as a
  variant of a tagged union;
- a `Range<Min, Max, W>` that breaks 4.14;
- a property typed `DataType.Width`, the union of the width brands, which
  names no width;
- a `Guarded<T, K>` whose `K` is not one string literal, as a union of
  literals, `string` or a template literal type is not, or whose `K` was met
  with another `T` elsewhere in the walk (4.18).
- a `Guarded` on an opaque member of a union that has another opaque member
  (4.18).
- a property or an index signature that a type carrying a brand adds to the
  brand's base, or changes, other than a marker on a primitive, Roblox type or
  collection base (4.19);
- a type that carries a brand property that surge declared and does not hold
  the brand's base, or the type a `Guarded` wraps, as a mapped type such as
  `Partial` over the brand does not (4.20).

A union with a constituent that reports one of these reports that diagnostic
alone, and none of its own for the union.

**7.3** The entry point reports a diagnostic for a call site that breaks 3.2
or 3.3, and for one whose body writes or reads a blob where the
`Serialized<T>` `@rbxts/surge` declares is `buffer` (5.16). Where the
call site sets a flag to `true`, it also reports a key the walk of `T` gives
a field (4.18) that `guards` lacks, and a key in `guards` that the walk
gives no field.

**7.4** A walk diagnostic points at the declaration of the property whose
type the walk was in, when that declaration is in the file being transformed.
Otherwise it points at the nearest enclosing property declared in that file,
or at the call site where there is none. An entry-point diagnostic points at
the call site, the options argument, the offending property or its value.

**7.5** A call site with a diagnostic is left untransformed. The transformer
throws only on a broken internal invariant.

## 8. Conformance

`walk`, `emit`, `fold`, `transform` and `detect` below are the `test/*.test.ts` files
of `rbxts-transformer-surge`, cited by `describe` block. Source paths are in
`rbxts-transformer-surge` unless they name `@rbxts/surge`, and
`test/golden.test.mjs` and `tests/src/tests/` are in `packages/surge/`.

| Statement | Pinned by                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.1       | `detect`: `resolveFactoryName`; `tests/src/tests/factories.spec.ts`: `transformsAFactoryImportedUnderAnotherName`; `createCursorCodec`: `transform`: a cursor codec's generated code passes the type check, and takes its state from the cursor                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 3.2, 3.3  | `transform`: `transform diagnostics`, `transform readChecks option`, `transform writeChecks option`, `transform guards option`. Source only for more than one argument, options that are not an object literal, and a quoted or shorthand option: `readOptions` in `src/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 3.4       | `tests/src/tests/factories.spec.ts`: `writesTheSameBytesFromTwoCallSitesForOneType`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4.1       | `walk`: `TypeWalker classification`, `TypeWalker classification with fixture packages`, `TypeWalker blob classification`, `TypeWalker tuples`, `TypeWalker union guards`, `TypeWalker wire-format determinism`, and the brand blocks under 4.3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 4.2       | `walk`: `TypeWalker recursion through unions`, `TypeWalker union guards` (a recursive object type); `test/golden.test.mjs`: the recursion-helper checks; `walk`: `TypeWalker recursion through arrays and tuples`, `TypeWalker recursion through dictionaries`, `TypeWalker recursion through an optional`; `tests/src/tests/bytes.spec.ts`: `pinsAnOptionalRecursiveObjectsPresenceAsABit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 4.3       | `detect`: `getDataTypeBrand / getSurgeBrand`; `walk`: `TypeWalker Packed<T>`, `TypeWalker Length<T, L> and Exact<T, N>`, `TypeWalker Vector2D<X, Y>, Vector3D<X, Y, Z> and Transform<X, Y, Z, R>`, `TypeWalker Range<Min, Max, W>`, `TypeWalker Transform's rotation`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 4.4       | `walk`: `TypeWalker union guards`, `TypeWalker wire-format determinism` (two literal values of one runtime type), `TypeWalker classification with fixture packages` (a union of `Instance` subclasses is a `blob`, and an enum next to another type is one `enum` variant); `tests/src/tests/bytes.spec.ts`: `pinsAnEnumNextToAnotherType`, `pinsAnEnumBesideAnotherEnumsItem`; `emit`: `Emitter union guards`, `Emitter enum guards`; `transform`: `transform generated code` (a union of two enums and a string in a tagged union's variant)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 4.5       | `walk`: `TypeWalker generic instantiation identity`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 4.6       | `walk`: `TypeWalker classification` (a finite key union walks as a fixed-property object)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 4.7       | `transform`: `transform generated code` (a dictionary keyed by each kind); `tests/src/tests/collections.spec.ts`: `roundTripsDictionariesKeyedByWhatARecordCannotType`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4.8       | `walk`: `TypeWalker undefined, void and never`; `tests/src/tests/roblox.spec.ts`: `writesNothingForUndefinedAndVoidProperties`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 4.9       | `walk`: `TypeWalker type parameters`; `transform`: `transform diagnostics` (a call site inside a generic function)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 4.10      | `walk`: `TypeWalker Map and Set by declaration`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4.11      | `walk`: `TypeWalker recursion through arrays and tuples`, `TypeWalker recursion through dictionaries`; `transform`: `transform generated code` (an array of itself, a tuple holding an array of itself, an index signature, a `Map` and a `Set` of itself, a counted `Map` of itself); `tests/src/tests/recursion.spec.ts`: `roundTripsRecursionThroughArraysAndTuplesAlone`, `roundTripsRecursionThroughADictionaryAlone`, `roundTripsACountedContainerOfItself`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4.12      | `walk`: `TypeWalker unions of tuples`; a union of arrays: source only, `walkUnionBody` in `src/walk.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4.13      | `walk`: `TypeWalker Record keys`; `tests/src/tests/collections.spec.ts`: `roundTripsDictionariesKeyedByWhatARecordCannotType`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 4.14      | `walk`: `TypeWalker Range<Min, Max, W>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 4.16      | `walk`: `TypeWalker bit sets inside Packed<T>`; `Set<true>`, `Set<boolean>` and a `Set` of one enum item: source only, `setMembers` in `src/walk.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 4.17      | `walk`: `TypeWalker Length<T, L> and Exact<T, N>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 4.18      | `walk`: `TypeWalker a mapped type over a brand` (what a type adds to a guarded collection); `transform`: `transform guards option` (every kind of position, a re-aliased recursive type, `Guarded<Guarded<T, A>, B>`, and the key diagnostics), `transform guards on positions the walk builds itself`; `tests/src/tests/guards.spec.ts`: `runsTheInnerGuardFirst`, `guardsAnOpaqueMemberOfAUnion`, `guardsEachMemberOfAPackedSet`, `guardsOneVariantOfATaggedUnion`, `keepsThePropertiesATypeAddsToAGuardedOne`, `keepsWhatAnIntersectionMergesIntoAGuardedType`, `keepsWhatAnIntersectionAddsToAGuardedUnion`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 4.19      | `walk`: `TypeWalker brands with properties added to them`; `transform`: `transform diagnostics` (a property added to a packed object)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 4.20      | `walk`: `TypeWalker a mapped type over a brand`; `transform`: `transform diagnostics`; `tests/src/tests/packed.spec.ts`: `packsAReadonlyBrandAndABrandOverAMappedType`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 4.21      | `walk`: `TypeWalker Transform's rotation`, `DataType.Transform's declaration`; `transform`: `transform generated code`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5.1       | `emit`: `Emitter read-order for side-effecting fields`; `transform`: `transform (end-to-end)` (a call site whose closure would declare nothing, and a `createSerializer` call site); `test/golden.test.mjs`: a serializer whose closure would declare nothing is its functions alone; `tests/src/tests/factories.spec.ts`: `roundTripsThroughFactoriesCalledInPlace`; every round trip under `tests/src/tests/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5.2       | `emit`: `Emitter per-kind write/read snapshots`; `test/golden.test.mjs`: a non-recursive shape never calls a helper. Source only for the closure the helpers are declared in: `buildReplacement` in `src/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5.3       | `emit`: `Emitter read-side checks` (the read state), `Emitter read state`, `Emitter exact sizing` (the write state); `test/golden.test.mjs`: a deserialize that reaches no recursion helper holds its input and cursor in locals, a serialize on the scratch path that reaches no recursion helper holds its state in locals, a recursion helper's write takes the write cursor and returns it; `transform`: `transform injected imports` (the scratch buffer). Source only for the state a side with no bytes omits: `writeStateDecls` and `readStateDecls` in `src/emit/context.ts`; a cursor codec: `transform`: `transform generated code` (a cursor codec's generated code passes the type check, and takes its state from the cursor), `test/golden.test.mjs`: a cursor codec writes into the caller's buffer and gives its state back, `tests/src/tests/cursor.spec.ts`                                                                                                                                                                                                                                                                                                                                   |
| 5.4       | `emit`: `Emitter per-kind write/read snapshots` (the inline reservation); `test/golden.test.mjs`: a reservation past the capacity grows the buffer and takes its capacity in one assignment; `transform`: `transform (end-to-end)` (the `finishWrite` import), `transform generated code` (the shapes that write no bytes pass the type check); `tests/src/tests/roblox.spec.ts`: `roundTripsNestedObjectsAndTuplesThatHoldOnlyBlobs`. Source only for the `buffer.create(0)` return: `finishWriteExpression` in `src/emit/context.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5.5       | `emit`: `Emitter shared reservations`, `Emitter local-register ceiling` (the bound on a run's locals, and each kind's count against what the emitter declares), and `Emitter bit sets` for a `bitSet`; `tests/src/tests/coverage.spec.ts`: `roundTripsRunsOfCFramesNextToBoundStrings`; `test/golden.test.mjs`: consecutive fixed-size fields share one reservation, and a nested object of fixed-size fields shares the reservation around it; `tests/src/tests/bytes.spec.ts`: `pinsANestedObjectInNameOrder`, `pinsPackedBooleansAmongFixedSizeProperties`; `tests/src/tests/basic.spec.ts`: `roundTripsANestedObjectOfFixedSizeFields`; tuples: `emit`: `Emitter element reservations` (a tuple's fixed-size elements share a reservation), `test/golden.test.mjs`: a tuple of fixed-size elements shares the reservation around it, and is read into one table, `tests/src/tests/collections.spec.ts`: `roundTripsTuplesOfFixedSizeElementsInARunAndInAnArray`                                                                                                                                                                                                                                              |
| 5.6       | `tests/src/tests/bytes.spec.ts`: `pinsContainers` (each count ahead of its contents). The `dict` count written back, and widened to a long form: `tests/src/tests/bytes.spec.ts`: `pinsTheLongFormsOfACount`; `tests/src/tests/counts.spec.ts`: `roundTripsEachKindAtTheEdgesOfTheLongForms`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 5.7       | `test/golden.test.mjs`: a count-driven read is a numeric for loop                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5.8       | `emit`: `Emitter local-register ceiling`; `transform`: `transform generated code` (runs through nested objects, past the local budget); `tests/src/tests/coverage.spec.ts`: `roundTripsAnObjectWiderThanTheLocalRegisterLimit`, `roundTripsNestedObjectsWiderThanTheLocalRegisterLimit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5.9       | `transform`: `transform (end-to-end)` (no blob field, a blob field, a blob reachable only through a recursion helper, and an optional that holds an array of blobs); `test/golden.test.mjs`: a shape with no blob field pays nothing for the blob channel, and a blob list is created at the most blobs its value appends; `tests/src/tests/roblox.spec.ts`: `roundTripsARecursiveTypeThatHoldsABlobOnEachCall`, `roundTripsOptionalListsOfBlobsThatAreAbsent`; the counted index, the skipped `nil` and the inline reads: `emit`: `Emitter blob list`, `Emitter per-kind write/read snapshots`, `test/golden.test.mjs`: a blob is appended and read inline, with no call into the package                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| 5.10      | `emit`: `Emitter read-side checks`; `test/golden.test.mjs`: the two `readChecks` checks; `tests/src/tests/checks.spec.ts`: `rejectsAnEnumIndexPastItsItems`, `rejectsAStringCutInItsCountOrItsBytes`. Source only for the sequence keypoint count: `readSequence` in `src/emit/read.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5.11      | `tests/src/tests/roblox.spec.ts`: `keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined`, `writesNoBlobForAnAbsentOptionalBlob`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 5.12      | `emit`: `Emitter read-side checks` (a packed CFrame in each form); `tests/src/tests/checks.spec.ts`: `rejectsATruncatedPackedCFrame`, `rejectsAPackedRotationCodeThatNamesNoRotation`; `tests/src/tests/packed.spec.ts`: `writesOnlyThePartsOfACFrameThatTheHeaderDoesNotGive`, `roundTripsRandomPackedCFrames`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5.13      | `transform`: `transform generated code` (the single-sided factories on a recursive type); `tests/src/tests/factories.spec.ts`: `roundTripsARecursiveTypeThroughASeparateSerializerAndDeserializer`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5.14      | `emit`: `Emitter write-side checks`; `transform`: `transform writeChecks option`; `tests/src/tests/checks.spec.ts`: `rejectsAnExactLengthValueOfAnyOtherLength`, `letsAnExactArrayOfOptionalsBeShorterButNotLonger`, `rejectsACountPastItsWidth`, `rejectsANumberItsRangeDoesNotAdmit`, `rejectsANumberItsWidthCannotHold`; a float width: `emit`: `Emitter write-side checks` (a number of an integer width is checked, and a float width is not)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| 5.15      | `transform`: `transform generated code` (a deserialize result with each of seven shapes is assignable to its type argument, and a literal read into a local keeps its type)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 5.16      | `transform`: `transform (end-to-end)` (the declared result has a blobs array exactly when the walk finds a blob, an array the shape never fills, the declared table at a `createDeserializer` call site, and a `deserialize` that reads nothing), `transform generated code` (a caller of a result with no blob and with one, and separate factories); `test/golden.test.mjs`: a shape with no blob field returns the buffer alone, and `deserialize` takes what `serialize` returned                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 5.17      | `transform`: `transform readChecks option` (`deserialize` takes `unknown`, the table each factory requires for a blob or a declared table it never fills, and a caller passing `unknown`, with a blob and without, type-checks); `test/golden.test.mjs`: a serializer with `readChecks` carries them; `tests/src/tests/checks.spec.ts`: `rejectsAnythingButABufferForAShapeWithNoBlob`, `rejectsAnythingButItsTableForAShapeWithABlob`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5.18      | `emit`: `Emitter element reservations`; `test/golden.test.mjs`: an array of fixed-size elements reserves them all once, ahead of its loop; `tests/src/tests/checks.spec.ts`: `rejectsATruncatedExactLengthArray`; `tests/src/tests/coverage.spec.ts`: `roundTripsAnArrayOfObjectsWiderThanTheLocalRegisterLimit`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5.19      | `emit`: `Emitter counted bytes`, `Emitter strings joined with a run`; `test/golden.test.mjs`: a string reserves its count and its bytes at once, a string reserves the fixed-size bytes beside it with its own; `tests/src/tests/strings.spec.ts`: `roundTripsAStringJoinedWithTheRunBesideIt`, `roundTripsRandomStringsJoinedWithTheRunBesideThem`; `tests/src/tests/checks.spec.ts`: `rejectsAStringCutInItsCountOrItsBytes`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 5.20      | `emit`: `Emitter exact sizing`; `transform`: `transform generated code` (a shape written exactly passes the type check), `transform (end-to-end)` (a shape with no blob field); `test/golden.test.mjs`: a shape sized exactly creates its result at that size and checks no capacity, a union is sized by the variant its write picks, an array of unions, objects or arrays is sized by a loop, and an array of anything else that varies is not, an array of objects that hold a blob is sized by its count, and a size binds the locals its write reads, ahead of the result, and a size that compares a tag more than once reads it once; `transform`: `transform generated code` (a shape sized by loops over unions, and an optional of fixed size, packed and not, pass the type check under `noUnusedLocals`); `tests/src/tests/coverage.spec.ts`: `roundTripsAnObjectWhoseSizeHasHundredsOfTerms`; `tests/src/tests/roblox.spec.ts`: `roundTripsAnArrayOfObjectsThatHoldABlob`; `tests/src/tests/strings.spec.ts`: `roundTripsAnArrayOfObjectsThatHoldAString`; every round trip and byte pin under `tests/src/tests/`; `tests/src/tests/counts.spec.ts`: `roundTripsOptionalsAtTheEdgesOfTheLongForms` |
| 5.21      | `emit`: `Emitter read tables`; `test/golden.test.mjs`: a read creates its table at its size and stores each element at its index, and a tuple of fixed-size elements shares the reservation around it, and is read into one table; `tests/src/tests/collections.spec.ts`: `keepsAnAbsentTupleElementInItsPlace`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 5.22      | `emit`: `Emitter exact arrays`; `transform`: `transform generated code` (an array, an exact array and a tuple's rest under `noUncheckedIndexedAccess`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5.23      | `emit`: `Emitter nested object values`, `Emitter shared reservations` (a nested object whose packed region holds only booleans joins the run, region first); `test/golden.test.mjs`: a nested object reads its value once, not once per property                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5.24      | `emit`: `Emitter packed region`, `Emitter packed tag bit`, `Emitter shared reservations` (a nested object whose packed region holds only booleans joins the run, region first); `test/golden.test.mjs`: a packed region is written and read inline, with no per-bit helper; every round trip in `tests/src/tests/packed.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 5.25      | `emit`: `Emitter union writes`, `Emitter packed tag bit`, `Emitter exact sizing` (the write reads the tag the size bound); `test/golden.test.mjs`: a union is sized by the variant its write picks, with the write's own tests, and a size that compares a tag more than once reads it once; every round trip in `tests/src/tests/unions.spec.ts` and `tests/src/tests/bytes.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| 5.26      | `emit`: `Emitter datatype values`, `Emitter local-register ceiling` (runLocals counts at least what one more `vector2`, `vector3`, `color3` or datatype declares), and the snapshots of `Emitter shared reservations` and `Emitter exact sizing`; `test/golden.test.mjs`: a datatype reads its value once, not once per component, inside a run; every round trip in `tests/src/tests/bytes.spec.ts`, `tests/src/tests/roblox.spec.ts` and `tests/src/tests/coverage.spec.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 5.27      | `emit`: `Emitter cframe reads`, `Emitter per-kind write/read snapshots` and `Emitter component widths` (each form, the order of the matrix, the scale and its cutoff, and the angles that call `rotationVector`); `test/golden.test.mjs`: an unpacked CFrame is written from one GetComponents and read into one constructor, a CFrame in the axis-angle form reads its Position once for its three components, and is read into one constructor from a quaternion; `tests/src/tests/roblox.spec.ts`: `roundTripsACFrameExactly`, `roundTripsAnAxisAngleRotationWithinF32Precision`, `roundTripsAQuantizedRotationWithinItsStep`; `tests/src/tests/bytes.spec.ts`: `pinsACFrame`; `tests/src/tests/rotation.spec.ts`: `writesTheComputedVectorNearNoTurnAndNearAHalfTurn`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 5.28      | `emit`: `Emitter count widths` (a variable-length count with no branded width, and a four-byte one at `u32`), `Emitter counted bytes`; `test/golden.test.mjs`: a string reserves its count and its bytes at once; `emit`: `Emitter element reservations` (the long form's bound under `readChecks`); `transform`: `transform (end-to-end)` (the long forms' three imports); `tests/src/tests/counts.spec.ts`: `roundTripsEachKindAtTheEdgesOfTheLongForms`; `tests/src/tests/checks.spec.ts`: `rejectsAStringCutInItsCountOrItsBytes`; the long form's one call: `emit`: `Emitter counted bytes`, `test/golden.test.mjs`: a string reserves its count and its bytes at once                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| 5.29      | `emit`: `Emitter enum index width and lookup table` (the table keyed by the item, filled from the items; the bound of an enum of more than three items), `Emitter enum guards` (the index of each enum guards it); `test/golden.test.mjs`: an enum index is an O(1) table lookup keyed by the item; under Lune, through the stand-in `Enum` of Test harness 4.3, `tests/src/tests/bytes.spec.ts`: `pinsLiteralAndEnumIndexes`, `pinsItemsOfTwoEnums`; in Roblox, the round-trip check of Benchmark harness 6.6 on the `enum-heavy` row; `transform`: `transform generated code` (an enum of three, of five and of more than five items under `noUncheckedIndexedAccess`); the string of names: `emit`: `Emitter enum index width and lookup table` (more than five items), `test/golden.test.mjs`: an enum of more than five items fills its item list and its index from one string of names, `transform`: `transform generated code` (the type checks of an enum of many items and of a union of six items of one enum), and under Lune `tests/src/tests/checks.spec.ts`: `rejectsAnEnumIndexPastItsItems`, which round-trips an `Enum.Material`                                                               |
| 5.30      | `fold`: `cursor fold`; `test/golden.test.mjs`: a reservation known to end within the scratch buffer's 64 bytes checks no capacity, consecutive fixed-size fields share one reservation, a nested object of fixed-size fields shares the reservation around it, a string reserves its count and its bytes at once, a union is sized by the variant its write picks, with the write's own tests; `tests/src/tests/bytes.spec.ts`: `roundTripsAHeadWiderThanTheScratchBufferStartsAt`; `tests/src/tests/cursor.spec.ts`: `growsNoBufferSmallerThanItWasGiven`; every round trip of the Lune suite                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 5.31      | `fold`: `cursor fold` (a head of fixed size, a branch, a branch with no else); `transform`: `transform generated code` (the shapes whose cursor is folded, under `noUnusedLocals`); `test/golden.test.mjs`: a nested object of fixed-size fields shares the reservation around it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 5.32      | `transform`: `transform guards option` (the sides each flag checks, one evaluation into a closure parameter, every kind of position, a string joined with a run, and no change without a flag), `transform guards on positions the walk builds itself`; `tests/src/tests/guards.spec.ts`: every test                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| 6.1, 6.2  | `transform`: `transform injected imports`, and in `transform (end-to-end)` the single shared import and the same-named local function; `tests/src/tests/coverage.spec.ts`: `leavesAUserDeclarationNamedAfterAnInjectedImportAlone`; `test/golden.test.mjs`: generated code imports its helpers from the package's abi module                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 6.3       | `test/golden.test.mjs`: a file directive survives the transformer's injected imports; `transform`: `transform generated code` (the three directive tests)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| 6.4       | `transform`: `transform injected imports` (a `createDeserializer` call site)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| 6.5       | Source only: `src/emit/`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 7.1       | `transform`: `transform diagnostics` (the category). Source only for the code string: `report` in `src/index.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 7.2       | `walk`: `TypeWalker blob classification`, `TypeWalker a mapped type over a brand`, `TypeWalker bare EnumItem`, `TypeWalker classification with fixture packages`, `TypeWalker tuples`, `TypeWalker classification`, `TypeWalker union guards`, the brand blocks under 4.3, `TypeWalker bit sets inside Packed<T>`, `TypeWalker Width`, `TypeWalker type parameters`, `TypeWalker undefined, void and never`, and `TypeWalker unions of tuples`. Source only for a constituent of a kind no guard covers: `classifyUnion` in `src/walk.ts`; `transform`: `transform guards option` (a key that is not one string literal, and one key of two types), `transform guards on positions the walk builds itself` (a guarded opaque member beside another)                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 7.3       | `transform`: `transform diagnostics`, `transform readChecks option`, `transform writeChecks option`, `transform guards option`. Source only: the cases listed under 3.2 and 3.3, and a missed blob, `buildReplacement` in `src/index.ts`, which no type in either package reaches                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| 7.4       | `walk`: `TypeWalker diagnostic position`; `transform`: `transform diagnostics`, `transform readChecks option` (the positions). Source only for a property declared in another file: `nodeForProperty` in `src/walk.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 7.5       | `transform`: `transform diagnostics`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |

## Changes

- `9241ece`: 5.9 tests that an optional's value is there before it reads the
  blobs the value holds, and 5.4 declares the locals that the writes of a
  shape with no bytes read, where the generated code left them out.
- `81b6935`: 5.15 has a literal keep its type in a local. A guard on an object
  with a literal property did not compile under `readChecks: true`, and neither
  did an optional object with one in a shape too wide for one block.
- `2402c7e`: 5.20 keeps the scratch buffer for an `array` that would take a loop
  over elements that hold a tag bit.
- `d4267e0`: 5.5 takes an object whose packed region holds only `boolean`s as
  fixed-size, and counts the locals a region declares; 5.23 covers such an
  object in a run, and 5.24 reads its region from the shared reservation.
  Such an object can share a string's reservation, and the guard of a boolean
  in it is then called after the guard of the string that follows it (5.32).
- `a74c5de`: 5.20 sizes a `taggedUnion` whose tag is a bit of a packed region,
  by the variant its tag selects and with no index.
- `a91f974`: 7.2 reports a form of a rotation that a tagged union's variant or
  a guarded primitive carries, where the first became a field of the variant
  and the second was dropped.
- `e877172`: 5.27 writes and reads the `Matrix` form's rotation column by
  column.
- `4a05a31`: 5.27 calls `rotationVector` for an angle near 0 or π, and 4.21
  leaves an argument after a form to the walk, where the declaration refused
  it. 5.5 counts five locals for a `cframe` in the `Quantized` form, not six.
- `33660ff`: 5.5 no longer counts a local for an integer component of a
  position in the `Matrix` form, whose twelve numbers are locals already.
- `d1572b5`: adds 4.21 (`Transform`'s last argument is the form of a `cframe`'s
  rotation) and withdraws 4.15 (`DataType.Quantized<T>`, which is now a form);
  4.1, 4.3, 4.19, 4.20 and 7.2 follow. 5.5 counts thirteen locals for a `cframe`
  in the `Matrix` form, 5.12 names a runtime function per form, and 5.27 states
  the `Matrix` form's write and read.
- `f1a9b35`: adds 4.20, with a 4.1 row, a sentence in 4.3 and 4.18 and a
  7.2 entry: a type that carries a brand property that surge declared, as a
  mapped type over a brand does, is walked as the brand only where it holds
  each property of the brand's base, and a collection's type arguments, and
  is otherwise a diagnostic, checked before 4.19.
- `d6ade5f`: adds 4.19, with a 4.1 row, a sentence in 4.3 and a 7.2 entry: a
  property or an index signature that an intersection or an `extends` adds
  to a brand's type is a diagnostic, where it was left out of the bytes with
  none, except a marker on a primitive, a Roblox type or a collection. 4.19
  leaves `Guarded` to 4.18.
- `9a846f8`: adds 4.18 (`DataType.Guarded<T, K>`, a caller's guard named at
  a position) and 5.32 (the guard calls `readChecks` and `writeChecks` emit);
  3.3 takes a `guards` option, 4.1 adds its row, 4.3 resolves it first, 5.1
  passes the guards to its closure, 5.5
  counts a guarded field's local, 6.1 imports `Guards` type-only, and 7.2
  and 7.3 report its key and its options.
- `86d986c`: Conformance places the golden checks and the suites in
  `packages/surge/`, where it placed them in `surge/`.
- `adf3119`: 5.3 and 5.30 name a cursor codec's functions `serialize` and
  `deserialize`, where they named them `write` and `read`; section 2 takes the
  two names as terms from Runtime API section 2.
- `a5d8094`: 4.1, 4.3, 7.2 and Conformance spell `DataType.Vector3D<X, Y, Z>`,
  where they spelled `DataType.Vector<X, Y, Z>`, and add
  `DataType.Vector2D<X, Y>`, which gives a `vector2` component widths; 5.5 and
  5.14 count and check a `vector2`'s integer components as a `vector3`'s, and
  7.2 reports `DataType.f64` as a component width.
- `bc9b386`: 4.1, 4.3, 4.14, 5.14, 7.2 and Conformance spell
  `DataType.Range<Min, Max, W>`; 4.14 reports a width put first with the
  order the brand takes, and 4.3 names `Packed<DataType.u8>` for a brand over
  a width brand.
- `418e160`: adds 4.17 (of two length brands on one container, the outer one
  sets the count). 4.3 resolves a re-aliased composition that repeats a
  brand, which failed to compile or resolved to an inner brand, and states
  that an intersection of brands where none wraps the others has no
  outermost brand.
- `9a131ce`: 4.1 adds a row for `DataType.Exact<T, N>`, which takes over
  `Length<T, L>`'s exact form; 4.2 and 4.3 recognize it, 5.14 and 5.19 to
  5.22 name it, and 7.2 reports a number literal under `Length` and splits
  `Exact`'s diagnostics from it.
- `6742343`: the 4.1 row of a `bitSet` excepts an enum item, as 4.16 does;
  5.10 caps a count where the element's minimum size is zero, as Runtime API
  4.3 does; 5.14 limits the float widths it does not compare to those with
  no range; Terms cite Wire format 8.2 for a packed region, and Conformance
  places the golden checks and the suites in `surge/`. 4.1 adds a row for
  `DataType.Width`, and Terms count a `bitSet` as table-shaped. 5.3 starts the
  cursor at the number 5.30 gives it and names what a cursor codec stores
  back; 5.4 excepts a variable-length count's long form, and 5.14 the counts
  it does not compare; 5.19 and 5.25 share a variant's index on the write side
  only, and 5.25 states the packed tag's comparison; 5.20 binds what its size
  reads; 5.21 bounds the count that sizes the table; 5.29 fills its table when
  the call site's closure runs; 5.30 and 5.31 state where the fold sets the
  cursor. Conformance cites more of the tests that pin 4.12, 4.16, 5.3, 5.4,
  5.9, 5.27 to 5.29, 7.2 and 7.3. 4.1 walks the rest of a union with
  `undefined` as that type itself; 4.2 and 4.11 guard a `Map`, a `Set`, an
  index signature and a `Length` around a container; 4.4 guards an enum by
  membership beside one item of another enum; 4.9 covers an intersection with
  a type parameter and a mapped type over one; 6.5 names `error`, which a
  check raises at level 0; Conformance cites the tests of each.
- `88fe442`: 5.19 has a `str` or a `buffer` with a count share its reservation
  with a run of fixed-size bytes beside it, and read both with one move of the
  read cursor; 5.5 points to it.
- `5745202`: 5.3 has a `serialize` that is not sized exactly and reaches no
  recursion helper hold its scratch buffer, capacity and write cursor in
  locals, and the closure keep the buffer and its capacity between calls.
- `8e086a1`: 5.14 compares a `num` of an integer width with no range, and
  each integer-width component of a `vector3` or a `cframe`'s position, with
  what the width holds; 5.5 counts the locals that binds under
  `writeChecks: true` alone.
- `15cc851`: 7.2 reports a property typed `DataType.Width`, which the package
  now exports (Runtime API 3.9).
- `e189678`: 6.1 imports `@rbxts/surge/abi`, the subpath of Runtime API 5.1,
  where it imported `@rbxts/surge/out/abi`.
- `e818dac`: no statement changes. The 5.9 row names the golden check by its
  new name, which says blob channel, the term of Runtime API 2.
- `2eb2637`: 5.31 states that an emitted declaration keeps its number, and
  its Conformance adds a branch with no else.
- `085f4ea`: 5.30 cites Runtime API 5.1 for the 64 bytes the scratch buffer
  keeps, and its Conformance adds a test of `grow`; 5.1's Conformance adds a
  factory called in place.
- `3f90aff`: 5.1 replaces a call site whose closure would declare nothing
  with its functions alone; 5.20 binds an `optional`'s value where what it
  holds is of a constant size, and a packed presence bit reads it; 5.30
  checks no capacity where a reservation is known to end within the
  scratch buffer's 64 bytes.
- `8a300ac`: 5.12 has `readPackedCFrame` read a rotation that is not
  axis-aligned through the quaternion of 5.27.
- `0615ba4`: 5.20 no longer counts an `optional` `str` or `buffer` among what
  the write reads again.
- `db9b531`: 5.20 binds an `optional` `str`'s or `buffer`'s value and length
  ahead of the result.
- `c9a8a6a`: 5.3 declares a `serialize`'s or a `deserialize`'s own cursor only
  where 5.31 leaves it declared.
- `75d3107`: 5.30 leaves a loop's body as the emitter wrote it.
- `62d4ea2`: adds 5.30 (a reservation at the cursor's known value) and 5.31
  (no assignment of the cursor that nothing reads).
- `d4a7eab`: 4.4's Conformance adds the type check of a union of several
  enums in a tagged union's variant.
- `f8e089d`: 5.29's Conformance adds the type check of an enum's index
  under `noUncheckedIndexedAccess`, and 5.28's names three imports.
- `766cb9a`: 5.28 writes a variable-length count's long form, and a `str`'s
  or a `buffer`'s bytes after it, with one call, and 5.19 follows it; 5.29
  fills the item list of an enum of more than five items from one string of
  names.
- `c5d568b`: 5.29 bounds the loop that fills an enum's index by the list's
  length where the enum admits more than three items.
- `a89553b`: adds 5.29 (an `enum`'s write finds its index in a table keyed by
  the item); 4.4 guards each of several enums in a union by membership in
  that table, where it read the item's `EnumType`.
- `8b1ac9b`: 5.28 compares a variable-length count once in its write and
  reserves in each form, 5.19 follows it, and 5.20 reads a count's length
  into a local in a loop's body.
- `ca5e2ba`: adds 5.28 (a variable-length count, Wire format 6.9). 5.6
  widens a `dict`'s count where it needs a long form, 5.19 binds the bytes a
  `str`'s or a `buffer`'s count takes, and 5.20 adds each count's bytes and
  binds an `array`'s length where its count is variable-length.
- `067d228`: withdraws 5.28 (a `cframe` written from `GetComponents`); 5.5
  counts five locals for a `cframe` again, and 5.8 has no exception.
- `28a5b03`: withdraws 5.27 (an `enum`'s write by the item's `Value`), so
  the `cframe` read is 5.27, and adds 5.28 (a `cframe` written from one
  `GetComponents` call). 5.5 counts four locals for a `cframe`, and 5.8
  counts the locals of the block of 5.28 to its end.
- `c09f0a4`: adds 5.27 (an `enum`'s write finds its index by the item's
  `Value`) and 5.28 (a `cframe` is read into one `CFrame` from a quaternion).
- `c080cf2`: 7.3 says package where it said repository.
- `c783929` / `fbdc265`: 3.1 and 3.3 add `createCursorCodec`, and 5.3 states the cursor
  codec's state.
- `8375f07` / `46bffef`: 5.20 sizes an `array` of arrays by a loop over its rows.
- `f0a321f` / `72a4887`: 5.5 shares reservations among a tuple's fixed-size
  elements and makes a tuple of only fixed-size elements fixed-size, and 5.21
  reads such a tuple inside a run into one table constructor.
- `8de2795` / `a566bd2`: 5.20 adds the bytes every element writes once, ahead
  of the size loop. 5.26 reads a datatype's value once again, without the
  `cframe` it read before, and 5.5 counts the local that takes.
- `ce86b2f` / `da35c52`: no statement changes. The 5.9 row names a round
  trip of a recursive type that holds a blob.
- `324c701` / `e6325ac`: 5.9 stores a blob at a counted index, where it
  appended it with `table.insert`.
- `693f5ce` / `680cff4`: 5.9 creates the blob list at the most blobs a value
  appends.
- `ee30e4a` / `062199a`: 5.3 passes a recursion helper's write function the
  write cursor, and has it return the cursor.
- `a4b36f8` / `50ee379`: no statement changes. 5.20 cites the second measurement
  of a loop over an array of strings and over a `dict`.
- `685401a` / `8727491`: 5.20 sizes an `array` of objects whose size varies
  by a loop over them.
- `c9faf84` / `9056ffd`: 5.20 sizes an `array` and a tuple's rest whose element
  is of a constant size without being fixed-size, such as an object that
  holds a blob.
- `c298e3b` / `9cbe5e5`: 5.9 appends and reads a blob inline, in the serializer's own state, and
  5.16 and 7.3 name no package function.
- `a99101d` / `6bf86ea`: 4.1 and 4.4 walk one enum item to a `literalConst`
  of that item, and 4.16 keeps such a key out of a `bitSet`.
- `8b73a80` / `024d7a4`: 4.1 states why a type with no properties is a
  `blob`.
- `9eac6b9` / `024d7a4`: 5.8 names native code generation's limits, which
  it does not handle, in place of the instruction-count limit of a function.
- `ab62da5` / `024d7a4`: 5.20 sums a size of more than 32 terms in parts.
- `a6c8d12` / `afefffd`: 5.5 and 5.18 bound a run by the locals its
  properties declare, not by their number.
- `b307a8d` / `a8eb521`: no statement changes. 5.26 (a datatype's value
  read once), added at `f16bdc3` / `8d1c05d`, is withdrawn.
- `1cea966` / `4a7a289`: 5.20 states that a size past its 32 locals reads
  a tag for each comparison; the 5.25 row names the checks of the write
  reading the size's tag.
- `900658d` / `4a7a289`: 5.20 reads a `taggedUnion`'s tag once where its
  size compares it more than once, and 5.25 has the write read the size's
  local.
- `fb2fe0b` / `68b528a`: 4.4 admits opaque constituents to a `guardedUnion`
  as one last `blob` variant; 7.2 no longer lists them.
- `1cca9c2` / `a3baf44`: 4.4 guards each of several enums in a union by its
  `EnumType`; 7.2 no longer lists a union of items from two enums.
- `b223086` / `e8c9cff`: 4.4 takes the items of one enum in a union as one
  `enum` constituent, so an enum may stand next to another type.
- `73f6143` / `62d4909`: 5.25 has a variant's index share the reservation
  of the fixed-size bytes that start the variant.
- `7ffea67` / `6fb2441`: adds 5.25 (a union's write tests its variants
  once).
- `5b102af` / `c006601`: adds 5.24 (a packed region's bytes are read once
  and its bits tested inline).
- `68f9922` / `499d768`: 5.3 has a `deserialize` that reaches no recursion
  helper declare its read state in itself; 6.1 follows it.
- `4338a95` / `bdabc6c`: 5.20 binds ahead of the result the locals the
  write binds outside a loop or a branch, and the write reads them.
- `d60c411` / `9bce939`: 5.20 sizes by a loop only an `array` of unions; an
  `array` of any other element whose size varies, and a `dict`, keep the
  scratch buffer, where the loop measured slower.
- `a59fabc` / `01801d5`: 5.20 sizes a `taggedUnion` and a `guardedUnion` by
  the variant their write picks.
- `5c83147` / `5cd0208`: 5.20 sizes an `array` whose elements vary in size,
  and a `dict`, by a loop ahead of the result.
- `2310f16` / `fcc7a9c`: adds 5.23 (a nested object reads its value once).
- `e2deaf7` / `3260841`: 5.22 keeps only the cast of an element read at an
  index. The loop by index it stated measured slower than the generic `for`
  ([research/per-element-encode.md](../research/per-element-encode.md)).
- `b8c3206` / `ff2f6ec`: adds 5.22 (an array that writes a count is written
  by index, up to its length, and an element read by index is cast to its
  type).
- `44dcafd` / `0c0f412`: adds 5.21 (a read creates its table at its size and
  stores each element at its index, so an absent tuple element keeps its
  place); 5.7 names the loop's index `i`.
- `bea5fc0` / `015e1f3`: adds 5.20 (a shape sized without a loop is written
  into a buffer of its size); 5.3 and 5.4 follow it.
- `f2d6437` / `ba1331a`: adds 5.19 (a counted `str` or `buffer` reserves its
  count and bytes at once); 5.10 bounds the count before it is read.
- `194ece0` / `8b8be1d`: 5.18 leaves an element of more than 31 properties
  to reserve on its own.
- `02efefc` / `42ce64d`: adds 5.18 (an array of fixed-size elements
  reserves them all at once).
- `1ad16f9` / `125ed38`: 5.5 admits a nested `object` of fixed-size
  properties to a run, and counts its properties toward the bound of 31.
- `85f2241` / `642062d`: 5.17 checks the input against the declared
  `Serialized<T>`, read at a `createDeserializer` call site from
  `deserialize`'s first call signature (5.16); 7.3 applies to every call site
  again.
- `0849e60` / `802a94f`: adds 5.17 (under `readChecks`, `deserialize` takes
  `unknown` and checks its shape); 5.16 and 7.3 follow it.
- `b7b0746` / `7422117`: 3.1 and 3.3 name `createCodec` and `readChecks`;
  5.16 gives `deserialize` one parameter, the declared `Serialized<T>`; 6.1
  imports from `@rbxts/surge/out/abi`; 5.9, 5.10, 5.12 and 7.3 follow them.
- `4801267` / `32ca81c`: 5.16 returns the buffer alone where `Serialized<T>`
  is `buffer`; 7.3 follows it.
- `984a9cc` / `08bd04e`: adds 5.16 (`serialize` returns `blobs` only where
  `Serialized<T>` declares it); 5.9 and 7.3 follow it.
- `a822f0c` / `0710f5d`: 4.1 and 4.16 state which `Set` keys make a `bitSet`
  by the kind the key walks to, so `Set<boolean>` is a `dict`.
- `45454d2` / `0710f5d`: 7.2 states that a union reports a rejected
  constituent's diagnostic alone; 4.14 states the width rule apart from the
  whole-number rule.
- `86f729b` / `c8481d3`: adds 4.14 (`DataType.Range<T, Min, Max>`), 4.15
  (`DataType.Quantized<T>`) and 4.16 (a `bitSet`); 4.1, 4.3 (a width brand's
  property is tried last), 5.5, 5.14 and 7.2 follow them.
- `bbd55c4` / `04cda66`: adds 5.15 (a `deserialize` result types as the type
  argument).
- `fec89a8` / `17fda41`: 3.3 (the options each factory takes, now
  with `writeChecks`); adds 5.14 (the write-side checks).
- `f0d9639` / `fd89bf5`: 4.7 (every `dict` key kind type-checks) now
  states a guarantee; adds 4.13 (a width-branded `Record` key).
- `a7cb730` / `84e0abb`: the remaining known defects of the walk
  fixed. 4.8 (`undefined` and `void` are constants, `never` a diagnostic),
  4.11 (a cycle through arrays or tuples is a recursion helper), 4.12 (a
  tuple union is two table-shaped constituents) and 5.12 (a packed `cframe`
  is bounded under checks) now state guarantees; 4.1, 4.2, 5.10, 7.1, 7.2 and
  7.5 follow them.
- `4f09f80` / `69b6018`: three known defects fixed. 4.9 (a type that depends
  on a type parameter is a diagnostic), 4.10 (`Map` and `Set` by declaration)
  and 5.13 (a single-sided factory emits only its side) now state guarantees;
  4.1, 4.8, 5.2, 6.4, 7.1, 7.2 and 7.5 follow them.
- `a597b56` / `9fc05be`: 4.8–4.12, 5.12 and 5.13 name the future-work documents that track
  them.
- `aff15c3` / `b8ace27`: corrected against the code: 2 (Opaque, Reservation),
  3.3, 4.1 (row order and rows), 4.2, 4.3, 4.4, 4.7 (keys), 5.2 (helper scope),
  5.3–5.6, 5.8, 5.10, 6.1, 7.1, 7.2, 7.4, 7.5 and the Conformance table; adds
  4.8–4.12, 5.12, 5.13, 6.4 and 6.5; retracts the first version's claim that a type
  the walk cannot encode is always a diagnostic.
- `c1cb304` / `058495f`: first version, from Transformer design, Type
  coverage and Risks in the former `docs/transformer.md`. Corrects two
  statements that document made: an ambiguous table-shaped union is a
  diagnostic, not a generated structural guard, and a type the walk cannot
  encode is a diagnostic, not a `blob`.
