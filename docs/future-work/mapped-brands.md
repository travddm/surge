# Future work: mapped types over a brand that lose data or do not build

Part of the [surge](../architecture.md) design.

## What

A mapped type over a brand keeps the brand property, and surge writes the
type inside the brand. Transformer 4.20
([specs/transformer.md](../specs/transformer.md)) reports a mapped type that
makes a property optional or leaves one out. Seven groups of shapes are left.
The examples use these types:

```ts
type F = { a: boolean };
type FX = { a: boolean; c: number };
type Change<T, N, U> = { [K in keyof T]: K extends N ? U : T[K] };
interface Wider extends Map<string, FX> {}
```

**Added data is lost.** A type with more data than the brand's base is
assignable to it, so it is accepted with no diagnostic. The bytes leave `c`
out, and the value read back has no `c`, though its type says it does:

- a property, at any depth: `Change<Packed<{ p: F }>, "p", FX>`, and the same
  inside an array, a `Map`, a `Set` or a `Record`;
- a tuple's rest element:
  `Change<Packed<{ t: [string, ...F[]] }>, "t", [string, ...FX[]]>`;
- a subtype of a `Map` or a `Set`:
  `Change<Packed<{ m: Map<string, F> }>, "m", Wider>`;
- a method of a collection under a brand other than `Guarded`:
  `Change<Packed<Map<string, F>>, "get", (key: string) => FX | undefined>`;
- the key or value type of a collection that `DeepReadonly`, below, maps. Its
  methods become objects, so no type shows what it holds:
  `Change<Packed<{ m: Map<string, F> }>, "m", DeepReadonly<Map<string, FX>>>`.
  The same holds for each method of a `Guarded` on a `Map` itself, mapped to
  that of `DeepReadonly<Map<string, FX>>`.

**A wider value is written in the narrower form.** A brand property is
optional, so a type without it is assignable to the brand:

- `Change<Packed<{ n: u8 }>, "n", number>` writes a `u8`, and 300 reads back
  as 44;
- `Change<Packed<{ n: Range<0, 10> }>, "n", number>` writes the width of the
  range;
- `Change<Packed<{ xs: Exact<number[], 3> }>, "xs", number[]>` writes 3
  elements, and `Length<number[], u8>` in its place writes a `u8` count.

**A property made optional in a tuple's rest element is not reported.** The
index signature of a tuple is the union of its elements, so the element with
the optional property is compared with each of them, and here holds the first.
The brand writes `v` as required:

```ts
type Rest = { t: [{ id: number }, ...{ id: number; v: F }[]] };
type Loose = [{ id: number }, ...{ id: number; v?: F }[]];
type Accepted = Change<Packed<Rest>, "t", Loose>;
```

**The generated code does not compile over a brand on a primitive.** These
are accepted, and the mapped type must be left out:

- `Readonly` or `Required` over a brand on a `number` or a `string`, as
  `Readonly<Packed<number>>`, `Readonly<Guarded<string, "k">>` or
  `Required<Range<0, 10>>`;
- a codec of `Readonly<Packed<boolean>>` itself, or of
  `Readonly<Guarded<boolean, "k">>` with no check on. Inside an object both
  compile.

**The generated guard call does not compile.** With `writeChecks` on, the
write side calls the guard with the mapped type, which is not assignable to
the guard's parameter:

- `Omit<Guarded<number[], "k">, "push">`, and the same over a tuple;
- `Readonly<Guarded<T, "k">>`, where `T` is a `boolean`, a union of literals
  or a tuple with a rest element, as `[string, ...number[]]`;
- `DeepReadonly<Guarded<T, "k">>`, where `T` is or holds a `Map` or a `Set`;
- `Partial<Guarded<{ a: boolean | undefined }, "k">>`.

**`readonly` at every depth is rejected over an array, a tuple or a `Record`
of objects.** It changes no value, and the build fails. The mapped type must
leave the keys that start with `_surge_` as they are, as this one does; it is
then accepted over a brand on an object, a `Map` or a `Set`:

```ts
type DeepReadonly<T> = {
	readonly [K in keyof T]: K extends `_surge_${string}` ? T[K] : DeepReadonly<T[K]>;
};
```

`DeepReadonly<Packed<F[]>>`, and the same over `[F, string]` or
`Record<string, F>`, are 4.18 or 4.19 diagnostics, which compare the element
types by identity.

**`Partial` over a brand on a primitive, a literal or a tuple is rejected.**
It changes no value of `Packed<boolean>`, `Packed<"a" | "b">` or
`Packed<[boolean | undefined]>`, but it makes the type's own members optional,
as a tuple's `length`, so each is a 4.20 diagnostic.

## Why deferred

- Each shape has a form that works: the mapped type inside the brand, as in
  `Packed<Change<{ p: F }, "p", FX>>`.
- The first two groups need a comparison of every accepted type with its
  base, not only of the types that are not assignable to it. That is much
  more work at compile time, on types that are correct in nearly every case.
- No change here alters the bytes of a type that is accepted today and loses
  nothing. A new diagnostic does stop a build, so it is better made before
  the first release than after it.

## How, briefly

- The comparison is `BrandComparison` in `src/brand-comparison.ts`, and what
  a type adds is `addsProperties` and `reportAddedProperties` in
  `src/walk.ts`. A check for added data cannot accept a type because it is
  assignable.
- **It must not overflow the stack on a type that expands.** A mapped type,
  or an interface such as `interface G<T> { next?: G<T[]> }` over a base with
  a recursive `next`, gives a new type at every level. TypeScript accepts
  such a type as assignable without reaching an end. The comparison needs a
  limit with a defined answer, as 4.20 has, and a comparison cut off at a
  limit must not be reused as a result.
- **It must not take quadratic time on a large union.** Comparing each member
  with each member of the base, as for a union of 100 tagged objects or the
  items of a large enum, costs seconds where the members differ in the last
  property compared. Pair the members by their tag, or by their place, first.
- Types that lose nothing must stay accepted: a narrower type, as `true` for
  `boolean`, an added `readonly`, a property that is always `undefined`, and
  any type over a value that passes through as a blob.
- For the width, range, length and exact brands, compare the brand of the
  property, not only its type.
- The guard call could pass the value as the guard's parameter type, as the
  walk has already found that it holds it.
- For `readonly` at every depth, 4.18 and 4.19 could compare element types as
  4.20 does.
