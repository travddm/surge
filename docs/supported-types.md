# Supported types

Every type a serializer's type argument reaches is either written into the
bytes, passed through in the `blobs` array, or rejected when the project
builds.

```ts
interface Example {
	id: DataType.u32; // 4 bytes
	name: string; // a count, 1 byte below 254, then the string's bytes
	spawn?: CFrame; // 1 presence byte, then 24 bytes when present
	model: Model; // no bytes: passed through in `blobs`
	callback: () => void; // error TS surge: a function type can't be encoded
}
```

The exact bytes of every kind are in
[specs/wire-format.md](specs/wire-format.md), and the full classification,
in the order the transformer applies it, is
[specs/transformer.md](specs/transformer.md) 4.1.

## Written into the bytes

| Type                                                                                                       | Written as                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `number`                                                                                                   | 8 bytes, a double. A `DataType` width or `Range` chooses another ([data-types.md](data-types.md))                                      |
| `boolean`                                                                                                  | 1 byte, or 1 bit as an object's property inside `DataType.Packed<T>`                                                                   |
| `string`, `buffer`                                                                                         | a count of bytes, then the bytes                                                                                                       |
| a union of literals, such as `"idle" \| "running"` or `1 \| 2 \| 3`                                        | an index into the values: 1 byte for up to 256 values, 2 beyond                                                                        |
| one literal, such as `kind: "move"`, one enum item, such as `Enum.Material.Air`, and `undefined` or `void` | nothing: both sides know the value                                                                                                     |
| an enum type, such as `Enum.Material`, or a union of one enum's items                                      | an index into the items the type admits: 1 byte for up to 256, 2 beyond                                                                |
| `T \| undefined`, or an optional property                                                                  | 1 presence byte, then `T` when present; 1 bit as an object's property inside `Packed<T>`                                               |
| an interface or object type                                                                                | its properties, sorted by name                                                                                                         |
| `T[]`, `ReadonlyArray<T>`                                                                                  | a count, then each element                                                                                                             |
| a tuple, with its rest element last if it has one                                                          | each fixed element, then a count and each rest element                                                                                 |
| `Map<K, V>`, `ReadonlyMap<K, V>`, `Record<string, V>`, `{ [k: string]: V }`                                | a count, then each key and value                                                                                                       |
| `Set<K>`, `ReadonlySet<K>`                                                                                 | a count, then each key; 1 bit per value inside `Packed<T>` when `K` is literal values                                                  |
| `Record<"a" \| "b", V>`                                                                                    | an object with the properties `a` and `b`                                                                                              |
| a union of object types that share a literal tag, such as `kind`                                           | an index into the variants, then the variant's other properties                                                                        |
| any other union the code can tell apart at run time (below)                                                | a 1-byte index into the variants, 2 beyond 256, then the variant                                                                       |
| a type that refers to itself, such as a tree node                                                          | the same bytes as the structure, through a helper function                                                                             |
| `Vector2`, `Vector3`                                                                                       | 2 or 3 floats of 4 bytes; `DataType.Vector2D` and `DataType.Vector3D` choose their widths                                              |
| `CFrame`                                                                                                   | 24 bytes: position and rotation; `DataType.Transform`, `DataType.Quantized` and `Packed<T>` change it ([data-types.md](data-types.md)) |
| `Color3`                                                                                                   | 3 bytes, one per channel from 0 to 1; a channel outside that range is not representable                                                |
| `ColorSequence`, `NumberSequence`                                                                          | a 1-byte keypoint count, then each keypoint                                                                                            |
| `Vector3int16`, `UDim`, `UDim2`, `BrickColor`, `NumberRange`, `Rect`, `DateTime`                           | a fixed number of bytes each ([specs/wire-format.md](specs/wire-format.md) 4.10)                                                       |

