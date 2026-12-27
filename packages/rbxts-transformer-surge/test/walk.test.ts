import * as ts from "typescript";

import { FIXED_DATATYPES } from "../src/datatypes";
import type { Field } from "../src/field";
import { createFixtureProgram, loadDeclaration, walkDeclaration } from "./harness";

describe("TypeWalker classification", () => {
	// Regression test for the bug this task's advisor review caught: the
	// checker represents the plain `boolean` type as the union `true | false`
	// in property-type position, which the literal-union branch would
	// misclassify as a 2-value literal index unless `walkUnion` special-cases
	// it back to `bool` first.
	test("a plain boolean property classifies as bool, not a literal union", () => {
		const { field } = walkDeclaration("interface T { flag: boolean; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "flag", field: { kind: "bool", packed: false } }],
		});
	});

	test("primitive fields classify by their own kind", () => {
		const { field } = walkDeclaration("interface T { n: number; s: string; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "n", field: { kind: "num", width: "f64" } },
				{ name: "s", field: { kind: "str" } },
			],
		});
	});

	test("object fields are sorted by name regardless of declaration order", () => {
		const forward = walkDeclaration("interface T { a: string; b: number; }", "T").field;
		const reversed = walkDeclaration("interface T { b: number; a: string; }", "T").field;
		expect(forward).toEqual(reversed);
	});

	test("array, tuple, Map, Set, and Record classify with the expected dict source tag", () => {
		const { field } = walkDeclaration(
			`interface T {
				arr: number[];
				tup: [string, number];
				m: Map<string, number>;
				s: Set<string>;
				rec: Record<string, number>;
			}`,
			"T",
		);
		expect(field.kind).toBe("object");
		if (field.kind !== "object") throw new Error("unreachable");
		const byName = new Map(field.fields.map((entry) => [entry.name, entry.field]));
		expect(byName.get("arr")).toEqual({ kind: "array", element: { kind: "num", width: "f64" } });
		expect(byName.get("tup")).toEqual({
			kind: "tuple",
			fixed: [{ kind: "str" }, { kind: "num", width: "f64" }],
			rest: undefined,
		});
		expect(byName.get("m")).toMatchObject({ kind: "dict", source: "map" });
		expect(byName.get("s")).toMatchObject({ kind: "dict", source: "set" });
		expect(byName.get("rec")).toMatchObject({ kind: "dict", source: "record" });
	});

	test("a finite key union (Record<'a'|'b', V>) walks as a fixed-property object, not an index-signature dict", () => {
		const { field } = walkDeclaration(`type T = Record<"a" | "b", number>;`, "T");
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "a", field: { kind: "num", width: "f64" } },
				{ name: "b", field: { kind: "num", width: "f64" } },
			],
		});
	});

	test("tagged union variants sort by literal tag value regardless of declaration order", () => {
		const forward = walkDeclaration(`type T = { kind: "a"; x: number } | { kind: "b"; y: number };`, "T").field;
		const reversed = walkDeclaration(`type T = { kind: "b"; y: number } | { kind: "a"; x: number };`, "T").field;
		expect(forward).toEqual(reversed);
		expect(forward.kind).toBe("taggedUnion");
	});

	test("a union with two table-shaped variants and no shared discriminant is rejected with a diagnostic", () => {
		const { field, diagnostics } = walkDeclaration(`type T = { a: number } | { b: number };`, "T");
		expect(field).toEqual({ kind: "blob" });
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("two or more table-shaped variants");
	});

	// A TypeScript enum's type is the union of its members' literal types.
	test("a TypeScript enum walks as a literal union of its values", () => {
		const { field, diagnostics } = walkDeclaration(
			`enum Suit { Clubs, Hearts } enum Color { Red = "red", Green = "green" } interface T { suit: Suit; color: Color; }`,
			"T",
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "color", field: { kind: "literal", values: ["green", "red"] } },
				{ name: "suit", field: { kind: "literal", values: [0, 1] } },
			],
		});
	});

	// Regression test for a second bug this task's advisor review caught,
	// found while fixing the first: a named object type walked once plain
	// and once as a `Packed<T>` subtree (the same `interface` reused as a
	// plain field and a packed field elsewhere in the same root type) must
	// not share one cached `Field` between the two -- only the packed walk's
	// booleans should come back with `packed: true`.
	test("the same named object type walked plain and packed produces two distinct Fields, not a shared cache entry", () => {
		const { type, node, walker, cleanup } = loadDeclaration("interface Flags { a: boolean; b: boolean; }", "Flags");
		try {
			const plain = walker.walk(type, node, false);
			const packed = walker.walk(type, node, true);
			expect(plain).toEqual({
				kind: "object",
				fields: [
					{ name: "a", field: { kind: "bool", packed: false } },
					{ name: "b", field: { kind: "bool", packed: false } },
				],
			});
			expect(packed).toEqual({
				kind: "object",
				fields: [
					{ name: "a", field: { kind: "bool", packed: true } },
					{ name: "b", field: { kind: "bool", packed: true } },
				],
			});
		} finally {
			cleanup();
		}
	});
});

describe("TypeWalker classification with fixture packages", () => {
	test("a DataType.* brand classifies by its declared width, not as a plain number", () => {
		const { field } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: DataType.f32; }`,
			"T",
			{ surge: true },
		);
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "n", field: { kind: "num", width: "f32" } }],
		});
	});

	test.each(["u24", "i24"])("DataType.%s classifies by its declared width", (width) => {
		const { field } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: DataType.${width}; }`,
			"T",
			{ surge: true },
		);
		expect(field).toEqual({ kind: "object", fields: [{ name: "n", field: { kind: "num", width } }] });
	});

	test("a CFrame is packed only inside DataType.Packed<T>, at any depth", () => {
		const { field } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface T { plain: CFrame; packed: DataType.Packed<{ one: CFrame; list: CFrame[] }>; }`,
			"T",
			{ surge: true },
		);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "packed",
					field: {
						kind: "object",
						fields: [
							{ name: "list", field: { kind: "array", element: { kind: "cframe", packed: true } } },
							{ name: "one", field: { kind: "cframe", packed: true } },
						],
					},
				},
				{ name: "plain", field: { kind: "cframe" } },
			],
		});
	});

	test("DataType.Packed<T> bit-packs its boolean fields", () => {
		const { field } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Inner { a: boolean; }
			interface T { p: DataType.Packed<Inner>; }`,
			"T",
			{ surge: true },
		);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "p",
					field: { kind: "object", fields: [{ name: "a", field: { kind: "bool", packed: true } }] },
				},
			],
		});
	});

	test("Vector2 classifies as the vector2 scalar kind", () => {
		const { field } = walkDeclaration("interface T { v: Vector2; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "v", field: { kind: "vector2" } }],
		});
	});

	test("Vector3 classifies as the vector3 scalar kind", () => {
		const { field } = walkDeclaration("interface T { v: Vector3; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "v", field: { kind: "vector3" } }],
		});
	});

	test("a real Roblox enum walks as an enum Field with sorted members", () => {
		const { field } = walkDeclaration("interface T { s: Enum.SortOrder; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "s",
					field: { kind: "enum", enumName: "SortOrder", members: ["Custom", "LayoutOrder", "Name"] },
				},
			],
		});
	});

	// One `enum` field holds the members of one enum, so items of two enums
	// are two variants, in the order of the enums' names.
	test("a union of two whole enums is one enum variant for each, sorted by enum name", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface T { e: Enum.SortOrder | Enum.HumanoidRigType; }",
			"T",
			{ roblox: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "e",
					field: {
						kind: "guardedUnion",
						variants: [
							{ kind: "enum", enumName: "HumanoidRigType", members: ["R15", "R6"] },
							{ kind: "enum", enumName: "SortOrder", members: ["Custom", "LayoutOrder", "Name"] },
						],
					},
				},
			],
		});
	});

	test("two items with the same name from two enums are two enum-item constants", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface T { e: Enum.AutomaticSize.None | Enum.ActuatorType.None; }",
			"T",
			{ roblox: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toMatchObject({
			fields: [
				{
					field: {
						kind: "guardedUnion",
						variants: [
							{ kind: "literalConst", value: { enumName: "ActuatorType", member: "None" } },
							{ kind: "literalConst", value: { enumName: "AutomaticSize", member: "None" } },
						],
					},
				},
			],
		});
	});

	// TypeScript flattens an enum in a union into its items; they are grouped
	// back by enum into one `enum` variant.
	test("a whole enum next to another type walks as one enum variant beside it", () => {
		const { field, diagnostics } = walkDeclaration("interface T { e: Enum.SortOrder | string; }", "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "e",
					field: {
						kind: "guardedUnion",
						variants: [
							{ kind: "enum", enumName: "SortOrder", members: ["Custom", "LayoutOrder", "Name"] },
							{ kind: "str" },
						],
					},
				},
			],
		});
	});

	test("a whole enum next to another type and undefined is an optional of that union", () => {
		const { field, diagnostics } = walkDeclaration("interface T { e?: Enum.SortOrder | number; }", "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toMatchObject({
			fields: [{ name: "e", field: { kind: "optional", inner: { kind: "guardedUnion" } } }],
		});
	});

	test("one item of an enum next to another type is an enum-item constant variant", () => {
		const { field } = walkDeclaration("interface T { e: Enum.SortOrder.Name | string; }", "T", { roblox: true });
		expect(field).toMatchObject({
			fields: [
				{
					name: "e",
					field: {
						kind: "guardedUnion",
						variants: [
							{ kind: "literalConst", value: { enumName: "SortOrder", member: "Name" } },
							{ kind: "str" },
						],
					},
				},
			],
		});
	});

	test("one item of an enum alone is a constant, which writes no bytes", () => {
		const { field, diagnostics } = walkDeclaration("interface T { rig: Enum.HumanoidRigType.R15; }", "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "rig", field: { kind: "literalConst", value: { enumName: "HumanoidRigType", member: "R15" } } },
			],
		});
	});

	test("an enum-item constant comes after a literal constant among a union's variants", () => {
		const { field, diagnostics } = walkDeclaration('interface T { e: Enum.SortOrder.Name | "x"; }', "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toMatchObject({
			fields: [
				{
					field: {
						kind: "guardedUnion",
						variants: [
							{ kind: "literalConst", value: "x" },
							{ kind: "literalConst", value: { enumName: "SortOrder", member: "Name" } },
						],
					},
				},
			],
		});
	});

	test("items of two enums next to another type are two enum variants beside it", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface T { e?: Enum.SortOrder | Enum.HumanoidRigType | string; }",
			"T",
			{ roblox: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toMatchObject({
			fields: [
				{
					field: {
						kind: "optional",
						inner: {
							kind: "guardedUnion",
							variants: [
								{ kind: "enum", enumName: "HumanoidRigType" },
								{ kind: "enum", enumName: "SortOrder" },
								{ kind: "str" },
							],
						},
					},
				},
			],
		});
	});

	test("a user type with the properties of an enum item walks as an object, not as an enum", () => {
		const { field, diagnostics } = walkDeclaration(
			`interface Item { Name: "Sword"; Value: number; EnumType: string; } interface T { item: Item; }`,
			"T",
			{ roblox: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toMatchObject({ fields: [{ name: "item", field: { kind: "object" } }] });
	});

	// `Instance` is documented as going through the blob channel (section 4
	// of docs/specs/transformer.md); it's detected by `@rbxts/types`' own
	// `_nominal_Instance` brand property, not by walking its (hundreds of)
	// declared properties -- see the blob-classification finding in
	// docs/research/september-2026-review.md.
	test("Instance goes through the blob channel instead of walking its declared properties", () => {
		const { field } = walkDeclaration("interface T { i: Instance; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "i", field: { kind: "blob" } }],
		});
	});

	test("an Instance subclass also falls back to blob via its inherited _nominal_Instance brand", () => {
		const { field } = walkDeclaration("interface T { p: BasePart; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "p", field: { kind: "blob" } }],
		});
	});

	test("a union of Instance subclasses collapses to a single blob instead of a guardedUnion", () => {
		const { field, diagnostics } = walkDeclaration("interface T { p: BasePart | Model; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "p", field: { kind: "blob" } }],
		});
		expect(diagnostics).toEqual([]);
	});

	test("a Roblox datatype without an encoding (Vector2int16) falls back to blob via its _nominal_ brand", () => {
		const { field } = walkDeclaration("interface T { v: Vector2int16; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "v", field: { kind: "blob" } }],
		});
	});

	test.each(Object.keys(FIXED_DATATYPES))("%s classifies as a datatype, alone and as a union member", (name) => {
		const { field, diagnostics } = walkDeclaration(
			`interface T { alone: ${name}; member: ${name} | string; }`,
			"T",
			{
				roblox: true,
			},
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "alone", field: { kind: "datatype", name } },
				{
					name: "member",
					field: { kind: "guardedUnion", variants: [{ kind: "datatype", name }, { kind: "str" }] },
				},
			],
		});
	});

	test("buffer classifies as its own kind, alone and as a union member", () => {
		const { field, diagnostics } = walkDeclaration("interface T { alone: buffer; member: buffer | string; }", "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "alone", field: { kind: "buffer" } },
				{ name: "member", field: { kind: "guardedUnion", variants: [{ kind: "buffer" }, { kind: "str" }] } },
			],
		});
	});

	test("two datatypes in one union are told apart by name and sorted by it", () => {
		const { field, diagnostics } = walkDeclaration("type T = Vector3int16 | UDim;", "T", { roblox: true });
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "guardedUnion",
			variants: [
				{ kind: "datatype", name: "UDim" },
				{ kind: "datatype", name: "Vector3int16" },
			],
		});
	});

	test("a user type named after a datatype walks as an object", () => {
		const { field } = walkDeclaration(
			"interface Vector3int16 { label: string; } interface T { v: Vector3int16; }",
			"T",
		);
		expect(field).toMatchObject({ fields: [{ name: "v", field: { kind: "object" } }] });
	});

	// `unknown` admits `undefined`, and `u?: unknown` has no `undefined`
	// constituent to find, so a plain `blob` would push nothing for an absent
	// value and shift every later blob.
	test.each(["u: unknown", "u?: unknown", "u: any"])("%s classifies as an optional blob", (property) => {
		const { field } = walkDeclaration(`interface T { ${property}; }`, "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "u", field: { kind: "optional", inner: { kind: "blob" }, packed: false } }],
		});
	});

	test("defined classifies as a blob with no presence flag", () => {
		const { field } = walkDeclaration("interface T { u: defined; }", "T", { roblox: true });
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "u", field: { kind: "blob" } }],
		});
	});

	test("an optional width brand is an optional of that width", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { a?: DataType.u8; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "a", field: { kind: "optional", inner: { kind: "num", width: "u8" }, packed: false } }],
		});
	});
});

// Regression tests for the walk-type-identity finding in
// docs/research/september-2026-review.md: `resolved`,
// `inProgress`, and `helperNames` are keyed by `ts.Type` identity, not by
// the shared declaration symbol, so two instantiations of one generic
// classify independently instead of colliding.
describe("TypeWalker generic instantiation identity", () => {
	test("two instantiations of one generic interface classify independently", () => {
		const { field } = walkDeclaration(
			"interface Box<T> { v: T } interface T { a: Box<number>; b: Box<string>; }",
			"T",
		);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "a", field: { kind: "object", fields: [{ name: "v", field: { kind: "num", width: "f64" } }] } },
				{ name: "b", field: { kind: "object", fields: [{ name: "v", field: { kind: "str" } }] } },
			],
		});
	});

	test("two instantiations of one anonymous type-alias body classify independently", () => {
		const { field } = walkDeclaration(
			`type Pair<T> = { first: T; second: T };
			interface T { a: Pair<number>; b: Pair<string>; }`,
			"T",
		);
		expect(field.kind).toBe("object");
		if (field.kind !== "object") throw new Error("unreachable");
		const byName = new Map(field.fields.map((entry) => [entry.name, entry.field]));
		expect(byName.get("a")).toEqual({
			kind: "object",
			fields: [
				{ name: "first", field: { kind: "num", width: "f64" } },
				{ name: "second", field: { kind: "num", width: "f64" } },
			],
		});
		expect(byName.get("b")).toEqual({
			kind: "object",
			fields: [
				{ name: "first", field: { kind: "str" } },
				{ name: "second", field: { kind: "str" } },
			],
		});
	});

	test("a nested instantiation of the same generic (Wrapper<Wrapper<number>>) is not misdetected as recursion", () => {
		const { field } = walkDeclaration(
			"interface Wrapper<T> { inner: T } interface T { w: Wrapper<Wrapper<number>>; }",
			"T",
		);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "w",
					field: {
						kind: "object",
						fields: [
							{
								name: "inner",
								field: {
									kind: "object",
									fields: [{ name: "inner", field: { kind: "num", width: "f64" } }],
								},
							},
						],
					},
				},
			],
		});
	});
});