How many bytes a count takes, and how `DataType.Length` changes it, is in
[data-types.md](data-types.md#counts-lengtht-l). `DataType.Exact` fixes a
length and writes no count
([data-types.md](data-types.md#exact-lengths-exactt-n)).

A dictionary's key can be any supported type, including a `Vector3`, an enum
item or an object. The order of its entries in the bytes is Luau's iteration
order ([errors-and-guarantees.md](errors-and-guarantees.md)).

## Passed through in `blobs`

These are not written into the bytes. `serialize` puts each value in the
`blobs` array, in the order it meets them, and `deserialize` takes them back
from the array it is given:

- `Instance` and its subclasses;
- every other Roblox type with no row above, such as `Vector2int16`,
  `Region3` or `TweenInfo`;
- `{}`, an empty interface, `object` and `defined`. TypeScript admits any
  value but `undefined` into them, a number or a string included, so surge
  passes the value through as it is;
- `unknown` and `any`, which also write 1 presence byte, so that an
  `undefined` value keeps later blobs in their place;
- a union whose members are all of these.

`serialize` returns a table of `buffer` and `blobs` for a type that can hold
one of these, and for the few others that its result type cannot classify,
where `blobs` is always empty ([specs/runtime-api.md](specs/runtime-api.md)
3.12). Any other type's `serialize` returns the buffer alone.

A `RemoteEvent` carries an `Instance` in `blobs` as it carries any argument.
A `DataStore` cannot, so a type saved there should hold none of these.

## Rejected when the project builds

The build fails with `error TS surge:` at the property or call that holds one
of these, and the call is left as it was:

- a function, `symbol`, `bigint`, `null`, `never`, or a template literal type
  such as `` `id-${string}` ``;
- a type that depends on a type parameter, such as `T` in a call inside a
  generic function. Call the factory where the type is concrete;
- a type with both declared properties and an index signature;
- `EnumItem` with no specific enum;
- a tuple whose rest element is not last;
- a union the generated code cannot tell apart at run time, listed below;
- a misused `DataType` brand, such as `Length` on a type that has no count,
  or a `Guarded<T, K>` whose `K` is not one string literal, or names guards of
  two different types, or that guards one opaque member of a union that has
  another;
- a property or an index signature added to a `DataType` brand's type, as in
  `DataType.Packed<Flags> & { coins: number }` or an interface that extends a
  branded type. The brand writes only the type it wraps, so put the property
  inside it: `DataType.Packed<Flags & { coins: number }>`. A primitive, a
  Roblox type, an array, a tuple, a `Map`, a `Set` and a `Record` have no
  named fields in the bytes, so there a marker is allowed and writes nothing,
  as in `DataType.u32 & { readonly __brand: "PlayerId" }`. A marker's type is
  one literal value, a TypeScript enum member, a unique symbol or `never`; a
  Roblox `EnumItem`, such as `Enum.Material.Plastic`, is not one. On an
  object, put the marker inside the brand too, typed as a string literal:
  `DataType.Packed<Flags & { readonly __brand: "Save" }>`.
- a mapped type such as `Partial` or `Omit` over a `DataType` brand. Apply it
  to the type inside the brand, as in `DataType.Packed<Partial<Flags>>`. A
  `Vector2D`, `Vector3D`, `Transform`, `Range` or `Quantized` takes none
  inside. A mapped type that only adds data to a field is accepted, and that
  data is not written. `Readonly` and `Required` are accepted over a brand, except
  `Readonly` over a class with a private member or over a width brand;
- a `guards` option that lacks a guard the type names, has one it does not
  name, or is given with no check turned on.

## Unions the code can tell apart

`serialize` checks each member of a union at run time, so the members must
differ in a way Luau can see:

- literal values, such as `1 | 2 | "auto"`, compare by value;
- `string`, `number`, `boolean`, `buffer` and each Roblox type have their
  own type tag, and an enum item is told apart by the enum it belongs to;
- at most one member may be a table: an object, array, tuple, map or set.
  Two objects need a shared literal tag property, which makes the union a
  tagged union instead;
- a member passed through in `blobs`, such as an `Instance`, may stand next
  to the others: a value that matches none of them is passed through.

The rules, with the diagnostic each one reports, are
[specs/transformer.md](specs/transformer.md) 4.4 and 7.2.