// Regression tests for the recursive-union-types finding in
// docs/research/september-2026-review.md: recursion
// re-entering through a union (a discriminated union, not only a named
// interface) must compile to a helper instead of recursing the walker
// itself forever (these hung with "Maximum call stack size exceeded" before
// the fix -- a test that merely returns, rather than timing out, is itself
// part of what's being asserted).
//
// The root declaration walked here *is* the recursive union, so the walk
// discovers its own recursion while still walking its top-level body and
// the root result comes back as `recursiveRef` (unlike a root recursive
// `object`, which keeps its own `kind: "object"` shape with `helperName`
// attached -- see the doc comment on `walkUnion` in walk.ts for why the two
// kinds carry the helper marker differently). Either way, no
// diagnostic is reported and the walk terminates.
describe("TypeWalker recursion through unions", () => {
	test("a recursive discriminated union with inline variants resolves to a helper reference, not a stack overflow", () => {
		const { field, diagnostics } = walkDeclaration(
			`type Expr = { kind: "num"; v: number } | { kind: "add"; l: Expr; r: Expr };`,
			"Expr",
		);
		expect(diagnostics).toEqual([]);
		expect(field.kind).toBe("recursiveRef");
	});

	test("a recursive discriminated union with named interface variants resolves to a helper reference", () => {
		const { field, diagnostics } = walkDeclaration(
			`interface Num { kind: "num"; v: number; }
			interface Add { kind: "add"; l: Expr; r: Expr; }
			type Expr = Num | Add;`,
			"Expr",
		);
		expect(diagnostics).toEqual([]);
		expect(field.kind).toBe("recursiveRef");
	});

	test("a recursive discriminated union reached through an array element resolves to a helper reference", () => {
		const { field, diagnostics } = walkDeclaration(
			`interface Leaf { kind: "leaf"; v: number; }
			interface Branch { kind: "branch"; kids: Tree[]; }
			type Tree = Leaf | Branch;`,
			"Tree",
		);
		expect(diagnostics).toEqual([]);
		expect(field.kind).toBe("recursiveRef");
	});

	// `walker.walk()` always returns `recursiveRef` for whichever call site
	// discovers a recursive union first (see the two tests above) -- the real
	// structure is only reachable through `getHelperFields()`, the same way
	// `emit/index.ts`'s `ensureHelper` reaches it when building the helper's body.
	test("a recursive union's resolved helper field is the real tagged union, with its own recursion as a nested helper reference", () => {
		const { type, node, walker, cleanup } = loadDeclaration(
			`type Expr = { kind: "num"; v: number } | { kind: "add"; l: Expr; r: Expr };`,
			"Expr",
		);
		try {
			const field = walker.walk(type, node, false);
			expect(field.kind).toBe("recursiveRef");
			if (field.kind !== "recursiveRef") throw new Error("unreachable");
			const resolved = walker.getHelperFields().get(field.helperName);
			expect(resolved?.kind).toBe("taggedUnion");
			if (resolved?.kind !== "taggedUnion") throw new Error("unreachable");
			const addVariant = resolved.variants.find((v) => v.tagValue === "add");
			const nested = addVariant?.fields.find((entry) => entry.name === "l")?.field;
			expect(nested).toEqual({ kind: "recursiveRef", helperName: field.helperName });
		} finally {
			cleanup();
		}
	});
});

describe("TypeWalker recursion through arrays and tuples", () => {
	test.each([
		["an array of itself", "type Nest = Nest[];", "array"],
		["a tuple holding an array of itself", "type Nest = [number, Nest[]];", "tuple"],
	])("%s resolves to a helper reference, not a stack overflow", (_name, source, kind) => {
		const { type, node, walker, cleanup } = loadDeclaration(source, "Nest");
		try {
			const field = walker.walk(type, node, false);
			expect(walker.diagnostics).toEqual([]);
			expect(field.kind).toBe("recursiveRef");
			if (field.kind !== "recursiveRef") throw new Error("unreachable");
			expect(walker.getHelperFields().get(field.helperName)?.kind).toBe(kind);
		} finally {
			cleanup();
		}
	});
});

// No object type of properties or union is on these cycles, so before the
// guard the walk recursed until the stack overflowed.
describe("TypeWalker recursion through dictionaries", () => {
	test.each([
		["an index signature of itself", "interface Nest { [k: string]: Nest; }", "record"],
		["an aliased index signature of itself", "type Nest = { [k: string]: Nest };", "record"],
		["a Map of itself", "type Nest = Map<string, Nest>;", "map"],
		["a Set of itself", "type Nest = Set<Nest>;", "set"],
	])("%s resolves to a helper reference, not a stack overflow", (_name, source, dictSource) => {
		const { type, node, walker, cleanup } = loadDeclaration(source, "Nest");
		try {
			const field = walker.walk(type, node, false);
			expect(walker.diagnostics).toEqual([]);
			expect(field.kind).toBe("recursiveRef");
			if (field.kind !== "recursiveRef") throw new Error("unreachable");
			const resolved = walker.getHelperFields().get(field.helperName);
			expect(resolved?.kind).toBe("dict");
			if (resolved?.kind !== "dict") throw new Error("unreachable");
			expect(resolved.source).toBe(dictSource);
		} finally {
			cleanup();
		}
	});

	test.each([
		["an array", "export type Nest = DataType.Length<Nest[], DataType.u8>;", "array"],
		["a Map", "export type Nest = DataType.Length<Map<string, Nest>, DataType.u8>;", "dict"],
		[
			"an index signature",
			"export interface Inner { [k: string]: Nest; } export type Nest = DataType.Length<Inner, DataType.u8>;",
			"dict",
		],
	])("a Length around %s of itself keeps its count in the helper", (_name, source, kind) => {
		const { type, node, walker, cleanup } = loadDeclaration(
			`import { DataType } from "@rbxts/surge";\n${source}`,
			"Nest",
			{ surge: true },
		);
		try {
			const field = walker.walk(type, node, false);
			expect(walker.diagnostics).toEqual([]);
			if (field.kind !== "recursiveRef") throw new Error("unreachable");
			expect(walker.getHelperFields().get(field.helperName)).toMatchObject({ kind, length: "u8" });
		} finally {
			cleanup();
		}
	});

	test("an Exact around an array of itself keeps its length in the helper", () => {
		const { type, node, walker, cleanup } = loadDeclaration(
			`import { DataType } from "@rbxts/surge";\nexport type Nest = DataType.Exact<Array<Nest | undefined>, 2>;`,
			"Nest",
			{ surge: true },
		);
		try {
			const field = walker.walk(type, node, false);
			expect(walker.diagnostics).toEqual([]);
			if (field.kind !== "recursiveRef") throw new Error("unreachable");
			expect(walker.getHelperFields().get(field.helperName)).toMatchObject({ kind: "array", length: 2 });
		} finally {
			cleanup();
		}
	});

	test("a property holding a dictionary of itself resolves to a helper reference", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface Nest { [k: string]: Nest; } interface T { tree: Nest; }",
			"T",
		);
		expect(diagnostics).toEqual([]);
		if (field.kind !== "object") throw new Error("unreachable");
		expect(field.fields[0].field.kind).toBe("recursiveRef");
	});
});

describe("TypeWalker recursion through an optional", () => {
	// `next?: Link` is `Link | undefined`, which is walked as an optional
	// `Link`: the helper is the object's, wherever the walk starts, so its
	// presence is a packed bit and not a byte inside the helper.
	test("an optional recursive object is an optional of the object's helper, from a property as from the root", () => {
		const source = "interface Link { value: number; next?: Link; } interface Holder { head?: Link; }";
		const walkPacked = (name: string): Field => {
			const { type, node, walker, cleanup } = loadDeclaration(source, name);
			try {
				const field = walker.walk(type, node, true);
				expect(walker.diagnostics).toEqual([]);
				return field;
			} finally {
				cleanup();
			}
		};
		const fromRoot = walkPacked("Link");
		const fromProperty = walkPacked("Holder");
		if (fromRoot.kind !== "object" || fromProperty.kind !== "object") throw new Error("unreachable");
		const optionalNode = {
			kind: "optional",
			inner: { kind: "recursiveRef", helperName: expect.any(String) },
			packed: true,
		};
		expect(fromRoot.fields.find((entry) => entry.name === "next")?.field).toEqual(optionalNode);
		const head = fromProperty.fields[0].field;
		if (head.kind !== "optional") throw new Error("unreachable");
		expect(head.packed).toBe(true);
		expect(head.inner.kind).toBe("object");
		if (head.inner.kind !== "object") throw new Error("unreachable");
		expect(head.inner.fields.find((entry) => entry.name === "next")?.field).toEqual(optionalNode);
	});

	test("an array of an optional recursive object is an array of optionals", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface Link { next?: Link; } interface T { list: Array<Link | undefined>; }",
			"T",
		);
		expect(diagnostics).toEqual([]);
		if (field.kind !== "object") throw new Error("unreachable");
		const list = field.fields[0].field;
		if (list.kind !== "array") throw new Error("unreachable");
		expect(list.element.kind).toBe("optional");
	});

	test.each([
		["an optional literal union keeps undefined as a value", 'type T = "a" | "b" | undefined;', "literal"],
		["an optional boolean is an optional bool", "type T = boolean | undefined;", "optional"],
		["a union with void keeps void as a variant", "type T = string | void;", "guardedUnion"],
	])("%s", (_name, source, kind) => {
		const { field, diagnostics } = walkDeclaration(source, "T");
		expect(diagnostics).toEqual([]);
		expect(field.kind).toBe(kind);
	});

	test("an optional union with null still reports null", () => {
		const { diagnostics } = walkDeclaration("interface T { a?: string | null; }", "T");
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([expect.stringContaining('"null"')]);
	});
});

describe("TypeWalker undefined, void and never", () => {
	test("undefined and void walk as a constant that writes nothing", () => {
		const { field, diagnostics } = walkDeclaration("interface T { a: undefined; b: void; }", "T");
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "a", field: { kind: "literalConst", value: undefined } },
				{ name: "b", field: { kind: "literalConst", value: undefined } },
			],
		});
	});

	test("never is a diagnostic", () => {
		const { diagnostics } = walkDeclaration("interface T { a: never; b: number; }", "T");
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining('"never" has no value to encode'),
		]);
	});
});

describe("TypeWalker unions of tuples", () => {
	test("a union of tuples is two table-shaped variants, not a tagged union on length", () => {
		const { diagnostics } = walkDeclaration("type T = [number] | [number, number];", "T");
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("two or more table-shaped variants"),
		]);
	});
});

// Regression tests for the wire-format-determinism finding in
// docs/research/september-2026-review.md: the
// checker assigns literal types and enumerates union constituents in
// type-id/creation order, which depends on what else was declared earlier
// in the program -- these fixtures reproduce that by declaring the exact
// literal values used elsewhere in the same source, before the tested type.
describe("TypeWalker wire-format determinism", () => {
	test("literal union value order is sorted canonically, independent of unrelated earlier declarations", () => {
		const withoutNoise = walkDeclaration(`type T = "north" | "south" | "east";`, "T").field;
		const withNoise = walkDeclaration(
			`const s: "south" = "south"; const e: "east" = "east"; type T = "north" | "south" | "east";`,
			"T",
		).field;
		expect(withoutNoise).toEqual(withNoise);
		expect(withoutNoise).toEqual({ kind: "literal", values: ["east", "north", "south"] });
	});

	test("numeric literal union value order is sorted canonically, independent of unrelated earlier declarations", () => {
		const withoutNoise = walkDeclaration(`type T = 3 | 1 | 2;`, "T").field;
		const withNoise = walkDeclaration(`const x: 2 = 2; type T = 3 | 1 | 2;`, "T").field;
		expect(withoutNoise).toEqual(withNoise);
		expect(withoutNoise).toEqual({ kind: "literal", values: [1, 2, 3] });
	});

	test("guardedUnion variant order is sorted canonically, independent of unrelated earlier declarations", () => {
		const withoutNoise = walkDeclaration(`type T = 1 | 2 | string;`, "T").field;
		const withNoise = walkDeclaration(`const x: 2 = 2; type T = 1 | 2 | string;`, "T").field;
		expect(withoutNoise).toEqual(withNoise);
		expect(withoutNoise).toEqual({
			kind: "guardedUnion",
			variants: [{ kind: "literalConst", value: 1 }, { kind: "literalConst", value: 2 }, { kind: "str" }],
		});
	});

	test("discriminant choice is name-sorted, not variant-0 declaration order, when two properties both qualify", () => {
		const declaredKindFirst = walkDeclaration(
			`type T = { kind: "a"; sub: "x" } | { kind: "b"; sub: "y" };`,
			"T",
		).field;
		const declaredSubFirst = walkDeclaration(
			`type T = { sub: "x"; kind: "a" } | { sub: "y"; kind: "b" };`,
			"T",
		).field;
		expect(declaredKindFirst).toEqual(declaredSubFirst);
		if (declaredKindFirst.kind !== "taggedUnion") throw new Error("unreachable");
		expect(declaredKindFirst.tagKey).toBe("kind");
	});
});

describe("TypeWalker type parameters", () => {
	test.each([
		["a type parameter", "interface Box<T> { v: T; }"],
		["a type parameter constrained to an object type", "interface Box<T extends { a: number }> { v: T; }"],
		["keyof a type parameter", "interface Box<T> { k: keyof T; }"],
		["an indexed access on a type parameter", 'interface Box<T extends { a: number }> { a: T["a"]; }'],
		// A mapped type over a type parameter is an object type with the
		// constraint's properties, or none, rather than a type parameter.
		["Partial of a type parameter", "interface Box<T> { p: Partial<T>; }"],
		["Partial of a constrained type parameter", "interface Box<T extends { a: number }> { p: Partial<T>; }"],
		["a Record keyed by keyof a type parameter", "interface Box<T> { r: Record<keyof T, number>; }"],
		["a mapped type over keyof a type parameter", "interface Box<T> { m: { [K in keyof T]: number }; }"],
		["Omit of a type parameter", 'interface Box<T extends { a: number }> { o: Omit<T, "a">; }'],
		[
			"a mapped type over keyof a type parameter and string",
			"interface Box<T> { m: { [K in keyof T & string]: number }; }",
		],
		[
			"a mapped type over a type parameter's keys or a literal",
			'interface Box<K extends string> { m: { [P in K | "x"]: number }; }',
		],
		[
			"a Record keyed by a template of a type parameter",
			"interface Box<K extends string> { r: Record<`id-${K}`, number>; }",
		],
		[
			"a Record keyed by an uppercase type parameter",
			"interface Box<K extends string> { r: Record<Uppercase<K>, number>; }",
		],
		["a type parameter and an object", "interface Box<T> { v: T & { a: number }; }"],
	])("a property whose type is %s is a diagnostic", (_name, source) => {
		const { diagnostics } = walkDeclaration(source, "Box");
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("depends on a type parameter"),
		]);
	});

	test("an instantiation of a generic interface walks as its concrete type", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface Box<T> { v: T; } interface Holder { box: Box<number>; }",
			"Holder",
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "box",
					field: { kind: "object", fields: [{ name: "v", field: { kind: "num", width: "f64" } }] },
				},
			],
		});
	});

	test("a mapped type over a concrete type walks as the type it maps to", () => {
		const { field, diagnostics } = walkDeclaration(
			`interface Foo { a: number; }
			interface T {
				p: Partial<Foo>;
				r: Readonly<Foo>;
				s: Record<string, number>;
				k: Record<"x" | "y", number>;
			}`,
			"T",
		);
		expect(diagnostics).toEqual([]);
		const num = { kind: "num", width: "f64" };
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "k",
					field: {
						kind: "object",
						fields: [
							{ name: "x", field: num },
							{ name: "y", field: num },
						],
					},
				},
				{
					name: "p",
					field: {
						kind: "object",
						fields: [{ name: "a", field: { kind: "optional", inner: num, packed: false } }],
					},
				},
				{ name: "r", field: { kind: "object", fields: [{ name: "a", field: num }] } },
				{ name: "s", field: { kind: "dict", key: { kind: "str" }, value: num, source: "record" } },
			],
		});
	});
});

describe("TypeWalker Record keys", () => {
	// An index signature's key type is the brand's bare intersection, with no
	// alias left to recognize it by.
	test("a Record keyed by a width brand walks as a dict with that key width", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			export interface T { r: Record<DataType.u8, number>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "r",
					field: {
						kind: "dict",
						key: { kind: "num", width: "u8" },
						value: { kind: "num", width: "f64" },
						source: "record",
					},
				},
			],
		});
	});

	test("a Record keyed by number walks as a dict with an f64 key", () => {
		const { field, diagnostics } = walkDeclaration("interface T { r: Record<number, string>; }", "T");
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "r",
					field: {
						kind: "dict",
						key: { kind: "num", width: "f64" },
						value: { kind: "str" },
						source: "record",
					},
				},
			],
		});
	});
});

describe("TypeWalker Map and Set by declaration", () => {
	test.each([{}, { roblox: true }])("the built-in ReadonlyMap and ReadonlySet walk as a dict (%o)", (options) => {
		const { field, diagnostics } = walkDeclaration(
			"interface T { m: ReadonlyMap<string, number>; s: ReadonlySet<string>; }",
			"T",
			options,
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "m",
					field: { kind: "dict", key: { kind: "str" }, value: { kind: "num", width: "f64" }, source: "map" },
				},
				{ name: "s", field: { kind: "dict", key: { kind: "str" }, value: undefined, source: "set" } },
			],
		});
	});

	test.each([
		["Map", {}],
		["ReadonlyMap", {}],
		["Set", {}],
		["ReadonlySet", {}],
		["Map", { roblox: true }],
		["Set", { roblox: true }],
	])("a user type named %s walks as an object, not a dict (%o)", (name, options) => {
		const { field, diagnostics } = walkDeclaration(
			`export interface ${name} { label: string; size: number; }`,
			name,
			options,
		);
		expect(diagnostics).toEqual([]);
		expect(field).toMatchObject({ kind: "object", fields: [{ name: "label" }, { name: "size" }] });
	});
});

// Regression test for the enum-encoding finding in
// docs/research/september-2026-review.md: a bare `EnumItem`
// field (not a specific `Enum.*` type) has no member list to index into and
// must be rejected, not silently classified into an unusable read.
describe("TypeWalker bare EnumItem", () => {
	test("a bare EnumItem field is rejected with a diagnostic instead of classified as an enum", () => {
		const { field, diagnostics } = walkDeclaration("interface T { any: EnumItem; }", "T", { roblox: true });
		expect(field.kind).toBe("object");
		if (field.kind !== "object") throw new Error("unreachable");
		expect(field.fields.find((entry) => entry.name === "any")?.field).toEqual({ kind: "blob" });
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('a bare "EnumItem" field isn\'t supported');
		expect(diagnostics[0].node.getText()).toBe("any: EnumItem;");
	});

	// The rejected constituent walks to a `blob`, which the union's own checks
	// would report again as an opaque variant.
	test("a union with a bare EnumItem reports the EnumItem once, and nothing about the union", () => {
		const { field, diagnostics } = walkDeclaration("interface T { v: EnumItem | string; }", "T", { roblox: true });
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('a bare "EnumItem" field');
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({ kind: "blob" });
	});
});

// Regression tests for the blob-classification finding in
// docs/research/september-2026-review.md.
describe("TypeWalker blob classification", () => {
	// The scalar-kind table matched by bare symbol name before this fix, so a
	// user's own unrelated same-named type would misclassify as the Roblox
	// scalar. No `{ roblox: true }` here: the point is that this type isn't
	// the real `@rbxts/types` declaration at all.
	test("a user-declared type named after a Roblox scalar kind isn't misclassified by name alone", () => {
		const { field } = walkDeclaration("interface Vector3 { foo: string; } interface T { v: Vector3; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "v", field: { kind: "object", fields: [{ name: "foo", field: { kind: "str" } }] } }],
		});
	});

	/** Asserts one diagnostic, with `message` in its text, at the declaration `declaration`. */
	function expectOneDiagnostic(
		diagnostics: ReadonlyArray<{ message: string; node: { getText(): string } }>,
		message: string,
		declaration: string,
	): void {
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain(message);
		expect(diagnostics[0].node.getText()).toBe(declaration);
	}

	test("a function-typed field is rejected with a diagnostic instead of a silent blob", () => {
		const { field, diagnostics } = walkDeclaration("interface T { f: () => void; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "f", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(diagnostics, "a function type can't be encoded", "f: () => void;");
	});

	test("an empty interface other than defined classifies as a blob with no diagnostic", () => {
		const { field, diagnostics } = walkDeclaration("interface Empty {} interface T { e: Empty; }", "T");
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "e", field: { kind: "blob" } }] });
	});

	// Regression test for the `in` operator lookup:
	// `symbolName in ROBLOX_SCALAR_KINDS` matches through the prototype chain,
	// so a method named after an `Object.prototype` member used to look up
	// truthy regardless of `ROBLOX_SCALAR_KINDS`'s own keys. Gating that
	// lookup on `@rbxts/types` declaration origin (this doc's own fix) closes
	// it too: the method's declaration is the user's file, so the lookup now
	// falls through to the function-type diagnostic below instead.
	test("a method named after an Object.prototype member doesn't match the scalar-kind table through the prototype chain", () => {
		const { field, diagnostics } = walkDeclaration("interface T { toString(): string; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "toString", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(diagnostics, "a function type can't be encoded", "toString(): string;");
	});

	test("a property named toString that is not a method walks as its own type", () => {
		const { field, diagnostics } = walkDeclaration("interface T { toString: string; }", "T");
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "toString", field: { kind: "str" } }] });
	});

	test("a symbol-typed field is rejected with a diagnostic instead of walking Symbol's members", () => {
		const { field, diagnostics } = walkDeclaration("interface T { s: symbol; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "s", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(diagnostics, `"symbol" can't be structurally encoded`, "s: symbol;");
	});

	test("a bigint-typed field is rejected with a diagnostic instead of a silent blob", () => {
		const { field, diagnostics } = walkDeclaration("interface T { b: bigint; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "b", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(diagnostics, `"bigint" can't be structurally encoded`, "b: bigint;");
	});

	test("a null-typed field is rejected with a diagnostic instead of a silent blob", () => {
		const { field, diagnostics } = walkDeclaration("interface T { n: null; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "n", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(diagnostics, `"null" can't be structurally encoded`, "n: null;");
	});

	test("a template literal type is rejected with a diagnostic instead of walking String's members", () => {
		const { field, diagnostics } = walkDeclaration("interface T { id: `id-${number}`; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "id", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(
			diagnostics,
			"a template literal type can't be structurally encoded",
			"id: `id-${number}`;",
		);
	});

	test("a type with both declared properties and an index signature is rejected with a diagnostic", () => {
		const { field, diagnostics } = walkDeclaration("interface T { m: { a: number; [k: string]: number }; }", "T");
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "m", field: { kind: "blob" } }],
		});
		expectOneDiagnostic(
			diagnostics,
			"a type with both declared properties and an index signature isn't supported",
			"m: { a: number; [k: string]: number };",
		);
	});
});

describe("TypeWalker property keys", () => {
	test("a numeric property name is flagged numericKey; a quoted numeric name and an ordinary name are not", () => {
		const { field } = walkDeclaration(`interface T { 0: string; "1": string; "my-key": number; }`, "T");
		expect(field).toEqual({
			kind: "object",
			fields: [
				{ name: "0", numericKey: true, field: { kind: "str" } },
				{ name: "1", field: { kind: "str" } },
				{ name: "my-key", field: { kind: "num", width: "f64" } },
			],
		});
	});
});

describe("TypeWalker tuples", () => {
	test("a leading rest element is rejected with a diagnostic instead of being walked as a trailing rest", () => {
		const { diagnostics } = walkDeclaration("type T = [...number[], string];", "T");
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("rest element that isn't last");
	});

	test("a middle rest element is rejected with a diagnostic", () => {
		const { diagnostics } = walkDeclaration("type T = [boolean, ...number[], string];", "T");
		expect(diagnostics).toHaveLength(1);
	});

	test("a trailing rest element and an optional trailing element are still supported", () => {
		const rest = walkDeclaration("type T = [string, ...number[]];", "T");
		expect(rest.diagnostics).toHaveLength(0);
		expect(rest.field).toEqual({ kind: "tuple", fixed: [{ kind: "str" }], rest: { kind: "num", width: "f64" } });
		expect(walkDeclaration("type T = [number, string?];", "T").diagnostics).toHaveLength(0);
	});
});

describe("TypeWalker union guards", () => {
	test("a Roblox datatype with its own kind is a guardable union member", () => {
		const { field, diagnostics } = walkDeclaration("interface T { v: CFrame | Vector2 | string; }", "T", {
			roblox: true,
		});
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "v",
					field: {
						kind: "guardedUnion",
						variants: [{ kind: "cframe" }, { kind: "str" }, { kind: "vector2" }],
					},
				},
			],
		});
	});

	test("a recursive object type next to a primitive is a guardable union member", () => {
		const { diagnostics } = walkDeclaration("interface Chain { next: Chain | string; }", "Chain");
		expect(diagnostics).toHaveLength(0);
	});

	test("a recursive object type next to another table-shaped variant is rejected", () => {
		const { diagnostics } = walkDeclaration("interface Chain { next: Chain | string[]; }", "Chain");
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("table-shaped");
	});

	test("an opaque variant next to other variants is one blob variant, and the last", () => {
		const { field, diagnostics } = walkDeclaration(
			"interface T { v: Instance | Vector2int16 | string | number; }",
			"T",
			{ roblox: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "v",
					field: {
						kind: "guardedUnion",
						variants: [{ kind: "num", width: "f64" }, { kind: "str" }, { kind: "blob" }],
					},
				},
			],
		});
	});

	test("two variants with the same runtime type are rejected", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { v: DataType.u8 | DataType.u16 | string; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"number" at runtime');
	});
});

describe("TypeWalker diagnostic position", () => {
	test("a diagnostic points at the offending property's declaration, not at the root node", () => {
		const { diagnostics } = walkDeclaration("interface Inner { bad: symbol; } interface T { inner: Inner; }", "T");
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].node.getText()).toBe("bad: symbol;");
	});
});

describe("TypeWalker Packed<T>", () => {
	test("a re-aliased Packed<T> packs its booleans and does not serialize the brand property", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Flags { a: boolean; }
			type PackedFlags = DataType.Packed<Flags>;
			interface T { flags: PackedFlags; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "flags",
					field: { kind: "object", fields: [{ name: "a", field: { kind: "bool", packed: true } }] },
				},
			],
		});
	});
});

// A mapped type over a brand that wraps a type, such as "Partial" or "Omit",
// keeps the brand property while it changes or drops the properties the
// brand wraps (Transformer 4.20 in docs/specs/transformer.md).
describe("TypeWalker a mapped type over a brand", () => {
	// Nested deeper than the comparison goes, with an array at each level, so
	// that a deep `readonly` type over it is not assignable to it.
	const chain = Array.from(
		{ length: 150 },
		(_, i) => `interface L${i} { v: number; n: ${i === 0 ? "string" : `L${i - 1}[]`} }`,
	).join("\n");
	const fixture = (shape: string) =>
		walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface F { a: boolean; b: boolean; }
			interface Move { kind: "move"; x: number; }
			interface Chat { kind: "chat"; text: string; }
			type PF = DataType.Packed<F>;
			type PU = DataType.Packed<Move | Chat>;
			type GA = DataType.Guarded<number[], "k">;
			type GM = DataType.Guarded<Map<string, F>, "k">;
			interface FX extends F { c: number }
			type Ch<T, N, U> = { [K in keyof T]: K extends N ? U : T[K] };
			type KeepMarkerPartial<T> = { [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : Partial<T[K]> };
			type DeepPartial<T> = { [K in keyof T]?: K extends \`_surge_\${string}\` ? T[K] : DeepPartial<T[K]> };
			type ReadonlyCollections<T> = T extends ReadonlyMap<infer MK, infer MV>
				? Readonly<Map<MK, ReadonlyCollections<MV>>>
				: T extends ReadonlySet<infer SV>
					? Readonly<Set<ReadonlyCollections<SV>>>
					: T extends object
						? { readonly [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : ReadonlyCollections<T[K]> }
						: T;
			interface Rows { m: Map<string, F[]> }
			type AnyFn<T> = { [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : (...args: any[]) => any };
			interface Maybe { a: boolean | undefined; b?: number }
			interface Held { m: Map<string, F>; s: ReadonlySet<"x" | "y">; xs: Map<string, Set<string>>[] }
			type Grow<T, N> =
				T extends object ? { readonly [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : Grow<T[K], [N]> } : T;
			interface Branch { l: Branch[]; r: Branch[]; v: boolean }
			type Path<T, P extends string> = T extends object
				? { readonly [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : Path<T[K], \`\${P}.\${K & string}\`> }
				: T;
			${chain}
			interface GAX extends DataType.Guarded<number[], "k"> { coins: number }
			interface XF extends DataType.Packed<F> {}
			enum E { A, B, C }
			class C { a = true; private s = 1; }
			type DeepReadonly<T> = { readonly [K in keyof T]: DeepReadonly<T[K]> };
			interface G { q: { a: boolean; b: boolean } }
			type NestedPartial<T> = { [K in keyof T]: Partial<T[K]> };
			interface H { m: Map<string, F> }
			interface Link { v: boolean; next?: Link }
			interface Tree { v: boolean; kids: Tree[] }
			type DR<T> = { readonly [K in keyof T]: K extends \`_surge_\${string}\` ? T[K] : DR<T[K]> };
			interface D0 { xs: number[]; f: boolean; back?: D3 }
			interface D1 { a: D0; b: D0 }
			interface D2 { a: D1; b: D1 }
			interface D3 { a: D2; b: D2 }
			interface C0 { back: C1; g: boolean }
			interface C1 { a: C0; h: boolean }
			type UndefinedC<T> = {
				[K in keyof T]: K extends "g" ? T[K] | undefined : K extends \`_surge_\${string}\` ? T[K] : UndefinedC<T[K]>;
			};
			type PartialKids<T> = { [K in keyof T]: K extends "kids" ? Partial<Tree>[] : T[K] };
			interface HX { outer: { m: Map<string, F> } }
			interface HS { s: Set<"x" | "y"> }
			type Swap<T> = { [K in keyof T]: T[K] extends Map<infer MK, infer MV> ? Map<MK, Partial<MV>> : T[K] };
			type WidenSet<T> = { [K in keyof T]: T[K] extends ReadonlySet<unknown> ? Set<string> : T[K] };
			type ToReadonly<T> = {
				[K in keyof T]: T[K] extends Map<infer MK, infer MV> ? ReadonlyMap<MK, MV> :
					T[K] extends Set<infer SV> ? ReadonlySet<SV> : T[K];
			};
			interface State {
				flag: DataType.Packed<boolean>;
				name: DataType.Packed<string>;
				list: DataType.Packed<{ names: string[] }>;
				q: DataType.Packed<{ a: boolean }>;
			}
			interface T { v: ${shape}; }`,
			"T",
			{ surge: true, roblox: true },
		);

	test.each([
		"Partial<DataType.Packed<F>>",
		"Partial<PF>",
		"Partial<DataType.Packed<{ a: boolean | undefined; b: number }>>",
		`Partial<DataType.Guarded<{ a: boolean | undefined; b: number }, "k">>`,
		// A mapped `Map` or `Set` that leaves a member out or makes one
		// optional, is of another kind, or shows another value type.
		"DeepPartial<DataType.Packed<Map<string, F>>>",
		"DeepPartial<DataType.Packed<Set<string>>>",
		"DeepPartial<DataType.Packed<{ h: H }>>",
		"KeepMarkerPartial<DataType.Packed<H>>",
		`KeepMarkerPartial<DataType.Guarded<H, "k">>`,
		`Ch<DataType.Packed<H>, "m", Omit<Map<string, F>, "get">>`,
		// Every member a function, the brand's marker `_nominal_Map` included.
		"AnyFn<DataType.Packed<Map<string, F>>>",
		"AnyFn<DataType.Packed<Set<string>>>",
		"AnyFn<DataType.Packed<ReadonlyMap<string, F>>>",
		`AnyFn<DataType.Guarded<Map<string, F>, "k">>`,
		`AnyFn<DataType.Guarded<Set<string>, "k">>`,
		`Ch<DataType.Packed<H>, "m", AnyFn<Map<string, F>>>`,
		// Every field optional at the top, a required one inside.
		"DeepPartial<DataType.Packed<{ video?: { a: boolean } }>>",
		`Ch<DataType.Packed<H>, "m", DeepReadonly<Set<string>>>`,
		`Ch<DataType.Packed<HS>, "s", DeepReadonly<Map<"x" | "y", true>>>`,
		`Ch<DataType.Packed<H>, "m", Readonly<Map<string, Partial<F>>>>`,
		`Ch<DataType.Packed<Rows>, "m", Readonly<Map<string, readonly Partial<F>[]>>>`,
		`Ch<DataType.Packed<Rows>, "m", Readonly<Map<number, readonly F[]>>>`,
		`Ch<DataType.Packed<{ s: Set<F[]> }>, "s", Readonly<Set<readonly Partial<F>[]>>>`,
		`Ch<DataType.Packed<Rows>, "m", Ch<Readonly<Map<string, readonly F[]>>, "forEach", (f: (v: Partial<F>[]) => void) => void>>`,
		`Ch<DataType.Packed<Rows>, "m", Ch<Readonly<Map<string, readonly F[]>>, "get", (key: string) => Partial<F>[] | undefined>>`,
		`Ch<DataType.Packed<Rows>, "m", Ch<Readonly<Map<string, readonly F[]>>, typeof Symbol.iterator, () => Iterator<[string, Partial<F>[]]>>>`,
		`Ch<DataType.Packed<Rows>, "m", Ch<Readonly<Map<string, readonly F[]>>, typeof Symbol.iterator, () => { next: () => F }>>`,
		"NestedPartial<DataType.Packed<G>>",
		// A collection holds its key and value types only in its methods.
		"Swap<DataType.Packed<H>>",
		`Swap<DataType.Guarded<H, "k">>`,
		`{ [K in keyof DataType.Packed<HX>]: K extends "outer" ? { m: Map<string, Partial<F>> } : DataType.Packed<HX>[K] }`,
		"WidenSet<DataType.Packed<HS>>",
		// An `Omit` of a method leaves an object that is not a collection.
		`Omit<DataType.Packed<Map<string, F>>, "get">`,
		`Omit<DataType.Packed<Set<"x" | "y">>, "add">`,
		`Omit<DataType.Packed<F>, "b">`,
		`Pick<DataType.Packed<F>, "a" | "_surge_packed">`,
		`Omit<PU, "x">`,
		"Partial<DataType.Packed<boolean>>",
		"Partial<DataType.Packed<boolean[]>>",
		"Partial<DataType.Packed<[boolean, boolean]>>",
		"Partial<DataType.Packed<Record<string, boolean>>>",
		"Partial<DataType.Packed<Map<string, boolean>>>",
		"Partial<DataType.Length<string[], DataType.u8>>",
		"Partial<DataType.Length<string, DataType.u8>>",
		"Partial<DataType.Length<DataType.Packed<F[]>, DataType.u8>>",
		"Partial<DataType.Exact<string[], 2>>",
		`Partial<DataType.Packed<DataType.Guarded<F, "k">>>`,
		"Partial<DataType.Vector2D<DataType.i16>>",
		"Partial<DataType.Vector3D<DataType.i16>>",
		`Omit<DataType.Vector3D<DataType.i16>, "X">`,
		"Partial<DataType.Transform<DataType.i16>>",
		"Partial<DataType.Range<0, 10, DataType.u8>>",
		`Partial<DataType.Guarded<number[], "k">>`,
		`Partial<DataType.Guarded<Map<string, F>, "k">>`,
		`Omit<DataType.Guarded<Map<string, F>, "k">, "get">`,
		// A class's private member is a property of the base that a mapped type drops.
		"Readonly<DataType.Packed<C>>",
	])("%s is a diagnostic", (shape) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("changes the properties of the type"),
		]);
		// A guard inside the brand still names its key, so the walk records it.
		expect(field).toMatchObject({ kind: "object", fields: [{ name: "v", field: { kind: "blob" } }] });
	});

	// The comparison stops at a limit and walks the type as the brand: a type
	// that is new at each level of a recursive base has no last level, and a
	// path-keyed one over two recursive fields doubles at each.
	test.each([
		["Grow<DataType.Packed<Tree>, 0>", "DataType.Packed<Tree>"],
		[`Grow<DataType.Guarded<Tree, "k">, 0>`, `DataType.Guarded<Tree, "k">`],
		[`Path<DataType.Packed<Branch>, "">`, "DataType.Packed<Branch>"],
		["Grow<DataType.Packed<L149>, 0>", "DataType.Packed<L149>"],
	])("%s is compared to a limit, and walks as %s", (shape, brand) => {
		const named = (field: unknown) => JSON.stringify(field).replace(/surge_(\w+?)_\d+/g, "$1");
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([]);
		expect(named(field)).toBe(named(fixture(brand).field));
	});

	// A property that admits `undefined` is written the same where it is left
	// out, so making it optional changes no value. A mapped `Map` or `Set` is
	// no collection, but holds each value of the one it maps while it has every
	// member of it.
	test.each([
		["Partial<DataType.Packed<Maybe>>", "DataType.Packed<Maybe>"],
		[`Partial<DataType.Guarded<Maybe, "k">>`, `DataType.Guarded<Maybe, "k">`],
		["Partial<DataType.Packed<{ a: unknown }>>", "DataType.Packed<{ a: unknown }>"],
		["KeepMarkerPartial<DataType.Packed<{ p: Maybe }>>", "DataType.Packed<{ p: Maybe }>"],
		["DR<DataType.Packed<Map<string, F>>>", "DataType.Packed<Map<string, F>>"],
		[`DR<DataType.Packed<Set<"x" | "y">>>`, `DataType.Packed<Set<"x" | "y">>`],
		["DR<DataType.Packed<ReadonlyMap<string, F>>>", "DataType.Packed<ReadonlyMap<string, F>>"],
		["DR<DataType.Packed<Held>>", "DataType.Packed<Held>"],
		["DR<GM>", "GM"],
		[`DR<DataType.Guarded<Set<string>, "k">>`, `DataType.Guarded<Set<string>, "k">`],
		[`DR<DataType.Guarded<Held, "k">>`, `DataType.Guarded<Held, "k">`],
		// The methods of these are still functions, and show `readonly` arrays.
		[
			"ReadonlyCollections<DataType.Packed<{ m: Map<string, { id: number; tags: string[] }> }>>",
			"DataType.Packed<{ m: Map<string, { id: number; tags: string[] }> }>",
		],
		[
			"ReadonlyCollections<DataType.Packed<{ m: Set<{ xs: number[] }> }>>",
			"DataType.Packed<{ m: Set<{ xs: number[] }> }>",
		],
		[`ReadonlyCollections<DataType.Guarded<Rows, "k">>`, `DataType.Guarded<Rows, "k">`],
		[`Ch<DataType.Packed<Rows>, "m", Readonly<Map<string, readonly F[]>>>`, "DataType.Packed<Rows>"],
		["ReadonlyCollections<DataType.Packed<{ m: Map<string, Held> }>>", "DataType.Packed<{ m: Map<string, Held> }>"],
	])("%s changes no value, and walks as %s", (shape, brand) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([]);
		expect(field).toEqual(fixture(brand).field);
	});

	// A type assignable to the base is accepted with the data it adds, which
	// the brand leaves out of the bytes.
	test.each([
		[`Ch<DataType.Packed<{ p: F }>, "p", FX>`, "DataType.Packed<{ p: F }>"],
		[`Ch<DataType.Guarded<{ xs: F[] }, "k">, "xs", FX[]>`, `DataType.Guarded<{ xs: F[] }, "k">`],
	])("%s adds data, and walks as %s", (shape, brand) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([]);
		expect(field).toEqual(fixture(brand).field);
	});

	// The methods of a collection are all that say what it holds.
	test.each([
		`Ch<GM, "get", (key: string) => FX | undefined>`,
		`Ch<DataType.Guarded<F[], "k">, "pop", () => FX | undefined>`,
		`Ch<DataType.Guarded<F[], "k">, "pop", (() => FX | undefined) | undefined>`,
		`Ch<DataType.Guarded<[F, string], "k">, "pop", () => FX | undefined>`,
		`Ch<DataType.Guarded<Set<F>, "k">, "forEach", (f: (value: FX) => void) => void>`,
	])("%s changes what a guarded collection holds, and is a diagnostic", (shape) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("changes the properties of the type"),
		]);
		expect(field).toMatchObject({ kind: "object", fields: [{ name: "v", field: { kind: "blob" } }] });
	});

	// Transformer 4.19 reports what a type adds to a brand, and 4.20 a type
	// whose values are not the brand's base. A type that does both reports
	// 4.20 alone.
	test.each([
		["Partial<DataType.Packed<F>> & { coins: number }", "changes the properties of the type"],
		["Partial<DataType.Packed<F> & { coins: number }>", "changes the properties of the type"],
		["Partial<DataType.Vector3D<DataType.i16>> & { tag: number }", "changes the properties of the type"],
		["Readonly<DataType.Packed<F>> & { coins: number }", "encodes only the type it wraps"],
		["DataType.Packed<F> & Partial<{ coins: number }>", "encodes only the type it wraps"],
	])("%s reports one diagnostic", (shape, message) => {
		const { diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(message)]);
	});

	// `Readonly` and `Required` over a brand on a primitive or a tuple with a
	// rest element give an object type, which holds each value of the base.
	test.each([
		["Readonly<DataType.Packed<boolean>>", "DataType.Packed<boolean>"],
		["Readonly<DataType.Packed<number>>", "DataType.Packed<number>"],
		["Readonly<DataType.Packed<string>>", "DataType.Packed<string>"],
		[`Readonly<DataType.Packed<"x" | "y">>`, `DataType.Packed<"x" | "y">`],
		["Readonly<DataType.Packed<E>>", "DataType.Packed<E>"],
		["Readonly<DataType.Packed<[number, ...string[]]>>", "DataType.Packed<[number, ...string[]]>"],
		[
			"Readonly<DataType.Length<[number, ...string[]], DataType.u8>>",
			"DataType.Length<[number, ...string[]], DataType.u8>",
		],
		["Readonly<DataType.Range<0, 10, DataType.u8>>", "DataType.Range<0, 10, DataType.u8>"],
		["Required<DataType.Range<0, 10, DataType.u8>>", "DataType.Range<0, 10, DataType.u8>"],
		["DeepReadonly<State>", "State"],
		["Readonly<DataType.Packed<Enum.KeyCode>>", "DataType.Packed<Enum.KeyCode>"],
		["Readonly<DataType.Packed<Map<string, F>>>", "DataType.Packed<Map<string, F>>"],
		["ToReadonly<DataType.Packed<H>>", "DataType.Packed<H>"],
		["ToReadonly<DataType.Packed<HS>>", "DataType.Packed<HS>"],
		// An `Omit` of a method leaves the array, which is written exactly.
		[`Omit<DataType.Packed<number[]>, "push">`, "DataType.Packed<number[]>"],
		[`Omit<DataType.Packed<[number, string]>, "push">`, "DataType.Packed<[number, string]>"],
		// A re-aliased `Guarded` over a primitive walks as the primitive.
		[`Readonly<DataType.Guarded<number, "n">>`, `DataType.Guarded<number, "n">`],
		[`Readonly<DataType.Guarded<string, "s">>`, `DataType.Guarded<string, "s">`],
		[`Readonly<DataType.Guarded<boolean, "b">>`, `DataType.Guarded<boolean, "b">`],
		[
			`DataType.Length<Readonly<DataType.Guarded<string, "s">>, DataType.u8>`,
			`DataType.Length<DataType.Guarded<string, "s">, DataType.u8>`,
		],
		// A re-aliased `Guarded` over a collection walks as the collection,
		// whose iterator is a symbol-keyed member.
		[`Readonly<DataType.Guarded<number[], "k">>`, `DataType.Guarded<number[], "k">`],
		[`Readonly<DataType.Guarded<readonly number[], "k">>`, `DataType.Guarded<readonly number[], "k">`],
		[`Readonly<DataType.Guarded<[number, string], "k">>`, `DataType.Guarded<[number, string], "k">`],
		[`Readonly<DataType.Guarded<[number, ...string[]], "k">>`, `DataType.Guarded<[number, ...string[]], "k">`],
		[`Readonly<DataType.Guarded<Map<string, F>, "k">>`, `DataType.Guarded<Map<string, F>, "k">`],
		[`Readonly<DataType.Guarded<ReadonlyMap<string, F>, "k">>`, `DataType.Guarded<ReadonlyMap<string, F>, "k">`],
		[`Readonly<DataType.Guarded<Set<string>, "k">>`, `DataType.Guarded<Set<string>, "k">`],
		[`Readonly<DataType.Guarded<Record<string, number>, "k">>`, `DataType.Guarded<Record<string, number>, "k">`],
		[`Omit<DataType.Guarded<number[], "k">, "push">`, `DataType.Guarded<number[], "k">`],
		[`Omit<DataType.Guarded<[number, string], "k">, "push">`, `DataType.Guarded<[number, string], "k">`],
		[
			`Omit<DataType.Guarded<DataType.Packed<number[]>, "k">, "push">`,
			`DataType.Guarded<DataType.Packed<number[]>, "k">`,
		],
		["GA", `DataType.Guarded<number[], "k">`],
		["GM", `DataType.Guarded<Map<string, F>, "k">`],
		["Readonly<GA>", `DataType.Guarded<number[], "k">`],
		[`Omit<GA, "push">`, `DataType.Guarded<number[], "k">`],
	])("%s walks as %s does", (shape, plain) => {
		const mapped = fixture(shape);
		expect(mapped.diagnostics.map((d) => d.message)).toEqual([]);
		expect(mapped.field).toEqual(fixture(plain).field);
	});

	// Transformer 4.18 walks a type that adds a property to a guarded type, or
	// declares one again, whole. An object with the members of an array or a
	// `Map` is not a collection, so the walk reports those members.
	const bothMessage = "a type with both declared properties and an index signature isn't supported";
	const functionMessage = "a function type can't be encoded";
	test.each([
		[`DataType.Guarded<number[], "k"> & { coins: number }`, bothMessage],
		[`DataType.Guarded<number[], "k"> & { length: 3 }`, bothMessage],
		[`DataType.Guarded<number[], "k"> & { push: 3 }`, bothMessage],
		[`DataType.Guarded<number[], "k"> & { [index: number]: 5 }`, bothMessage],
		[`DataType.Guarded<number[], "k"> & { [Symbol.iterator]: 5 }`, bothMessage],
		[`DataType.Guarded<[number, string], "k"> & { coins: number }`, bothMessage],
		[`DataType.Guarded<[number, string], "k"> & { 0: 5 }`, bothMessage],
		[`Readonly<DataType.Guarded<number[], "k">> & { coins: number }`, bothMessage],
		[`Readonly<DataType.Guarded<number[], "k"> & { coins: number }>`, bothMessage],
		["GAX", bothMessage],
		["Readonly<GAX>", bothMessage],
		[`DataType.Guarded<Map<string, F>, "k"> & { coins: number }`, functionMessage],
		[`DataType.Guarded<Map<string, F>, "k"> & { size: () => 3 }`, functionMessage],
		[`DataType.Guarded<Map<string, F>, "k"> & Map<string, number>`, functionMessage],
		[`DataType.Guarded<Set<string>, "k"> & { coins: number }`, functionMessage],
		[`Readonly<DataType.Guarded<Map<string, F>, "k">> & { coins: number }`, functionMessage],
	])("%s is not walked as the guarded collection", (shape, message) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toContainEqual(expect.stringContaining(message));
		expect(field).toMatchObject({
			kind: "object",
			fields: [{ name: "v", field: { kind: message === bothMessage ? "blob" : "object", guards: ["k"] } }],
		});
	});

	// A recursive type meets a pair again, which is taken to hold. The walk
	// names its helpers after the mapped type, so only the kind is compared.
	test.each([
		"DeepReadonly<DataType.Packed<Link>>",
		"DeepReadonly<DataType.Packed<Tree>>",
		"DR<DataType.Packed<D3>>",
	])("%s walks with no diagnostic", (shape) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([]);
		expect(field).toMatchObject({ kind: "object", fields: [{ name: "v", field: { kind: "object" } }] });
	});

	// The first field finds that `UndefinedC<C1>` holds `C1` while it takes
	// `UndefinedC<C0>` to hold `C0`, which then fails on `g`. The second
	// field meets the first pair again and must compare it again.
	test("a pair compared while a pair further up was taken to hold is compared again", () => {
		const { diagnostics } = fixture(
			"UndefinedC<DataType.Packed<{ x: C0 }>>; w: UndefinedC<DataType.Packed<{ y: C1 }>>",
		);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("changes the properties of the type"),
			expect.stringContaining("changes the properties of the type"),
		]);
	});

	// The walk keeps a pair that failed, and the second field reports it too.
	test("a recursive type that a mapped type changes is reported at each position", () => {
		const { field, diagnostics } = fixture(
			"PartialKids<DataType.Packed<Tree>>; w: PartialKids<DataType.Packed<Tree>>",
		);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining("changes the properties of the type"),
			expect.stringContaining("changes the properties of the type"),
		]);
		expect(field).toMatchObject({
			kind: "object",
			fields: [
				{ name: "v", field: { kind: "blob" } },
				{ name: "w", field: { kind: "blob" } },
			],
		});
	});

	// The advice names the brand. A brand that fixes its value type, as
	// `Range` does, has no argument to take the mapped type.
	test.each([
		["Partial<DataType.Range<number, number>>", "Remove the mapped type"],
		[`Partial<DataType.Guarded<F, "k">>`, `"DataType.Guarded<Partial<T>, K>"`],
		["Partial<DataType.Length<string[], DataType.u8>>", `"DataType.Length<Partial<T>, L>"`],
	])("the diagnostic for %s advises %s", (shape, advice) => {
		const { diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([expect.stringContaining(advice)]);
	});

	const packedF = {
		kind: "object",
		fields: [
			{ name: "a", field: { kind: "bool", packed: true } },
			{ name: "b", field: { kind: "bool", packed: true } },
		],
	};
	const packedPartialF = {
		kind: "object",
		fields: [
			{ name: "a", field: { kind: "optional", inner: { kind: "bool", packed: true }, packed: true } },
			{ name: "b", field: { kind: "optional", inner: { kind: "bool", packed: true }, packed: true } },
		],
	};
	test.each([
		["Readonly<DataType.Packed<F>>", packedF],
		["DataType.Packed<Readonly<F>>", packedF],
		["Readonly<PF>", packedF],
		["XF", packedF],
		["Readonly<XF>", packedF],
		["DataType.Packed<Partial<F>>", packedPartialF],
		// Each value of it is a value of the brand's argument, which the walk writes.
		["Required<DataType.Packed<Partial<F>>>", packedPartialF],
		["Readonly<DataType.Packed<boolean[]>>", { kind: "array", element: { kind: "bool", packed: true } }],
		[
			"Readonly<DataType.Packed<[boolean, boolean]>>",
			{
				kind: "tuple",
				fixed: [
					{ kind: "bool", packed: true },
					{ kind: "bool", packed: true },
				],
			},
		],
		[
			"Readonly<DataType.Packed<Record<string, boolean>>>",
			{ kind: "dict", key: { kind: "str" }, value: { kind: "bool", packed: true }, source: "record" },
		],
		["Readonly<DataType.Length<string[], DataType.u8>>", { kind: "array", element: { kind: "str" }, length: "u8" }],
		[`Readonly<DataType.Packed<DataType.Guarded<F, "k">>>`, { ...packedF, guards: ["k"] }],
		["Readonly<DataType.Vector3D<DataType.i16>>", { kind: "vector3", components: ["i16", "i16", "i16"] }],
		["Readonly<DataType.Vector2D<DataType.i16>>", { kind: "vector2", components: ["i16", "i16"] }],
	])("%s walks as the brand does", (shape, expected) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "v", field: expected }] });
	});

	test("a re-aliased Packed union and a Readonly over it walk as the brand does", () => {
		const plain = fixture("PU");
		const readonly = fixture("Readonly<PU>");
		expect(plain.diagnostics).toEqual([]);
		expect(readonly.diagnostics).toEqual([]);
		expect(plain.field).toMatchObject({ fields: [{ field: { kind: "taggedUnion" } }] });
		expect(readonly.field).toEqual(plain.field);
	});

	test.each([
		[`Partial<DataType.Guarded<DataType.Vector3D<DataType.i16>, "k">>`, "Vector3D"],
		[`Partial<DataType.Guarded<DataType.Range<0, 10, DataType.u8>, "k">>`, "Range"],
	])("%s is a diagnostic of the brand the guard wraps, and keeps the guard's key", (shape, brand) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining(`changes the properties of the type "DataType.${brand}"`),
		]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "v", field: { kind: "blob", guards: ["k"] } }] });
	});

	test.each([
		`Partial<DataType.Guarded<F, "k">>`,
		`Omit<DataType.Guarded<F, "k">, "b">`,
		`Partial<DataType.Guarded<DataType.u8, "k">>`,
	])("%s is a diagnostic, and keeps the guard's key", (shape) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics.map((d) => d.message)).toEqual([
			expect.stringContaining('changes the properties of the type "DataType.Guarded" wraps'),
		]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "v", field: { kind: "blob", guards: ["k"] } }] });
	});

	const bool = { kind: "bool", packed: false };
	const optionalBool = { kind: "optional", inner: bool, packed: false };
	test.each([
		[`Readonly<DataType.Guarded<F, "k">>`, bool],
		[`Required<DataType.Guarded<Partial<F>, "k">>`, optionalBool],
	])("%s walks the type the guard wraps, with the guard", (shape, flag) => {
		const { field, diagnostics } = fixture(shape);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "v",
					field: {
						kind: "object",
						fields: [
							{ name: "a", field: flag },
							{ name: "b", field: flag },
						],
						guards: ["k"],
					},
				},
			],
		});
	});
});

describe("TypeWalker Length<T, L> and Exact<T, N>", () => {
	/** The `length` each named field of `T` carries, `undefined` where it carries none. */
	function lengths(source: string): Map<string, unknown> {
		const { field, diagnostics } = walkDeclaration(source, "T", { surge: true });
		expect(diagnostics).toHaveLength(0);
		if (field.kind !== "object") throw new Error("expected an object");
		return new Map(
			field.fields.map((entry) => [entry.name, (entry.field as { length?: unknown }).length ?? undefined]),
		);
	}

	test("sets the count width on every kind that writes one", () => {
		const byName = lengths(
			`import { DataType } from "@rbxts/surge";
			interface T {
				s: DataType.Length<string, DataType.u8>;
				arr: DataType.Length<Array<number>, DataType.u16>;
				m: DataType.Length<Map<string, number>, DataType.u24>;
				set: DataType.Length<Set<string>, DataType.u8>;
				rec: DataType.Length<Record<string, number>, DataType.u16>;
				buf: DataType.Length<buffer, DataType.u8>;
				tup: DataType.Length<[string, ...number[]], DataType.u16>;
			}`,
		);
		expect([...byName.entries()].sort()).toEqual([
			["arr", "u16"],
			["buf", "u8"],
			["m", "u24"],
			["rec", "u16"],
			["s", "u8"],
			["set", "u8"],
			["tup", "u16"],
		]);
	});

	// Rule 4 of DataType brands in docs/coding-standards.md:
	// a fully defaulted brand has to encode exactly what the unbranded type
	// encodes, so it must leave no `length` behind for the emitter to act on.
	// An unbranded count is variable-length, which no width names, so a `u32`
	// width is a width like the others and not the default (Wire format 6.9).
	test("a u32 width is recorded, where an unbranded container records none", () => {
		const { field: branded } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { arr: DataType.Length<Array<string>, DataType.u32>; }`,
			"T",
			{ surge: true },
		);
		const { field: bare } = walkDeclaration("interface T { arr: Array<string>; }", "T", { surge: true });
		if (branded.kind !== "object" || bare.kind !== "object") throw new Error("expected objects");
		expect(branded.fields[0].field).toEqual({ kind: "array", element: { kind: "str" }, length: "u32" });
		expect(bare.fields[0].field).toEqual({ kind: "array", element: { kind: "str" } });
	});

	// The brand belongs to the container it wraps, not to the subtree under
	// it -- the one place it differs from `Packed<T>`.
	test("applies to the container it wraps and not to a nested one", () => {
		const { field } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { grid: DataType.Length<Array<Array<string>>, DataType.u16>; }`,
			"T",
			{ surge: true },
		);
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({
			kind: "array",
			length: "u16",
			element: { kind: "array", element: { kind: "str" } },
		});
	});

	test("composes with Packed<T> in either order", () => {
		const expected = {
			kind: "array",
			length: "u16",
			element: { kind: "object", fields: [{ name: "a", field: { kind: "bool", packed: true } }] },
		};
		const lengthOutside = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Inner { a: boolean; }
			interface T { p: DataType.Length<DataType.Packed<Array<Inner>>, DataType.u16>; }`,
			"T",
			{ surge: true },
		);
		const packedOutside = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Inner { a: boolean; }
			interface T { p: DataType.Packed<DataType.Length<Array<Inner>, DataType.u16>>; }`,
			"T",
			{ surge: true },
		);
		for (const { field, diagnostics } of [lengthOutside, packedOutside]) {
			expect(diagnostics).toHaveLength(0);
			if (field.kind !== "object") throw new Error("expected an object");
			expect(field.fields[0].field).toEqual(expected);
		}
	});

	test("a width that cannot hold a count is a diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { arr: DataType.Length<Array<string>, DataType.i16>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('not "DataType.i16"');
	});

	test("a type with no count of its own is a diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: DataType.Length<number, DataType.u16>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("writes no count");
	});

	// A width brand is a `number`, so TypeScript accepts a number literal
	// under `L`'s constraint, and only the walk rejects it.
	test("a number literal is a diagnostic that names Exact", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { s: DataType.Length<string, 8>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Exact<T, 8>"');
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({ kind: "str" });
	});

	// Transformer 4.17: the outer brand walks the inner one first, then sets
	// the container's count over it.
	test("of two length brands on one container, the outer one sets the count, with no diagnostic", () => {
		const byName = lengths(
			`import { DataType } from "@rbxts/surge";
			type Ids = DataType.Exact<DataType.Length<string[], DataType.u8>, 3>;
			type Ids8 = DataType.Length<string[], DataType.u8>;
			type Ids16 = DataType.Length<Ids8, DataType.u16>;
			type Code = DataType.Exact<DataType.Exact<string, 3>, 4>;
			type Two = DataType.Exact<string[], 2>;
			type Counted = DataType.Length<Two, DataType.u8>;
			type Three = DataType.Exact<Counted, 3>;
			interface T {
				exactOutside: DataType.Exact<DataType.Length<string[], DataType.u8>, 3>;
				lengthOutside: DataType.Length<DataType.Exact<string, 4>, DataType.u8>;
				twoLengths: DataType.Length<DataType.Length<string[], DataType.u8>, DataType.u16>;
				reAliased: Ids;
				aliasInside: DataType.Length<Ids8, DataType.u16>;
				twoLengthsReAliased: Ids16;
				twoExactsReAliased: Code;
				exactAroundBoth: Three;
			}`,
		);
		expect([...byName.entries()].sort()).toEqual([
			["aliasInside", "u16"],
			["exactAroundBoth", 3],
			["exactOutside", 3],
			["lengthOutside", "u8"],
			["reAliased", 3],
			["twoExactsReAliased", 4],
			["twoLengths", "u16"],
			["twoLengthsReAliased", "u16"],
		]);
	});

	// 4.17 replaces the count only where the outer brand applies.
	test("an Exact around a Length of a Map is Exact's diagnostic, and keeps the Length", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { m: DataType.Exact<DataType.Length<Map<string, number>, DataType.u8>, 3>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Exact" does not apply to a Map');
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toMatchObject({ kind: "dict", length: "u8" });
	});

	test("a number literal Exact cannot take is a diagnostic that does not name Exact", () => {
		for (const count of ["-1", "2.5"]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { s: DataType.Length<string, ${count}>; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain(`not "${count}"`);
			expect(diagnostics[0].message).not.toContain("DataType.Exact");
		}
	});

	test("Exact fixes the length on every kind that can promise one", () => {
		const byName = lengths(
			`import { DataType } from "@rbxts/surge";
			interface T {
				s: DataType.Exact<string, 8>;
				arr: DataType.Exact<Array<number>, 3>;
				buf: DataType.Exact<buffer, 16>;
				tup: DataType.Exact<[string, ...number[]], 2>;
			}`,
		);
		expect([...byName.entries()].sort()).toEqual([
			["arr", 3],
			["buf", 16],
			["s", 8],
			["tup", 2],
		]);
	});

	// The write side counts entries as it iterates them, so it cannot promise
	// a fixed number, and a mismatch would misread the rest of the buffer.
	test("Exact is a diagnostic on a Map, a Set, and a Record", () => {
		for (const container of ["Map<string, number>", "Set<string>", "Record<string, number>"]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { c: DataType.Exact<${container}, 4>; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain('"DataType.Exact"');
			expect(diagnostics[0].message).toContain("counts entries as it iterates");
		}
	});

	test("a negative or fractional Exact length is a diagnostic", () => {
		for (const count of ["-1", "2.5"]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { arr: DataType.Exact<Array<number>, ${count}>; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain("whole number that is not negative");
		}
	});

	// `N extends number` admits a width brand and `number` itself, and
	// neither names a length.
	test("an Exact length that is not a number literal is a diagnostic", () => {
		for (const [count, expected] of [
			["DataType.u8", '"DataType.Length<T, DataType.u8>"'],
			["number", 'not "number"'],
		]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { s: DataType.Exact<string, ${count}>; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain("must be a whole number literal");
			expect(diagnostics[0].message).toContain(expected);
		}
	});

	test("a width Length cannot take, as an Exact length, is a diagnostic that does not name Length", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { s: DataType.Exact<string, DataType.f32>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("must be a whole number literal");
		expect(diagnostics[0].message).not.toContain("DataType.Length");
	});

	test("Exact on a tuple with no rest element, or on a bit set, names Exact", () => {
		for (const [type, expected] of [
			["DataType.Exact<[string, number], 2>", "no rest element"],
			['DataType.Packed<{ s: DataType.Exact<Set<"a" | "b">, 2> }>', "one bit per value"],
		]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { p: ${type}; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain('"DataType.Exact" has nothing to set');
			expect(diagnostics[0].message).toContain(expected);
		}
	});

	test("Exact on a type with no length of its own is a diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: DataType.Exact<number, 4>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Exact"');
		expect(diagnostics[0].message).toContain("has no length");
	});

	// The inner type is walked before the width is checked, so a brand nested
	// on a bad inner type reports once per brand. Both messages name the brand
	// and the node is the same property either way, so the pair still reads.
	test("a nested brand on a type with no count reports once per brand", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: DataType.Length<DataType.Length<number, DataType.u16>, DataType.u8>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(2);
		for (const diagnostic of diagnostics) {
			expect(diagnostic.message).toContain('"DataType.Length"');
			expect(diagnostic.message).toContain("writes no count");
		}
	});

	test("a tuple with no rest element is a diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { tup: DataType.Length<[string, number], DataType.u16>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain("no rest element");
	});
});

describe("TypeWalker Vector2D<X, Y>, Vector3D<X, Y, Z> and Transform<X, Y, Z, R>", () => {
	/** The component widths each named field of `T` carries, `undefined` where it carries none. */
	function widths(source: string): Map<string, unknown> {
		const { field, diagnostics } = walkDeclaration(source, "T", { surge: true });
		expect(diagnostics).toHaveLength(0);
		if (field.kind !== "object") throw new Error("expected an object");
		return new Map(
			field.fields.map((entry) => {
				const carried = entry.field as { components?: unknown; position?: unknown };
				return [entry.name, carried.components ?? carried.position];
			}),
		);
	}

	test("sets the widths on a Vector2, a Vector3 and a CFrame's position", () => {
		const byName = widths(
			`import { DataType } from "@rbxts/surge";
			interface T {
				w: DataType.Vector2D<DataType.i16, DataType.u8>;
				v: DataType.Vector3D<DataType.u8, DataType.i16, DataType.u24>;
				c: DataType.Transform<DataType.i8, DataType.i32, DataType.u32>;
			}`,
		);
		expect(byName.get("w")).toEqual(["i16", "u8"]);
		expect(byName.get("v")).toEqual(["u8", "i16", "u24"]);
		expect(byName.get("c")).toEqual(["i8", "i32", "u32"]);
	});

	// `Y extends Width = X, Z extends Width = X`: both default to the first
	// argument, not to the one before them.
	test("a width left off defaults to the first", () => {
		const byName = widths(
			`import { DataType } from "@rbxts/surge";
			interface T {
				flat: DataType.Vector2D<DataType.i16>;
				one: DataType.Vector3D<DataType.u8>;
				two: DataType.Vector3D<DataType.u8, DataType.u16>;
			}`,
		);
		expect(byName.get("flat")).toEqual(["i16", "i16"]);
		expect(byName.get("one")).toEqual(["u8", "u8", "u8"]);
		expect(byName.get("two")).toEqual(["u8", "u16", "u8"]);
	});

	// Rule 4 of DataType brands in docs/coding-standards.md,
	// as for `Length<T, L>`: a fully defaulted brand has to leave no widths
	// behind for the emitter to act on.
	test("the default arguments leave the field identical to the unbranded one", () => {
		const { field: branded, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface T { w: DataType.Vector2D<DataType.f32>; v: DataType.Vector3D; c: DataType.Transform<DataType.f32>; d: DataType.Transform; e: DataType.Transform<DataType.Matrix>; }`,
			"T",
			{ surge: true },
		);
		const { field: bare } = walkDeclaration(
			"interface T { w: Vector2; v: Vector3; c: CFrame; d: CFrame; e: CFrame; }",
			"T",
			{
				surge: true,
			},
		);
		expect(diagnostics).toHaveLength(0);
		expect(branded).toEqual(bare);
	});

	// A re-alias carries no brand alias, so `getSurgeBrand` reads the widths
	// back out of the brand property instead.
	test("a re-alias resolves through the brand property", () => {
		const byName = widths(
			`import { DataType } from "@rbxts/surge";
			type Screen = DataType.Vector2D<DataType.u16>;
			type Cell = DataType.Vector3D<DataType.i16>;
			type Placement = DataType.Transform<DataType.i16, DataType.u8, DataType.u8>;
			interface T { w: Screen; v: Cell; c: Placement; }`,
		);
		expect(byName.get("w")).toEqual(["u16", "u16"]);
		expect(byName.get("v")).toEqual(["i16", "i16", "i16"]);
		expect(byName.get("c")).toEqual(["i16", "u8", "u8"]);
	});

	// Neither brand can wrap another -- each fixes its own value type -- so
	// `Packed` is the outermost of the pair however the composition is spelled.
	test("composes with Packed<T>, which is always the outer brand", () => {
		const direct = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface T { v: DataType.Packed<DataType.Vector3D<DataType.u8>>; }`,
			"T",
			{ surge: true },
		);
		const reAliased = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			type PackedCell = DataType.Packed<DataType.Vector3D<DataType.u8>>;
			interface T { v: PackedCell; }`,
			"T",
			{ surge: true },
		);
		for (const { field, diagnostics } of [direct, reAliased]) {
			expect(diagnostics).toHaveLength(0);
			if (field.kind !== "object") throw new Error("expected an object");
			expect(field.fields[0].field).toEqual({ kind: "vector3", components: ["u8", "u8", "u8"] });
		}
	});

	test("a Vector3D inside a Packed subtree keeps its widths", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Cell { a: boolean; v: DataType.Vector3D<DataType.u8>; }
			interface T { cell: DataType.Packed<Cell>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(0);
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({
			kind: "object",
			fields: [
				{ name: "a", field: { kind: "bool", packed: true } },
				{ name: "v", field: { kind: "vector3", components: ["u8", "u8", "u8"] } },
			],
		});
	});

	// A runtime function writes the packed CFrame's position, at a layout of its
	// own and only when the header does not already give it.
	test("a Transform's width inside a Packed subtree is a diagnostic", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface T { c: DataType.Packed<DataType.Transform<DataType.u8>>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Packed"');
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({ kind: "cframe", packed: true });
	});

	// Defaulted, it sets nothing, so there is nothing to conflict with.
	test("a defaulted Transform inside a Packed subtree is not", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface T { c: DataType.Packed<DataType.Transform>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(0);
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({ kind: "cframe", packed: true });
	});

	test("an argument that is not a width brand is a diagnostic", () => {
		for (const brand of ["Vector2D", "Vector3D", "Transform"]) {
			const { diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { v: DataType.${brand}<number>; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain(`"DataType.${brand}"'s component widths`);
		}
	});

	// A `Vector2`, a `Vector3` and a `CFrame` hold `f32` components, so an
	// `f64` one writes 4 bytes more and keeps nothing more. The width is
	// dropped, which leaves the unbranded field.
	test("f64 as a component width is a diagnostic, in any position", () => {
		const cases = [
			["Vector2D<DataType.f64>", "Vector2D", { kind: "vector2" }],
			["Vector3D<DataType.i16, DataType.f64>", "Vector3D", { kind: "vector3" }],
			["Transform<DataType.u8, DataType.u8, DataType.f64>", "Transform", { kind: "cframe" }],
		] as const;
		for (const [spelling, brand, expected] of cases) {
			const { field, diagnostics } = walkDeclaration(
				`import { DataType } from "@rbxts/surge"; interface T { v: DataType.${spelling}; }`,
				"T",
				{ surge: true },
			);
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].message).toContain(`"DataType.${brand}"`);
			expect(diagnostics[0].message).toContain(`"DataType.f64"`);
			if (field.kind !== "object") throw new Error("expected an object");
			expect(field.fields[0].field).toEqual(expected);
		}
	});
});

describe("TypeWalker Transform's rotation", () => {
	function property(type: string, declarations = ""): { field: Field; messages: string[] } {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; ${declarations} interface T { c: ${type}; }`,
			"T",
			{ surge: true },
		);
		if (field.kind !== "object") throw new Error("expected an object");
		return { field: field.fields[0].field, messages: diagnostics.map((diagnostic) => diagnostic.message) };
	}

	// The re-alias has no brand alias left, so the same arguments are read
	// back out of the brand property.
	test.each([
		["DataType.Transform", {}],
		["DataType.Transform<DataType.Matrix>", {}],
		["DataType.Transform<DataType.AxisAngle>", { rotation: "AxisAngle" }],
		["DataType.Transform<DataType.Quantized>", { rotation: "Quantized" }],
		["DataType.Transform<DataType.i16>", { position: ["i16", "i16", "i16"] }],
		["DataType.Transform<DataType.i16, DataType.Matrix>", { position: ["i16", "i16", "i16"] }],
		[
			"DataType.Transform<DataType.i16, DataType.Quantized>",
			{ position: ["i16", "i16", "i16"], rotation: "Quantized" },
		],
		[
			"DataType.Transform<DataType.i16, DataType.i32, DataType.AxisAngle>",
			{ position: ["i16", "i32", "i16"], rotation: "AxisAngle" },
		],
		[
			"DataType.Transform<DataType.i16, DataType.i32, DataType.u8, DataType.Quantized>",
			{ position: ["i16", "i32", "u8"], rotation: "Quantized" },
		],
		["DataType.Transform<DataType.f32, DataType.f32, DataType.f32, DataType.AxisAngle>", { rotation: "AxisAngle" }],
	])("%s sets the widths before the form, and the form", (type, expected) => {
		const walked = { field: { kind: "cframe", ...expected }, messages: [] };
		expect(property(type)).toEqual(walked);
		expect(property("Placement", `type Placement = ${type};`)).toEqual(walked);
	});

	test("an optional Transform is an optional of its form", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { c?: DataType.Transform<DataType.Quantized>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({
			kind: "optional",
			inner: { kind: "cframe", rotation: "Quantized" },
			packed: false,
		});
	});

	test("a generic type passes a form through", () => {
		const declarations =
			"interface Pose<R extends DataType.Matrix | DataType.AxisAngle | DataType.Quantized> { at: DataType.Transform<R> }";
		expect(property("Pose<DataType.AxisAngle>", declarations)).toEqual({
			field: { kind: "object", fields: [{ name: "at", field: { kind: "cframe", rotation: "AxisAngle" } }] },
			messages: [],
		});
	});

	test("generic types pass widths and a form through", () => {
		const declarations =
			"interface Narrow<W extends DataType.Width> { at: DataType.Transform<W, DataType.Quantized> }" +
			"interface Each<A extends DataType.Width, B extends DataType.Width, C extends DataType.Width> " +
			"{ at: DataType.Transform<A, B, C, DataType.AxisAngle> }";
		const at = (field: object) => ({
			field: { kind: "object", fields: [{ name: "at", field: { kind: "cframe", ...field } }] },
			messages: [],
		});
		expect(property("Narrow<DataType.i16>", declarations)).toEqual(
			at({ position: ["i16", "i16", "i16"], rotation: "Quantized" }),
		);
		expect(property("Each<DataType.i16, DataType.u8, DataType.i32>", declarations)).toEqual(
			at({ position: ["i16", "u8", "i32"], rotation: "AxisAngle" }),
		);
	});

	test.each([
		["DataType.Transform<DataType.Matrix>", {}],
		["DataType.Transform<DataType.AxisAngle>", { rotation: "AxisAngle" }],
		["DataType.Transform<DataType.Quantized>", { rotation: "Quantized" }],
	])("%s keeps its form inside a Packed subtree", (type, expected) => {
		expect(property(`DataType.Packed<${type}>`)).toEqual({
			field: { kind: "cframe", packed: true, ...expected },
			messages: [],
		});
	});

	test("a width beside a form inside a Packed subtree is a diagnostic, and the form stays", () => {
		const { field, messages } = property("DataType.Packed<DataType.Transform<DataType.i16, DataType.Quantized>>");
		expect(messages).toEqual([
			expect.stringContaining(
				`"DataType.Transform"'s widths have nothing to set on a CFrame inside "DataType.Packed"`,
			),
		]);
		expect(field).toEqual({ kind: "cframe", packed: true, rotation: "Quantized" });
	});

	test.each([
		["DataType.Transform<DataType.Quantized, DataType.i16>", { rotation: "Quantized" }],
		["DataType.Transform<DataType.Quantized, DataType.i16, DataType.i16>", { rotation: "Quantized" }],
		[
			"DataType.Transform<DataType.i16, DataType.Quantized, DataType.i16>",
			{ position: ["i16", "i16", "i16"], rotation: "Quantized" },
		],
		["DataType.Transform<DataType.AxisAngle, DataType.Quantized>", { rotation: "AxisAngle" }],
		["DataType.Transform<DataType.Matrix, DataType.Matrix>", {}],
		[
			"DataType.Transform<DataType.i16, DataType.i16, DataType.Quantized, DataType.AxisAngle>",
			{ position: ["i16", "i16", "i16"], rotation: "Quantized" },
		],
		[
			"DataType.Transform<DataType.i16, DataType.AxisAngle, DataType.i16>",
			{ position: ["i16", "i16", "i16"], rotation: "AxisAngle" },
		],
	])("%s is a diagnostic, for what follows the form", (type, expected) => {
		const walked = {
			field: { kind: "cframe", ...expected },
			messages: [expect.stringContaining(`"DataType.Transform"'s arguments end at the form of the rotation`)],
		};
		expect(property(type)).toEqual(walked);
		expect(property("Placement", `type Placement = ${type};`)).toEqual(walked);
	});

	test("a Transform whose form is a union of forms is a diagnostic", () => {
		const { field, messages } = property("DataType.Transform<DataType.AxisAngle | DataType.Quantized>");
		expect(messages).toEqual([
			expect.stringContaining(`"DataType.Transform"'s last argument must be one form of the rotation`),
		]);
		expect(field).toEqual({ kind: "cframe" });
	});

	// Walked as the object it is declared as, a form holds one literal and no
	// bytes, so the `CFrame` it was meant for would vanish from the payload.
	test.each([
		["DataType.Matrix", "DataType.Matrix"],
		["DataType.AxisAngle", "DataType.AxisAngle"],
		["DataType.Quantized", "DataType.Quantized"],
		["DataType.AxisAngle | DataType.Quantized", "DataType.AxisAngle"],
		["CFrame & DataType.Quantized", "DataType.Quantized"],
		["DataType.Transform<DataType.i16> & DataType.Quantized", "DataType.Quantized"],
		["DataType.Quantized[]", "DataType.Quantized"],
		["DataType.Quantized | undefined", "DataType.Quantized"],
		["DataType.Packed<DataType.Quantized>", "DataType.Quantized"],
		["Partial<DataType.Quantized>", "DataType.AxisAngle"],
	])("a property typed %s is a diagnostic that spells the Transform", (type, form) => {
		const { messages } = property(type);
		expect(messages).toEqual([
			expect.stringContaining("is a form of a CFrame's rotation, not the type of a value"),
		]);
		expect(messages[0]).toContain(`"DataType.Transform<${form}>"`);
	});

	// A tagged union reads each variant's properties itself, so a form on one
	// variant would become a field of it, and its `CFrame` would keep the
	// default form.
	test.each([
		"(Move & DataType.Quantized) | Stop",
		"(Move & DataType.Quantized) | Stop | undefined",
		"DataType.Packed<(Move & DataType.Quantized) | Stop>",
		"DataType.Packed<(Move & DataType.Quantized) | Stop | undefined>",
		"((Move & DataType.Quantized) | Stop) & { extra: number }",
		"Readonly<Move & DataType.Quantized> | Stop",
		"Turn | Stop",
		"DataType.Guarded<(Move & DataType.Quantized) | Stop, 'pose'>",
		"(DataType.Guarded<Move, 'move'> & DataType.Quantized) | Stop",
	])("a tagged union with a form on a variant, %s, is a diagnostic", (type) => {
		const { messages } = property(
			type,
			`interface Move { k: "move"; at: CFrame }
			interface Stop { k: "stop"; why: string }
			interface Turn extends Move, DataType.Quantized {}`,
		);
		expect(messages).toEqual([
			expect.stringContaining(`"DataType.Quantized" is a form of a CFrame's rotation, not the type of a value`),
		]);
	});

	// A guard on a primitive is read past what an intersection adds to it.
	test.each([
		"DataType.Guarded<number, 'n'> & DataType.Quantized",
		"DataType.Guarded<number | string, 'n'> & DataType.Quantized",
		"DataType.Guarded<CFrame, 'n'> & DataType.Quantized",
	])("a guarded type with a form added, %s, is a diagnostic", (type) => {
		const { messages } = property(type);
		expect(messages).toEqual([
			expect.stringContaining(`"DataType.Quantized" is a form of a CFrame's rotation, not the type of a value`),
		]);
	});

	test("a user's own type with a property of the marker's name is an object", () => {
		expect(property('{ _surge_rotation: "Quantized" }')).toEqual({
			field: {
				kind: "object",
				fields: [{ name: "_surge_rotation", field: { kind: "literalConst", value: "Quantized" } }],
			},
			messages: [],
		});
	});
});

describe("DataType.Transform's declaration", () => {
	/** The type errors of one property of the type `type`. */
	function typeErrors(type: string, declarations = ""): string[] {
		const { program, sourceFile, cleanup } = createFixtureProgram(
			`import { DataType } from "@rbxts/surge"; ${declarations} export interface T { c: ${type}; }`,
			{ surge: true },
		);
		try {
			return program
				.getSemanticDiagnostics(sourceFile)
				.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n"));
		} finally {
			cleanup();
		}
	}

	test.each([
		"DataType.Transform",
		"DataType.Transform<DataType.AxisAngle>",
		"DataType.Transform<DataType.Quantized>",
		"DataType.Transform<DataType.i16>",
		"DataType.Transform<DataType.i16, DataType.Quantized>",
		"DataType.Transform<DataType.i16, DataType.i32, DataType.AxisAngle>",
		"DataType.Transform<DataType.i16, DataType.i32, DataType.u8, DataType.Quantized>",
	])("%s passes the type check", (type) => {
		expect(typeErrors(type)).toEqual([]);
	});

	// A type parameter in each place an argument can take one. A constraint that
	// depended on an earlier argument would refuse these, since it has no
	// answer until the parameter is known.
	test.each([
		"<W extends DataType.Width>{ c: DataType.Transform<W> }",
		"<W extends DataType.Width>{ c: DataType.Transform<W, DataType.Quantized> }",
		"<W extends DataType.Width>{ c: DataType.Transform<W, DataType.i16> }",
		"<W extends DataType.Width>{ c: DataType.Transform<W, W, W, DataType.Quantized> }",
		"<A extends DataType.Width, B extends DataType.Width, C extends DataType.Width>{ c: DataType.Transform<A, B, C> }",
		"<A extends DataType.Width, B extends DataType.Width, C extends DataType.Width>{ c: DataType.Transform<A, B, C, DataType.AxisAngle> }",
		"<R extends DataType.Matrix | DataType.AxisAngle | DataType.Quantized>{ c: DataType.Transform<R> }",
		"<R extends DataType.Matrix | DataType.AxisAngle | DataType.Quantized>{ c: DataType.Transform<DataType.i16, R> }",
	])("a generic type %s passes the type check", (declaration) => {
		const split = declaration.indexOf("{");
		expect(
			typeErrors("string", `interface Generic${declaration.slice(0, split)} ${declaration.slice(split)}`),
		).toEqual([]);
	});

	// The walk reports these ("what follows the form"): the type check does not.
	test.each([
		"DataType.Transform<DataType.Quantized, DataType.i16>",
		"DataType.Transform<DataType.i16, DataType.Quantized, DataType.i16>",
		"DataType.Transform<DataType.AxisAngle, DataType.Quantized>",
	])("%s passes the type check, and the walk reports it", (type) => {
		expect(typeErrors(type)).toEqual([]);
	});

	test.each([
		[
			"a fourth argument that is not a form",
			"DataType.Transform<DataType.i16, DataType.i16, DataType.i16, DataType.i16>",
		],
		[
			"a fifth argument",
			"DataType.Transform<DataType.i16, DataType.i16, DataType.i16, DataType.Quantized, DataType.Quantized>",
		],
	])("%s fails the type check", (_name, type) => {
		expect(typeErrors(type)).toHaveLength(1);
	});
});

describe("TypeWalker Width", () => {
	test("a type over widths walks to the width it is instantiated with", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			interface Sample<W extends DataType.Width> { x: W; y: W; }
			interface T { s: Sample<DataType.i16>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "s",
					field: {
						kind: "object",
						fields: [
							{ name: "x", field: { kind: "num", width: "i16" } },
							{ name: "y", field: { kind: "num", width: "i16" } },
						],
					},
				},
			],
		});
	});

	test("a property typed as the union itself is a diagnostic that names the widths", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { w: DataType.Width; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Width" is the union of the number widths');
		expect(diagnostics[0].message).toContain('"DataType.u8"');
		expect(diagnostics[0].node.getText()).toBe("w: DataType.Width;");
	});

	test("an optional property typed as the union is the same diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { w?: DataType.Width; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Width" is the union of the number widths');
	});

	test("the union as a Length width is Length's own diagnostic", () => {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { s: DataType.Length<string, DataType.Width>; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain(`"DataType.Length"'s second argument must be`);
	});
});

describe("TypeWalker Range<Min, Max, W>", () => {
	/** The field a one-property `T` walks its property `n` to, with no diagnostic expected. */
	function rangeField(type: string): Field {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: ${type}; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		if (field.kind !== "object") throw new Error("expected an object");
		return field.fields[0].field;
	}

	/** The diagnostics a one-property `T` reports for its property `n`. */
	function rangeDiagnostics(type: string): string[] {
		const { diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { n: ${type}; }`,
			"T",
			{ surge: true },
		);
		return diagnostics.map((diagnostic) => diagnostic.message);
	}

	// Wire format 4.16: unsigned when neither bound is negative, signed
	// otherwise, and f64 past 32 bits. Each row sits on a width's edge.
	test.each([
		[0, 255, "u8"],
		[0, 256, "u16"],
		[0, 65535, "u16"],
		[0, 65536, "u24"],
		[0, 16777216, "u32"],
		[0, 4294967295, "u32"],
		[0, 4294967296, "f64"],
		[-1, 1, "i8"],
		[-128, 127, "i8"],
		[-128, 128, "i16"],
		[-129, 0, "i16"],
		[-32769, 0, "i24"],
		[-8388609, 0, "i32"],
		[-2147483649, 0, "f64"],
	])("Range<%d, %d> narrows to %s and records the range", (min, max, width) => {
		expect(rangeField(`DataType.Range<${min}, ${max}>`)).toEqual({
			kind: "num",
			width,
			range: { min, max, whole: true },
		});
	});

	test("an explicit width is kept, and only a float width admits fractions", () => {
		expect(rangeField("DataType.Range<0, 10, DataType.u16>")).toEqual({
			kind: "num",
			width: "u16",
			range: { min: 0, max: 10, whole: true },
		});
		expect(rangeField("DataType.Range<-0.5, 0.5, DataType.f32>")).toEqual({
			kind: "num",
			width: "f32",
			range: { min: -0.5, max: 0.5, whole: false },
		});
	});

	// A re-alias has lost the brand alias, so the Range and its width are
	// read from its brand property.
	test("a re-alias of a Range with a width brand resolves to the Range", () => {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge";
			type Health = DataType.Range<0, 100, DataType.u8>;
			interface T { n: Health; }`,
			"T",
			{ surge: true },
		);
		expect(diagnostics).toEqual([]);
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toEqual({ kind: "num", width: "u8", range: { min: 0, max: 100, whole: true } });
	});

	test("a Record keyed by a Range keeps the range on its key", () => {
		expect(rangeField("Record<DataType.Range<0, 10>, number>")).toEqual({
			kind: "dict",
			key: { kind: "num", width: "u8", range: { min: 0, max: 10, whole: true } },
			value: { kind: "num", width: "f64" },
			source: "record",
		});
	});

	test("a fractional bound is a diagnostic unless the width is a float", () => {
		const messages = [
			...rangeDiagnostics("DataType.Range<0, 0.5>"),
			...rangeDiagnostics("DataType.Range<0, 2.5, DataType.u8>"),
		];
		expect(messages).toHaveLength(2);
		for (const message of messages) {
			expect(message).toContain("holds whole numbers, so its bounds must be whole numbers");
		}
	});

	test("a range the explicit width cannot hold is a diagnostic, not a silent widening", () => {
		const messages = rangeDiagnostics("DataType.Range<0, 300, DataType.u8>");
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain('"DataType.u8" cannot hold every value');
		expect(rangeDiagnostics("DataType.Range<-129, 0, DataType.i8>")).toHaveLength(1);
		expect(rangeDiagnostics("DataType.Range<-1, 0, DataType.u16>")).toHaveLength(1);
	});

	test("a minimum above the maximum is a diagnostic", () => {
		const messages = rangeDiagnostics("DataType.Range<10, 0>");
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("minimum 10 is greater than its maximum 0");
	});

	test("a bound that is not a number literal is a diagnostic", () => {
		const messages = rangeDiagnostics("DataType.Range<0, number>");
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("bounds must each be a number literal");
	});

	// A width brand is a `number`, so a width put first type-checks, with
	// the bounds as `Max` and `W`.
	test("a width put first is a diagnostic that spells the order, with that width", () => {
		for (const [type, expected] of [
			["DataType.Range<number, 0, 100>", '"DataType.Range<0, 100>"'],
			["DataType.Range<DataType.u16, 0, 1000>", '"DataType.Range<0, 1000, DataType.u16>"'],
		]) {
			const messages = rangeDiagnostics(type);
			expect(messages).toHaveLength(1);
			expect(messages[0]).toContain("bounds first and its width last");
			expect(messages[0]).toContain(expected);
		}
	});

	test("a bound that is not a number literal and a bad width are reported together", () => {
		const messages = rangeDiagnostics("DataType.Range<0, number, 5>");
		expect(messages).toHaveLength(2);
		expect(messages[0]).toContain("bounds must each be a number literal");
		expect(messages[1]).toContain('width must be "number"');
	});

	test("a width that is neither number nor a width brand is a diagnostic", () => {
		const messages = rangeDiagnostics("DataType.Range<0, 10, 5>");
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain('width must be "number" or one of the "DataType" number widths');
	});
});

describe("TypeWalker bit sets inside Packed<T>", () => {
	function packedProperty(type: string): { field: Field; messages: string[] } {
		const { field, diagnostics } = walkDeclaration(
			`import { DataType } from "@rbxts/surge"; interface T { p: DataType.Packed<{ s: ${type} }>; }`,
			"T",
			{ surge: true },
		);
		if (field.kind !== "object") throw new Error("expected an object");
		const inner = field.fields[0].field;
		if (inner.kind !== "object") throw new Error("expected an object");
		return { field: inner.fields[0].field, messages: diagnostics.map((diagnostic) => diagnostic.message) };
	}

	test("a Set of literal values is one bit per member, in canonical literal order", () => {
		expect(packedProperty(`Set<"west" | "east" | 2 | true>`)).toEqual({
			field: { kind: "bitSet", members: [true, 2, "east", "west"] },
			messages: [],
		});
		expect(packedProperty(`ReadonlySet<"only">`)).toEqual({
			field: { kind: "bitSet", members: ["only"] },
			messages: [],
		});
	});

	// `Packed<T>` covers its whole subtree, so the set need not be a direct property.
	test("a Set of literal values anywhere in the subtree is a bit set", () => {
		expect(packedProperty(`Array<Set<"a" | "b">>`).field).toEqual({
			kind: "array",
			element: { kind: "bitSet", members: ["a", "b"] },
		});
	});

	test("a Set of anything else keeps its count", () => {
		expect(packedProperty("Set<string>").field).toMatchObject({ kind: "dict", source: "set" });
		expect(packedProperty(`Set<"a" | undefined>`).field).toMatchObject({ kind: "dict", source: "set" });
	});

	test("a Set of literal values outside Packed<T> keeps its count", () => {
		const { field } = walkDeclaration(`interface T { s: Set<"a" | "b">; }`, "T", { surge: true });
		if (field.kind !== "object") throw new Error("expected an object");
		expect(field.fields[0].field).toMatchObject({ kind: "dict", source: "set" });
	});

	test("an enum Set inside Packed<T> keeps its count", () => {
		expect(packedProperty("Set<Enum.SortOrder>").field).toMatchObject({ kind: "dict", source: "set" });
	});

	test("a Length on a bit set is a diagnostic", () => {
		const { field, messages } = packedProperty(`DataType.Length<Set<"a" | "b">, DataType.u8>`);
		expect(messages).toHaveLength(1);
		expect(messages[0]).toContain("nothing to set on a Set of literal values");
		expect(field).toEqual({ kind: "bitSet", members: ["a", "b"] });
	});
});

describe("TypeWalker brands with properties added to them", () => {
	const walkBrand = (source: string): ReturnType<typeof walkDeclaration> =>
		walkDeclaration(`import { DataType } from "@rbxts/surge";\n${source}`, "T", { surge: true });

	// A brand encodes the type it wraps. A property that an intersection or an
	// `extends` adds to a table-shaped type would be dropped from the bytes.
	test.each([
		[
			"an intersection with a packed object",
			"interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags> & { coins: number }; }",
		],
		[
			"a re-aliased intersection with a packed object",
			"interface Flags { a: boolean; } type Save = DataType.Packed<Flags> & { coins: number }; interface T { s: Save; }",
		],
		[
			"an interface that extends a packed object",
			"interface Flags { a: boolean; } interface Save extends DataType.Packed<Flags> { coins: number; } interface T { s: Save; }",
		],
		[
			"an interface that extends a re-aliased packed object",
			"interface Flags { a: boolean; } type PackedFlags = DataType.Packed<Flags>; interface Save extends PackedFlags { coins: number; } interface T { s: Save; }",
		],
		[
			"an optional added property",
			"interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags> & { coins?: number }; }",
		],
		[
			"a literal added to an object",
			'interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags> & { readonly __brand: "Save" }; }',
		],
		[
			"a property merged into one the object has",
			"interface T { s: DataType.Packed<{ inner: { a: boolean } }> & { inner: { coins: number } }; }",
		],
		[
			"a property merged deeper as optional",
			"interface T { s: DataType.Packed<{ inner: { a: boolean } }> & { inner: { coins?: number } }; }",
		],
		[
			"an index signature added to a packed object",
			"interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags> & Record<string, boolean>; }",
		],
		[
			"an interface that extends a packed object with an index signature",
			"interface Flags { a: boolean; } interface Save extends DataType.Packed<Flags> { [key: string]: boolean; } interface T { s: Save; }",
		],
	])("%s is reported", (_name, source) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("encodes only the type it wraps"),
		]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob" } }] });
	});

	test("the diagnostic names each added property and the brand", () => {
		const { diagnostics } = walkBrand(
			"interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags> & { coins: number; gems: number }; }",
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('"DataType.Packed"');
		expect(diagnostics[0].message).toContain('"coins", "gems"');
	});

	// A number, a string, a boolean or a Roblox datatype holds no properties
	// of its own at run time, so an added property is either a marker that
	// names the value's type, or a mistake that reads as data.
	test.each([
		["a width brand", "interface T { s: DataType.u8 & { coins: number }; }"],
		["a range", "interface T { s: DataType.Range<0, 10, DataType.u8> & { coins: number }; }"],
		["a counted string", "interface T { s: DataType.Length<string, DataType.u8> & { coins: number }; }"],
		["a packed boolean", "interface T { s: DataType.Packed<boolean> & { coins: number }; }"],
		["a Vector3D", "interface T { s: DataType.Vector3D<DataType.i16> & { tag: string }; }"],
		["a Vector2D", "interface T { s: DataType.Vector2D<DataType.i16> & { tag: string }; }"],
		["a Transform", "interface T { s: DataType.Transform<DataType.i16> & { tag: string }; }"],
		["a quantized Transform", "interface T { s: DataType.Transform<DataType.Quantized> & { tag: string }; }"],
		[
			"an interface that extends a Vector3D",
			"interface V extends DataType.Vector3D<DataType.i16> { tag: string; } interface T { s: V; }",
		],
		["a union of literals", 'interface T { s: DataType.u8 & { kind: "a" | "b" }; }'],
		["a boolean", "interface T { s: DataType.u8 & { flag: boolean }; }"],
	])("a property that is not a marker on %s is reported", (_name, source) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("holds no properties of its own"),
		]);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob" } }] });
	});

	test.each([
		[
			"a string literal",
			'interface T { s: DataType.u32 & { readonly __brand: "PlayerId" }; }',
			{ kind: "num", width: "u32" },
		],
		[
			"an optional never",
			"interface T { s: DataType.u32 & { readonly __brand?: never }; }",
			{ kind: "num", width: "u32" },
		],
		[
			"a unique symbol",
			"declare const brand: unique symbol; interface T { s: DataType.u32 & { readonly [brand]: typeof brand }; }",
			{ kind: "num", width: "u32" },
		],
		[
			"a number literal on a range",
			"interface T { s: DataType.Range<0, 10, DataType.u8> & { readonly __unit: 1 }; }",
			{ kind: "num", width: "u8", range: { min: 0, max: 10, whole: true } },
		],
		[
			"a string literal on a Vector3D",
			'interface T { s: DataType.Vector3D<DataType.i16> & { readonly __space: "world" }; }',
			{ kind: "vector3", components: ["i16", "i16", "i16"] },
		],
		[
			"a string literal on a counted string",
			'interface T { s: DataType.Length<string, DataType.u8> & { readonly __brand: "Name" }; }',
			{ kind: "str", length: "u8" },
		],
	])("a marker of %s on a primitive or datatype brand walks as the brand", (_name, source, expected) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: expected }] });
	});

	test.each([
		[
			"the properties inside the brand",
			"interface Flags { a: boolean; } interface T { s: DataType.Packed<Flags & { coins: number }>; }",
		],
		[
			"an interface that extends a brand and adds nothing",
			"interface Flags { a: boolean; } interface Save extends DataType.Packed<Flags> {} interface T { s: Save; }",
		],
		[
			"a readonly packed object",
			"interface Flags { a: boolean; } interface T { s: Readonly<DataType.Packed<Flags>>; }",
		],
		["an exact tuple of objects", "interface A { a: number; } interface T { s: DataType.Exact<[A, ...A[]], 2>; }"],
		["a counted Map of itself", "type M = DataType.Length<Map<string, M>, DataType.u8>; interface T { s: M; }"],
		["a counted Record", "interface T { s: DataType.Length<Record<string, number>, DataType.u8>; }"],
		[
			"a counted Record of itself",
			"type R = DataType.Length<Record<string, R>, DataType.u8>; interface T { s: R; }",
		],
		["a counted array", "interface T { s: DataType.Length<string[], DataType.u8>; }"],
	])("%s is not reported", (_name, source) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(0);
		expect(field.kind).toBe("object");
	});
	// `Guarded` changes no byte and is walked by 4.18, which keeps what a
	// type adds to it. A brand under or over it still encodes only its base.
	test.each([
		[
			"a packed object under a guard",
			'interface Flags { a: boolean; } interface T { s: DataType.Guarded<DataType.Packed<Flags>, "k"> & { coins: number }; }',
			"encodes only the type it wraps",
		],
		[
			"a packed guarded object",
			'interface Flags { a: boolean; } interface T { s: DataType.Packed<DataType.Guarded<Flags, "k">> & { coins: number }; }',
			"encodes only the type it wraps",
		],
		[
			"an interface that extends a guarded packed object",
			'interface Flags { a: boolean; } interface Save extends DataType.Guarded<DataType.Packed<Flags>, "k"> { coins: number; } interface T { s: Save; }',
			"encodes only the type it wraps",
		],
		[
			"a guarded width",
			'interface T { s: DataType.Guarded<DataType.u8, "k"> & { coins: number }; }',
			"holds no properties of its own",
		],
	])("%s with an added property is reported", (_name, source, message) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain(message);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob", guards: ["k"] } }] });
	});

	test("a marker on a guarded width walks as the width, with the guard", () => {
		const { field, diagnostics } = walkBrand(
			'interface T { s: DataType.Guarded<DataType.u8, "k"> & { readonly __brand: "Id" }; }',
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [{ name: "s", field: { kind: "num", width: "u8", guards: ["k"] } }],
		});
	});

	test("a property added to a guarded object is kept, as 4.18 walks it", () => {
		const { field, diagnostics } = walkBrand(
			'interface Flags { a: boolean; } interface T { s: DataType.Guarded<Flags, "k"> & { coins: number }; }',
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "s",
					field: {
						kind: "object",
						fields: [
							{ name: "a", field: { kind: "bool", packed: false } },
							{ name: "coins", field: { kind: "num", width: "f64" } },
						],
						guards: ["k"],
					},
				},
			],
		});
	});
	// An array, a tuple, a Map, a Set or a Record is written as its elements
	// or entries, with no named fields, so a property added to one has
	// nowhere to go, and a marker is allowed as on a primitive.
	test.each([
		["a counted array", "interface T { s: DataType.Length<string[], DataType.u8> & { coins: number }; }"],
		["an exact array", "interface T { s: DataType.Exact<string[], 2> & { coins: number }; }"],
		["a counted Map", "interface T { s: DataType.Length<Map<string, number>, DataType.u8> & { coins: number }; }"],
		["a packed array", "interface A { a: boolean; } interface T { s: DataType.Packed<A[]> & { coins: number }; }"],
		[
			"a composition of brands",
			"interface A { a: boolean; } interface T { s: DataType.Length<DataType.Packed<A[]>, DataType.u8> & { coins: number }; }",
		],
	])("a property that is not a marker on %s is reported", (_name, source) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("which has no named fields in the bytes"),
		]);
		expect(diagnostics[0].message).not.toContain("inside the object the brand wraps");
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob" } }] });
	});

	// An index signature cannot be a marker: it names no one value.
	test.each([
		["a width brand", "interface T { s: DataType.u8 & Record<string, number>; }"],
		[
			"a counted Record, merged into its own",
			"interface T { s: DataType.Length<Record<string, number>, DataType.u8> & Record<string, 1>; }",
		],
	])("an index signature added to %s is reported as one", (_name, source) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("an index signature cannot be a marker"),
		]);
		expect(diagnostics[0].message).toContain('"[key: string]"');
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob" } }] });
	});

	const packedFlags = { kind: "object", fields: [{ name: "a", field: { kind: "bool", packed: true } }] };

	// `Packed<T | undefined>` reduces to `T & { _surge_packed?: ... }`, so its
	// properties are `T`'s, which the base `T | undefined` does not list.
	test.each([
		[
			"an optional object",
			"interface F { a: boolean } interface T { s: DataType.Packed<F | undefined> }",
			{ kind: "optional", inner: packedFlags, packed: true },
		],
		[
			"an optional object through a generic alias",
			"interface F { a: boolean } type Slot<X> = DataType.Packed<X>; interface T { s: Slot<F | undefined> }",
			{ kind: "optional", inner: packedFlags, packed: true },
		],
		[
			"an optional property's type",
			'interface F { a: boolean } interface Save { flags?: F } interface T { s: DataType.Packed<Save["flags"]> }',
			{ kind: "optional", inner: packedFlags, packed: true },
		],
		[
			"an optional string",
			"interface T { s: DataType.Packed<string | undefined> }",
			{ kind: "optional", inner: { kind: "str" }, packed: true },
		],
		[
			"an optional number",
			"interface T { s: DataType.Packed<number | undefined> }",
			{ kind: "optional", inner: { kind: "num", width: "f64" }, packed: true },
		],
		[
			"an optional array",
			"interface F { a: boolean } interface T { s: DataType.Packed<F[] | undefined> }",
			{ kind: "optional", inner: { kind: "array", element: packedFlags }, packed: true },
		],
		[
			"an optional tagged union",
			'interface A { k: "a"; a: boolean } interface B { k: "b"; b: number } interface T { s: DataType.Packed<A | B | undefined> }',
			{
				kind: "optional",
				inner: {
					kind: "taggedUnion",
					tagKey: "k",
					packed: true,
					variants: [
						{ tagValue: "a", fields: [{ name: "a", field: { kind: "bool", packed: true } }] },
						{ tagValue: "b", fields: [{ name: "b", field: { kind: "num", width: "f64" } }] },
					],
				},
				packed: true,
			},
		],
		[
			"an optional guarded object",
			'interface F { a: boolean } interface T { s: DataType.Packed<DataType.Guarded<F, "k"> | undefined> }',
			{ kind: "optional", inner: { ...packedFlags, guards: ["k"] }, packed: true, guards: ["k"] },
		],
	])("a brand over %s adds nothing", (_name, source, expected) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: expected }] });
	});

	// A brand's own marker, or a marker a branded base carries, is no data:
	// what decides is the primitive, Roblox type or collection beside it.
	test.each([
		[
			"a packed width",
			'interface T { s: DataType.Packed<DataType.u8> & { readonly __brand: "Id" } }',
			{ kind: "num", width: "u8" },
		],
		[
			"a quantized Transform",
			'interface T { s: DataType.Transform<DataType.i16, DataType.Quantized> & { readonly __brand: "Pose" } }',
			{ kind: "cframe", position: ["i16", "i16", "i16"], rotation: "Quantized" },
		],
		[
			"a counted guarded string",
			'interface T { s: DataType.Length<DataType.Guarded<string, "g">, DataType.u8> & { readonly __brand: "X" } }',
			{ kind: "str", guards: ["g"], length: "u8" },
		],
		[
			"a counted array",
			'interface T { s: DataType.Length<string[], DataType.u8> & { readonly __brand: "Ids" } }',
			{ kind: "array", element: { kind: "str" }, length: "u8" },
		],
		[
			"a counted readonly array",
			'interface T { s: DataType.Length<ReadonlyArray<string>, DataType.u8> & { readonly __b: "x" } }',
			{ kind: "array", element: { kind: "str" }, length: "u8" },
		],
		[
			"an exact array",
			"interface T { s: DataType.Exact<string[], 2> & { readonly __brand?: never } }",
			{ kind: "array", element: { kind: "str" }, length: 2 },
		],
		[
			"a counted Map",
			'interface T { s: DataType.Length<Map<string, number>, DataType.u8> & { readonly __brand: "M" } }',
			{ kind: "dict", key: { kind: "str" }, value: { kind: "num", width: "f64" }, source: "map", length: "u8" },
		],
		[
			"a counted Record",
			'interface T { s: DataType.Length<Record<string, number>, DataType.u8> & { readonly __b: "x" } }',
			{
				kind: "dict",
				key: { kind: "str" },
				value: { kind: "num", width: "f64" },
				source: "record",
				length: "u8",
			},
		],
		[
			"an exact tuple",
			'interface A { a: number } interface T { s: DataType.Exact<[A, ...A[]], 2> & { readonly __b: "x" } }',
			{
				kind: "tuple",
				fixed: [{ kind: "object", fields: [{ name: "a", field: { kind: "num", width: "f64" } }] }],
				rest: { kind: "object", fields: [{ name: "a", field: { kind: "num", width: "f64" } }] },
				length: 2,
			},
		],
		[
			"a packed Set of literals",
			'interface T { s: DataType.Packed<Set<"a" | "b">> & { readonly __b: "x" } }',
			{ kind: "bitSet", members: ["a", "b"] },
		],
	])("a marker on %s walks as the brand", (_name, source, expected) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: expected }] });
	});

	test("a marker on a counted string with a marker of its own is not reported by this rule", () => {
		// The branded string walks as an object of its methods, reported by
		// other rules, as it was before this rule.
		const { diagnostics } = walkBrand(
			'type Name = string & { readonly __n: "N" }; interface T { s: DataType.Length<Name, DataType.u8> & { readonly __brand: "X" } }',
		);
		for (const diagnostic of diagnostics) {
			expect(diagnostic.message).not.toMatch(/holds no properties of its own|encodes only the type it wraps/);
		}
	});

	// An object whose properties are all literals is still an object, and a
	// union of guarded objects is a union of objects.
	test.each([
		[
			"a union of guarded objects",
			'interface A { k: "a" } interface B { k: "b" } interface T { s: DataType.Packed<DataType.Guarded<A, "x"> | DataType.Guarded<B, "y">> & { readonly v: 1 } }',
		],
		["an object of literals", 'interface T { s: DataType.Packed<{ k: "a" } & { t: "b" }> & { readonly v: 1 } }'],
		[
			"a union of an object and a string",
			'interface T { s: DataType.Packed<{ k: "a" } | string> & { readonly v: 1 } }',
		],
		[
			"a union of an object and an array of it",
			"interface F { a: boolean } interface T { s: DataType.Packed<F | F[]> & { readonly v: 1 } }",
		],
		[
			"a union of guarded objects, with a property that is not a marker",
			'interface A { k: "a" } interface B { k: "b" } interface T { s: DataType.Packed<DataType.Guarded<A, "x"> | DataType.Guarded<B, "y">> & { coins: number } }',
		],
	])("a property added to %s is reported as on an object", (_name, source) => {
		const { diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("encodes only the type it wraps"),
		]);
		expect(diagnostics[0].message).toMatch(/(adds|changes) "(v|coins)"( to it)?, which/);
	});

	test("a symbol marker on an object names the spelling that compiles inside it", () => {
		const { diagnostics } = walkBrand(
			"declare const sym: unique symbol; interface Flags { a: boolean } interface T { s: DataType.Packed<Flags> & { readonly [sym]: typeof sym } }",
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0].message).toContain('readonly __brand: \\"Save\\"');
		// A symbol inside the object is a field that cannot be encoded.
		expect(diagnostics[0].message).not.toContain("coins");
	});

	// `getPropertiesOfType` on a union lists only the properties every member
	// has, so each member is compared with the base on its own.
	test.each([
		[
			"an intersection with a union",
			"interface A { a: boolean } interface T { s: DataType.Packed<A> & ({ x: number } | { y: string }) }",
			['"x"', '"y"'],
		],
		[
			"an intersection with a tagged union",
			'interface A { a: boolean } interface T { s: DataType.Packed<A> & ({ kind: "p"; x: number } | { kind: "q"; y: string }) }',
			['"kind"', '"x"', '"y"'],
		],
		[
			"a union of intersections",
			"interface A { a: boolean } interface T { s: (DataType.Packed<A> & { x: number }) | (DataType.Packed<A> & { y: string }) }",
			['"x"', '"y"'],
		],
		[
			"a counted array with a union",
			"interface T { s: DataType.Length<string[], DataType.u8> & ({ x: number } | { y: number }) }",
			['"x"', '"y"'],
		],
	])("a property added through %s is reported", (_name, source, names) => {
		const { diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(1);
		for (const name of names) {
			expect(diagnostics[0].message).toContain(name);
		}
		expect(diagnostics[0].message).not.toMatch(/"push"|"size"/);
	});

	test("a property picked from the base adds nothing", () => {
		const { field, diagnostics } = walkBrand(
			'interface F { a: boolean; b: number } interface T { s: DataType.Packed<F> & Pick<F, "a"> }',
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({
			kind: "object",
			fields: [
				{
					name: "s",
					field: {
						kind: "object",
						fields: [
							{ name: "a", field: { kind: "bool", packed: true } },
							{ name: "b", field: { kind: "num", width: "f64" } },
						],
					},
				},
			],
		});
	});

	// The brand around a reported type is not reported again for the blob the
	// report leaves. A counted type is walked once, so an alias used at two
	// positions reports once, as any counted type the walk rejects does.
	test.each([
		[
			"Packed around a Transform",
			"interface T { s: DataType.Packed<DataType.Transform<DataType.i16> & { tag: string }> }",
			1,
		],
		[
			"Length around a packed array",
			"interface A { a: boolean } interface T { s: DataType.Length<DataType.Packed<A[]> & { coins: number }, DataType.u8> }",
			1,
		],
		[
			"Exact around a counted array",
			"interface T { s: DataType.Exact<DataType.Length<string[], DataType.u8> & { coins: number }, 2> }",
			1,
		],
		[
			"Length around a guarded packed array",
			'interface A { a: boolean } interface T { s: DataType.Length<DataType.Guarded<DataType.Packed<A[]> & { coins: number }, "g">, DataType.u8> }',
			1,
		],
		[
			"Length around one alias used twice",
			"interface A { a: boolean } type Bad = DataType.Packed<A[]> & { coins: number }; interface T { s: DataType.Length<Bad, DataType.u8>; t: DataType.Length<Bad, DataType.u8> }",
			1,
		],
	])("%s reports nothing more for the blob it leaves", (_name, source, count) => {
		const { diagnostics } = walkBrand(source);
		expect(diagnostics).toHaveLength(count);
		for (const diagnostic of diagnostics) {
			expect(diagnostic.message).not.toMatch(/writes no count|has no length|is not one\./);
		}
	});

	test("a Roblox EnumItem is not a marker", () => {
		const { diagnostics } = walkBrand("interface T { s: DataType.u8 & { readonly __k: Enum.Material.Plastic } }");
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("holds no properties of its own"),
		]);
	});

	test("a TypeScript enum member is a marker", () => {
		const { field, diagnostics } = walkBrand(
			"enum E { A, B } interface T { s: DataType.u8 & { readonly __k: E.A } }",
		);
		expect(diagnostics).toHaveLength(0);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "num", width: "u8" } }] });
	});
	// A generic interface or a mapped type repeats the declaration of the
	// base's property, so the same declarations can hold another type.
	test.each([
		[
			"a generic interface merged with itself",
			"interface Box<X> { v: X } interface T { s: DataType.Packed<Box<{ a: number }>> & Box<{ b: string }> }",
			'"v"',
		],
		[
			"a generic wrapper merged with itself",
			"interface Wrapper<X> { data: X } interface Stats { hp: number } interface T { s: DataType.Packed<Wrapper<Stats>> & Wrapper<{ coins: number }> }",
			'"data"',
		],
		[
			"a mapped type over the base",
			"type Extra<X> = { [K in keyof X]: X[K] & { coins: number } }; interface F { inner: { a: boolean } } interface T { s: DataType.Packed<F> & Extra<F> }",
			'"inner"',
		],
	])("a property changed through %s is reported", (_name, source, name) => {
		const { field, diagnostics } = walkBrand(source);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("encodes only the type it wraps"),
		]);
		expect(diagnostics[0].message).toContain(name);
		expect(field).toEqual({ kind: "object", fields: [{ name: "s", field: { kind: "blob" } }] });
	});

	// The same type argument gives the same property type. Two equal
	// literals written apart are two types, and are reported: a type that
	// admits the same values can still hold another optional property.
	test("a generic interface merged with itself over one type argument adds nothing", () => {
		const { diagnostics } = walkBrand(
			"interface Box<X> { v: X } type Inner = { a: number }; interface T { s: DataType.Packed<Box<Inner>> & Box<Inner> }",
		);
		expect(diagnostics).toHaveLength(0);
	});

	test("a packed Roblox enum walks as the enum, each item paired with itself", () => {
		const { field, diagnostics } = walkBrand("interface T { s: DataType.Packed<Enum.KeyCode> }");
		expect(diagnostics).toHaveLength(0);
		expect(field.kind).toBe("object");
		const s = field.kind === "object" ? field.fields[0].field : undefined;
		expect(s).toMatchObject({ kind: "enum", enumName: "KeyCode" });
		expect(s?.kind === "enum" ? s.members : []).toContain("Space");
	});

	test("a marker on a packed Roblox enum walks as the enum", () => {
		const { field, diagnostics } = walkBrand(
			'interface T { s: DataType.Packed<Enum.KeyCode> & { readonly __brand: "Key" } }',
		);
		expect(diagnostics).toHaveLength(0);
		expect(field.kind).toBe("object");
		const s = field.kind === "object" ? field.fields[0].field : undefined;
		expect(s).toMatchObject({ kind: "enum", enumName: "KeyCode" });
		expect(s?.kind === "enum" ? s.members : []).toContain("Space");
	});

	test("another element at the same position still reports its own diagnostic", () => {
		const { diagnostics } = walkBrand(
			"interface F { a: boolean } interface T { s: [DataType.Packed<F> & { coins: number }, DataType.Length<Instance, DataType.u8>] }",
		);
		expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
			expect.stringContaining("encodes only the type it wraps"),
			expect.stringContaining('"DataType.Length" applies to'),
		]);
	});
});
