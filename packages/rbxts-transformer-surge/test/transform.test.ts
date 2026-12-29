import * as ts from "typescript";

import { FIXED_DATATYPES } from "../src/datatypes";
import transform from "../src/index";
import { createFixtureProgram, printNodes } from "./harness";

/** Runs the real transformer over `source` and prints the resulting file, for end-to-end assertions. */
function runTransform(source: string): {
	printed: string;
	diagnostics: readonly ts.DiagnosticWithLocation[];
	cleanup: () => void;
} {
	const { program, sourceFile, cleanup } = createFixtureProgram(source, { surge: true });
	const transformer = transform(program, {}, { ts });
	const result = ts.transform(sourceFile, [transformer], program.getCompilerOptions());
	try {
		const printed = printNodes(result.transformed);
		return { printed, diagnostics: result.diagnostics ?? [], cleanup };
	} finally {
		result.dispose();
	}
}

/**
 * Type-checks the transformed file in a second program, as roblox-ts does
 * before it emits, and returns the error messages. A type error in generated
 * code fails the user's build at a position they cannot see.
 */
function typeErrorsOfGeneratedCode(source: string, compilerOptions?: ts.CompilerOptions): string[] {
	const { printed, diagnostics, cleanup } = runTransform(source);
	const second = createFixtureProgram(printed, { surge: true, compilerOptions });
	try {
		expect(diagnostics).toHaveLength(0);
		return ts
			.getPreEmitDiagnostics(second.program, second.sourceFile)
			.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
	} finally {
		cleanup();
		second.cleanup();
	}
}

describe("transform (end-to-end)", () => {
	test("a shape with no blob field pays nothing for the blob channel", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { x: number; flag: boolean; }
			const s = createCodec<P>();`,
		);
		try {
			for (const name of ["__surge_writeBlobs", "__surge_readBlobs"]) {
				expect(printed).not.toContain(name);
			}
			// `Serialized<P>` is the buffer alone, and `P` is sized exactly, so
			// that buffer is the one `serialize` wrote into.
			expect(printed).not.toContain("blobs:");
			expect(printed).toContain("return __surge_scratch;");
			// `deserialize` takes the buffer `serialize` returns.
			expect(printed).toContain("deserialize: (input: buffer) => {");
		} finally {
			cleanup();
		}
	});

	test("a shape whose declared result keeps an array it never fills returns an empty one", () => {
		// `Serialized<T>` counts any `_nominal_*` property as a Roblox type it
		// passes through; the walk checks where it is declared, and encodes
		// this one.
		const { printed, diagnostics, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { _nominal_P: "p"; x: number; }
			const s = createCodec<P>();`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed).not.toContain("__surge_writeBlobs");
			expect(printed).toContain("blobs: [] as Array<defined>");
		} finally {
			cleanup();
		}
	});

	test.each(["createCodec", "createDeserializer"])(
		"%s's deserialize takes the declared table even where it reads no blob",
		(factory) => {
			const { printed, diagnostics, cleanup } = runTransform(
				`import { ${factory} } from "@rbxts/surge";
			interface P { _nominal_P: "p"; x: number; }
			const s = ${factory}<P>();`,
			);
			try {
				expect(diagnostics).toHaveLength(0);
				expect(printed).toContain("__surge_input = input.buffer;");
				expect(printed).not.toContain("__surge_readBlobs");
			} finally {
				cleanup();
			}
		},
	);

	test("a deserialize that reads nothing names its parameter for a consumer's noUnusedParameters", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { kind: "only"; }
			const s = createCodec<P>();`,
		);
		try {
			expect(printed).toContain("deserialize: (_input: buffer) => {");
		} finally {
			cleanup();
		}
	});

	test.each([
		["numbers, strings and booleans", "interface P { a: number; b: string; c: boolean; d?: string }", false],
		[
			"the DataType brands",
			`interface P {
				a: DataType.u8;
				b: DataType.Length<string, DataType.u8>;
				c: DataType.Packed<{ x: boolean }>;
				d: DataType.Vector3D<DataType.i16>;
				e: DataType.Transform<DataType.i16>;
				f: DataType.Transform<DataType.Quantized>;
				g: DataType.Range<0, 100, DataType.u8>;
			}`,
			false,
		],
		[
			"every Roblox type surge encodes",
			`interface P {
				a: Vector2; b: Vector3; c: CFrame; d: Color3; e: ColorSequence; f: NumberSequence; g: buffer;
				h: Vector3int16; i: UDim; j: UDim2; k: BrickColor; l: NumberRange; m: Rect; n: DateTime;
				o: Enum.KeyCode;
			}`,
			false,
		],
		[
			"arrays, tuples, maps, sets and records",
			`interface P {
				a: number[]; b: [string, boolean]; c: Map<string, number>; d: Set<string>;
				e: Record<string, number>; f: "x" | "y" | undefined;
			}`,
			false,
		],
		["a recursive object", "interface P { children: P[]; name: string }", false],
		[
			"a recursive tagged union",
			'type E = { kind: "num"; v: number } | { kind: "add"; l: E; r: E }; interface P { e: E }',
			false,
		],
		["an Instance", "interface P { part: Instance }", true],
		["an unknown", "interface P { data: unknown }", true],
		["a Roblox type surge does not encode", "interface P { region: Region3 }", true],
		["an array of Instances", "interface P { parts: BasePart[] }", true],
		["a Map keyed by Instance", "interface P { map: Map<Instance, number> }", true],
		["a blob three objects down", "interface P { a: { b: { c: unknown } } }", true],
		["a recursive object with a blob", "interface P { next?: P; part?: Instance }", true],
		["a defined", "interface P { value: defined }", true],
	])(
		"the declared result has a blobs array exactly when the walk finds a blob: %s",
		(_name, declaration, carries) => {
			const { printed, diagnostics, cleanup } = runTransform(
				`import { DataType, createCodec } from "@rbxts/surge";
			${declaration}
			const s = createCodec<P>();`,
			);
			try {
				expect(diagnostics).toHaveLength(0);
				expect(printed.includes("__surge_writeBlobs[__surge_writeBlobCount] = ")).toBe(carries);
				expect(printed.includes("blobs:")).toBe(carries);
			} finally {
				cleanup();
			}
		},
	);

	test("a Roblox type with properties of its own is a blob to the declared result type too", () => {
		// The walk passes `Vector3 & { tag: 1 }` through as a blob, so
		// `Serialized<P>` must declare the array, or the call site is a
		// diagnostic.
		const { printed, diagnostics, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { v: Vector3 & { tag: 1 }; }
			const s = createCodec<P>();`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed).toContain("__surge_writeBlobs[__surge_writeBlobCount] = ");
			expect(printed).toContain("blobs: __surge_writeBlobs }");
		} finally {
			cleanup();
		}
	});

	test("a shape with a blob field still carries the blob channel", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { x: number; part: Instance; }
			const s = createCodec<P>();`,
		);
		try {
			// The blob list and its count are locals of `serialize`, the list
			// created at the one blob it can hold, and the list `deserialize` was
			// given and its index locals of `deserialize`. A blob is stored at the
			// next index unless it is `nil`.
			expect(printed).toContain("const __surge_writeBlobs: Array<defined> = new Array<defined>(1);");
			expect(printed).toContain("let __surge_writeBlobCount = 0;");
			expect(printed).toMatch(
				/const (blob\d+) = value\.part;\n\s+if \(\1 !== undefined\) \{\n\s+__surge_writeBlobs\[__surge_writeBlobCount\] = \1 as unknown as defined;\n\s+__surge_writeBlobCount \+= 1;/,
			);
			expect(printed).toContain("blobs: __surge_writeBlobs }");
			// `deserialize` takes the table `serialize` returns.
			expect(printed).toContain("__surge_input = input.buffer;");
			expect(printed).toContain("const __surge_readBlobs: Array<defined> | undefined = input.blobs;");
			expect(printed).toContain("__surge_readBlobs![__surge_readBlobIndex]");
			// The package's blob functions are no longer called.
			for (const name of ["beginWriteBlobs", "finishWriteBlobs", "beginReadBlobs", "pushBlob", "nextBlob"]) {
				expect(printed).not.toContain(name);
			}
		} finally {
			cleanup();
		}
	});

	test("an optional that holds an array of blobs counts them only where it is there", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { inner?: { part: Instance; parts: Instance[] }; list?: Instance[]; one?: Instance; }
			const s = createCodec<P>();`,
		);
		try {
			// `one` reads nothing of the value to be counted, so it counts as present.
			expect(printed).toContain(
				"new Array<defined>((value.inner !== undefined ? value.inner!.parts.size() + 1 : 0) + " +
					"(value.list !== undefined ? value.list!.size() : 0) + 1);",
			);
		} finally {
			cleanup();
		}
	});

	test("the count of an optional array of blobs reads the local that its size bound", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec, DataType } from "@rbxts/surge";
			interface P { list?: DataType.Length<Array<Instance>, DataType.u8>; }
			const s = createCodec<P>();`,
		);
		try {
			const [, opt] = /const (opt\d+) = value\.list;/.exec(printed) ?? [];
			expect(printed).toContain(`new Array<defined>(${opt} !== undefined ? ${opt}!.size() : 0);`);
			expect(printed.match(/value\.list/g)).toHaveLength(1);
		} finally {
			cleanup();
		}
	});

	test("a blob reachable only through a recursion helper still carries the blob channel", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface Node { part: Instance; kids: Node[]; }
			const s = createCodec<Node>();`,
		);
		try {
			// A recursion helper reads the closure's state, which each call resets.
			expect(printed).toContain("let __surge_writeBlobs: Array<defined> = [];");
			expect(printed).toContain("let __surge_writeBlobCount = 0;");
			expect(printed).toMatch(/\(value: Node\) => \{[^]*?\n\s+__surge_writeBlobCount = 0;\n/);
			expect(printed).toContain("let __surge_readBlobs: Array<defined> | undefined = undefined;");
			expect(printed).toMatch(/\(value: Node\) => \{[^]*?\n\s+__surge_writeBlobs = \[\];\n/);
			expect(printed).toContain("__surge_readBlobIndex = 0;");
		} finally {
			cleanup();
		}
	});

	test("createCodec<T>() becomes an IIFE and injects a sorted @rbxts/surge import", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }
			const s = createCodec<P>();`,
		);
		try {
			// No blob field, so nothing from the blob channel is imported. A
			// recursive type, written through a helper, keeps the scratch buffer
			// (Transformer 5.20), which imports both of its helpers, and the
			// string array's variable-length counts import the long forms of
			// the array's count, of each string, and of the read.
			expect(printed).toContain(
				"import { finishWrite as __surge_finishWrite, grow as __surge_grow, " +
					"growLongCount as __surge_growLongCount, growLongString as __surge_growLongString, " +
					"readLongCount as __surge_readLongCount } " +
					'from "@rbxts/surge/abi";',
			);
			expect(printed).toContain("const s = function () {");
			expect(printed).toContain("serialize:");
			expect(printed).toContain("deserialize:");
		} finally {
			cleanup();
		}
	});

	test("createSerializer<T>() produces only the serialize function, not a Codec object", () => {
		const { printed, cleanup } = runTransform(
			`import { createSerializer } from "@rbxts/surge";
			interface P { x: number; }
			const s = createSerializer<P>();`,
		);
		try {
			expect(printed).toContain("const s = (value: P) => {");
			expect(printed).not.toContain("serialize:");
			expect(printed).not.toContain("deserialize:");
		} finally {
			cleanup();
		}
	});

	test("a call site whose closure would declare nothing is replaced by the functions alone", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { x: number; name: string; }
			const s = createCodec<P>();`,
		);
		try {
			expect(printed).toContain("const s = { serialize: (value: P) => {");
			expect(printed).not.toContain("function () {");
		} finally {
			cleanup();
		}
	});

	test("multiple call sites in one file share a single injected import statement", () => {
		const { printed, cleanup } = runTransform(
			`import { createSerializer, createDeserializer } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }
			const s = createSerializer<P>();
			const d = createDeserializer<P>();`,
		);
		try {
			// One combined injected import (distinct from the fixture source's own
			// `import { createSerializer, createDeserializer }` line) covering the
			// helpers both call sites need.
			expect(printed.match(/^import [{] finishWrite as __surge_finishWrite,/gm)?.length).toBe(1);
		} finally {
			cleanup();
		}
	});

	// Regression test for the recursive-union-types finding in
	// docs/research/september-2026-review.md: this
	// used to crash the whole transform with an uncaught
	// "Maximum call stack size exceeded" instead of producing a helper.
	test("a recursive discriminated union compiles to helper declarations instead of crashing the transform", () => {
		const { printed, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			type Expr = { kind: "num"; v: number } | { kind: "add"; l: Expr; r: Expr };
			const s = createCodec<Expr>();`,
		);
		try {
			// Not a hardcoded counter suffix: `helperCounter` is a module-scoped
			// tally shared across every test in this file, so this test's own
			// number depends on how many recursive/generic fixtures ran before it.
			expect(printed).toMatch(/surge_Expr_\d+_write/);
			expect(printed).toMatch(/surge_Expr_\d+_read/);
		} finally {
			cleanup();
		}
	});

	test("a same-named local function is left untouched and no import is injected", () => {
		const { printed, cleanup } = runTransform(
			`function createSerializer<T>(): void {} createSerializer<number>();`,
		);
		try {
			expect(printed).not.toContain('from "@rbxts/surge"');
			expect(printed).toContain("createSerializer<number>()");
		} finally {
			cleanup();
		}
	});
});

describe("transform diagnostics", () => {
	test("a walk diagnostic surfaces as a ts.Diagnostic at the offending property, and the call is left untransformed", () => {
		const source = `import { createCodec } from "@rbxts/surge";
			interface P { bad: symbol; }
			const s = createCodec<P>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].category).toBe(ts.DiagnosticCategory.Error);
			expect(diagnostics[0].start).toBe(source.indexOf("bad: symbol;"));
			expect(diagnostics[0].length).toBe("bad: symbol;".length);
			expect(printed).toContain("createCodec<P>()");
		} finally {
			cleanup();
		}
	});

	test("a factory call without an explicit type argument reports a diagnostic instead of failing at runtime", () => {
		const source = `import { Codec, createCodec } from "@rbxts/surge";
			interface P { x: number; }
			const s: Codec<P> = createCodec();`;
		const { diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain("explicit type argument");
			expect(diagnostics[0].start).toBe(source.indexOf("createCodec()"));
		} finally {
			cleanup();
		}
	});

	// "Partial" over the brand keeps its brand property, so the brand would
	// write every property as required.
	test("a mapped type over DataType.Packed reports a diagnostic, and the call is left untransformed", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface Flags { a: boolean; b: boolean; }
			const s = createCodec<Partial<DataType.Packed<Flags>>>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics.map((diagnostic) => diagnostic.messageText)).toEqual([
				expect.stringContaining('changes the properties of the type "DataType.Packed" wraps'),
			]);
			expect(printed).not.toContain("__surge_");
		} finally {
			cleanup();
		}
	});

	// A serializer is generated for one concrete type. Transformed, an
	// unconstrained parameter became a blob serializer, and a constrained one
	// a serializer for its constraint that dropped every other property.
	test.each([
		["an unconstrained type parameter", "<T>", "T"],
		["a type parameter constrained to an object type", "<T extends { a: number }>", "T"],
		["an object type with a type-parameter property", "<T>", "{ v: T }"],
	])("a call site inside a generic function whose type argument is %s reports a diagnostic", (_name, params, arg) => {
		const source = `import { createCodec } from "@rbxts/surge";
			export function make${params}() { return createCodec<${arg}>(); }`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain("depends on a type parameter");
			// Left untransformed: nothing was generated and nothing imported.
			expect(printed).not.toContain("__surge_");
		} finally {
			cleanup();
		}
	});

	// Transformed, the serializer wrote the packed flags and left `coins` out
	// of the bytes, so a save lost it.
	test("a property added to a packed object reports a diagnostic and leaves the call site", () => {
		const source = `import { createCodec, DataType } from "@rbxts/surge";
			interface Flags { a: boolean; b: boolean; }
			type Save = DataType.Packed<Flags> & { coins: number };
			export const codec = createCodec<Save>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain('"DataType.Packed" encodes only the type it wraps');
			expect(diagnostics[0].messageText).toContain('"coins"');
			expect(printed).not.toContain("__surge_");
		} finally {
			cleanup();
		}
	});
});

describe("transform injected imports", () => {
	test("a user declaration named after a @rbxts/surge export is neither redeclared nor called by the generated code", () => {
		const { printed, cleanup } = runTransform(
			`import { createSerializer } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }
			function grow(): void {}
			const s = createSerializer<P>();`,
		);
		try {
			expect(printed).toContain("grow as __surge_grow");
			expect(printed).toContain("__surge_grow(__surge_scratch,");
			expect(printed).not.toMatch(/[^_]grow[(]__surge_scratch/);
		} finally {
			cleanup();
		}
	});

	test("a createDeserializer call site imports and emits nothing of the write side", () => {
		const { printed, cleanup } = runTransform(
			`import { createDeserializer } from "@rbxts/surge";
			interface T { v: number; next?: T; }
			export const d = createDeserializer<T>();`,
		);
		try {
			expect(printed).toMatch(/function surge_T_\d+_read/);
			expect(printed).not.toMatch(/finishWrite|__surge_grow|__surge_scratch|_write\b/);
		} finally {
			cleanup();
		}
	});
});

describe("transform generated code", () => {
	// Each case is a shape whose generated code used to fail the type check.
	test.each([
		["a tuple whose rest element type differs from a fixed element", `type T = [string, ...number[]];`],
		[
			"an optional property of a recursive type",
			`interface Folder { name: string; entries: Entry[]; }
			interface Entry { size: number; folder?: Folder; }
			type T = Folder;`,
		],
		[
			"an optional property of a recursive discriminated union variant",
			`type T = { kind: "leaf"; label?: string } | { kind: "pair"; l: T; r: T };`,
		],
		[
			"an optional literal union property of a recursive type",
			`interface Chain { mode?: "on" | "off"; next?: Chain; } type T = Chain;`,
		],
		["a tuple property of a recursive type", `interface Scope { pair?: [Scope, number]; } type T = Scope;`],
		[
			"a Record property of a recursive type",
			`interface Tree { byName: Record<string, Tree>; counts: { [id: number]: number }; } type T = Tree;`,
		],
		["a required property of type unknown", `interface T { anything: unknown; }`],
		["an array of itself", `type T = T[];`],
		["a tuple holding an array of itself", `type T = [number, T[]];`],
		// The helper's own type alias names itself, which a `Record` cannot.
		["an index signature of itself", `interface T { [k: string]: T; }`],
		["a Map of itself", `type T = Map<string, T>;`],
		["a Set of itself", `type T = Set<T>;`],
		["a union holding an index signature of itself", `interface D { [k: string]: T; } type T = D | number;`],
		["an array of index signatures of itself", `interface D { [k: number]: T; } type T = D[];`],
		["a tuple holding a Record of itself", `type T = [number, Record<string, T>];`],
		[
			"a counted Map of itself",
			`import { DataType } from "@rbxts/surge"; type T = DataType.Length<Map<string, T>, DataType.u16>;`,
		],
		["properties of type undefined and void", `interface T { a: undefined; b: void; c: number; }`],
		["an optional property of type unknown", `interface T { anything?: unknown; list: unknown[]; }`],
		// More than five items, so the item list is filled from a string of names.
		["an enum of many items", `interface T { material: Enum.Material; materials: Enum.Material[]; }`],
		[
			"a union of six items of one enum",
			`interface T { m: Enum.Material.Air | Enum.Material.Brick | Enum.Material.Glass | Enum.Material.Grass | Enum.Material.Ice | Enum.Material.Wood; }`,
		],
		[
			"a union of two enums and a string in a tagged union's variant",
			`interface T { u: { kind: "a"; k: Enum.SortOrder | Enum.Material | string } | { kind: "b" }; }`,
		],
	])("the generated code for %s passes the type check", (_name, declarations) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec } from "@rbxts/surge";
			${declarations}
			export const s = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	// No byte is written, so there is no result to size, but the writes of the
	// blobs still read the locals the size binds. `noUnusedLocals` fails where
	// one is bound and not read.
	test.each([
		["a nested object", `interface T { pair: { a: Instance; b: Instance }; }`],
		["objects two deep", `interface T { outer: { pair: { a: Instance; b: Instance }; c: Instance }; }`],
		["a nested object beside a constant", `interface T { pair: { kind: "x"; part: Instance }; }`],
		["a tuple", `type T = [Instance, Instance];`],
		["a tuple of objects", `interface T { slots: [{ a: Instance; b: Instance }, Instance]; }`],
		[
			"an exact array of objects",
			`import { DataType } from "@rbxts/surge";
			interface T { p: { a: Instance; list: DataType.Exact<Array<{ a: Instance; b: Instance }>, 2> }; }`,
		],
		[
			"a packed nested object",
			`import { DataType } from "@rbxts/surge";
			type T = DataType.Packed<{ pair: { a: Instance; b: Instance } }>;`,
		],
		[
			"a tuple of constants beside a blob",
			`import { DataType } from "@rbxts/surge";
			interface T { x: DataType.Exact<["a", ...Array<7>], 1>; part: Instance }`,
		],
		[
			"a nested object of constants beside a blob",
			`import { DataType } from "@rbxts/surge";
			interface T { p: { kind: "x"; x: DataType.Exact<["a", ...Array<7>], 1> }; part: Instance }`,
		],
	])("the generated code for %s that writes no bytes passes the type check", (_name, declarations) => {
		for (const options of ["", "{ readChecks: true }", "{ writeChecks: true }"]) {
			const errors = typeErrorsOfGeneratedCode(
				`import { createCodec } from "@rbxts/surge";
				${declarations}
				export const s = createCodec<T>(${options});
				export { createCodec };`,
				{ noUnusedLocals: true },
			);
			expect(errors).toEqual([]);
		}
	});

	// Checked after the transform, a variable holds the generated code's own
	// type, so its result must still be what `Serialized<T>` declares.
	test.each([
		["no blob", "interface T { v: number; }", "return s.deserialize(s.serialize(value));"],
		[
			"a blob",
			"interface T { part: Instance; }",
			"const { buffer, blobs } = s.serialize(value); return s.deserialize({ buffer, blobs });",
		],
	])("a caller of a result with %s passes the type check", (_name, declarations, body) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec } from "@rbxts/surge";
			${declarations}
			const s = createCodec<T>();
			export function send(value: T): T {
				${body}
			}`,
		);
		expect(errors).toEqual([]);
	});

	// `createDeserializer` has no `serialize` to read the declared shape from,
	// so it is read from what its `deserialize` takes.
	test.each([
		["no blob", "interface T { v: number; }"],
		["a blob", "interface T { part: Instance; }"],
		["a declared array it never fills", `interface T { _nominal_T: "t"; v: number; }`],
	])("separate factories for a result with %s pass the type check", (_name, declarations) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createDeserializer, createSerializer } from "@rbxts/surge";
			${declarations}
			const s = createSerializer<T>();
			const d = createDeserializer<T>();
			export function roundTrip(value: T): T {
				return d(s(value));
			}`,
		);
		expect(errors).toEqual([]);
	});

	// A polymorphic `this` is instantiated by the checker, so it walks as a
	// recursion rather than failing the type-parameter check.
	test.each([
		["an interface", `interface T { v: number; next?: this; }`],
		["a class", `class T { v = 1; next?: this; }`],
	])("a polymorphic this in %s compiles to a recursion helper", (_name, declarations) => {
		const { printed, diagnostics, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			${declarations}
			export const s = createCodec<T>();`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed).toMatch(/function surge_T_\d+_write/);
		} finally {
			cleanup();
		}
	});

	// A factory that returns one function declares only that side's state, so a
	// recursion helper emitted for the other side would name state that does
	// not exist.
	const recursiveShapes = [
		["a recursive object", `interface T { v: number; next?: T; tags: string[]; }`],
		["a recursive discriminated union", `type T = { kind: "leaf"; label: string } | { kind: "pair"; l: T; r: T };`],
	];
	test.each(
		["createSerializer", "createDeserializer"].flatMap((factory) =>
			recursiveShapes.map(([name, declarations]) => [factory, name, declarations]),
		),
	)("%s on %s generates code that passes the type check", (factory, _name, declarations) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { ${factory} } from "@rbxts/surge";
			${declarations}
			export const s = ${factory}<T>();`,
		);
		expect(errors).toEqual([]);
	});

	// A dictionary is rebuilt as a `Map` or `Set`, which constrain no key, so
	// every key the walk accepts must type-check, including those a `Record`
	// rejects: a datatype, an enum item, an object, a literal or literal union.
	test.each([
		["a boolean", "Set<boolean>"],
		["an enum item", "Map<Enum.SortOrder, number>"],
		["one literal", 'Set<"a">'],
		["a literal union", 'Set<"a" | "b">'],
		["an object", "Map<{ a: number }, number>"],
		["a Vector3", "Map<Vector3, number>"],
		["a buffer", "Set<buffer>"],
		["a branded number", "Record<DataType.u8, number>"],
	])("the generated code for a dictionary keyed by %s passes the type check", (_name, dict) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { Codec, DataType, createCodec } from "@rbxts/surge";
			interface T { d: ${dict}; }
			export const s: Codec<T> = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	// `deserialize` returns the type the caller declared; inferred instead, a
	// literal property widens to its primitive and the result is not assignable
	// to the caller's own type.
	test.each([
		["a literal union", `interface T { k: "a" | "b"; }`],
		["an optional literal union", `interface T { k?: "a" | "b"; }`],
		["one literal", `interface T { version: 1; }`],
		["a tuple", `interface T { pair: [string, number]; }`],
		["an array of one literal", `interface T { marks: Array<"x">; }`],
		["a string enum", `enum Color { Red = "red", Green = "green" } interface T { color: Color; }`],
		["a blob", `interface T { part: Instance; }`],
	])("a deserialize result with %s is assignable to its type argument", (_name, declarations) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { Serialized, createCodec } from "@rbxts/surge";
			${declarations}
			const s = createCodec<T>();
			export function read(input: Serialized<T>): T {
				return s.deserialize(input);
			}`,
		);
		expect(errors).toEqual([]);
	});

	// Checks each row of `FIXED_DATATYPES` against `@rbxts/types`: the property
	// paths, their types, and the constructor's arguments.
	test.each(Object.keys(FIXED_DATATYPES))("the generated code for %s passes the type check", (name) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec } from "@rbxts/surge";
			interface T { alone: ${name}; member: ${name} | string; maybe?: ${name}; }
			export const s = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	test("the generated code for the 24-bit widths passes the type check", () => {
		const errors = typeErrorsOfGeneratedCode(
			`import { DataType, createCodec } from "@rbxts/surge";
			interface T { u: DataType.u24; i: DataType.i24; list: DataType.i24[]; }
			export const s = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	test("the generated code for ranges, each form of a rotation and bit sets passes the type check", () => {
		for (const options of ["", "{ writeChecks: true }"]) {
			const errors = typeErrorsOfGeneratedCode(
				`import { DataType, createCodec } from "@rbxts/surge";
				interface T {
					health: DataType.Range<0, 100>;
					offset: DataType.Range<-1000, 1000>;
					ratio: DataType.Range<0, 1, DataType.f32>;
					scores: Map<DataType.Range<1, 500, DataType.u16>, DataType.Range<-1, 1>>;
					turn: -1 | 0 | 1;
					placement: CFrame;
					turned: DataType.Transform<DataType.AxisAngle>;
					narrow?: DataType.Transform<DataType.i16, DataType.Quantized>;
					placements: DataType.Packed<[CFrame, DataType.Transform<DataType.AxisAngle>, DataType.Transform<DataType.Quantized>]>;
					flags: DataType.Packed<{ tags: Set<"a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i">; modes?: ReadonlySet<1 | -2 | true>; each: Array<Set<"x">> }>;
				}
				export const s = createCodec<T>(${options});`,
			);
			expect(errors).toEqual([]);
		}
	});

	const strings = (count: number) => Array.from({ length: count }, (_, i) => `s${i}: string;`).join(" ");

	// A guard's read puts the value in a local, and so does the read of an object
	// too wide for one block. A literal in it must not have widened to `string`.
	test.each([
		...[0, 3, 60].flatMap((count): Array<[string, string]> => [
			[
				`a packed object beside ${count} strings`,
				`{ ${strings(count)} x: DataType.Guarded<DataType.Packed<{ on: boolean; side: Side }>, "g"> }`,
			],
			[
				`a plain object beside ${count} strings`,
				`{ ${strings(count)} x: DataType.Guarded<{ a: DataType.u8; side: Side }, "g"> }`,
			],
			[
				`an unguarded packed object beside ${count} strings`,
				`{ ${strings(count)} x: DataType.Packed<{ on: boolean; side: Side }> }`,
			],
		]),
		["the root", 'DataType.Guarded<{ a: DataType.u8; side: Side }, "g">'],
		["literals of each type", '{ x: DataType.Guarded<{ a: 1 | -2; b: true; c: 5; d: "one"; side?: Side }, "g"> }'],
		["a nested object", '{ x: DataType.Guarded<{ inner: { side: Side; deeper: { n: 1 | 2 } } }, "g"> }'],
		["a tuple", '{ x: DataType.Guarded<[Side, DataType.u8, ...Side[]], "g"> }'],
		["an array", '{ x: DataType.Guarded<{ side: Side }[], "g"> }'],
		["an array's element", '{ x: DataType.Guarded<{ side: Side }, "g">[] }'],
		["a map's value", '{ x: Map<string, DataType.Guarded<{ side: Side }, "g">> }'],
		["a tagged union", '{ x: DataType.Guarded<{ k: "a"; side: Side } | { k: "b" }, "g"> }'],
		["a guarded union", '{ x: DataType.Guarded<number | { side: Side }, "g"> }'],
		["a variant's object", '{ x: { k: "a"; o: DataType.Guarded<{ side: Side }, "g"> } | { k: "b" } }'],
		["a variant's optional object", '{ x: { k: "a"; o?: DataType.Guarded<{ side: Side }, "g"> } | { k: "b" } }'],
		["a variant's optional literal", '{ x: { k: "a"; o?: DataType.Guarded<"l" | "r" | "m", "g"> } | { k: "b" } }'],
		["a variant's optional true", '{ x: { k: "a"; o?: DataType.Guarded<true, "g"> } | { k: "b" } }'],
		["an optional object", '{ x?: DataType.Guarded<{ side: Side }, "g"> }'],
		["enums", '{ x: DataType.Guarded<{ e: Enum.SortOrder; m: [Enum.Material]; i: Enum.SortOrder.Name }, "g"> }'],
		[
			"an unguarded optional object of a wide shape",
			`{ ${strings(60)} x: { p: boolean; x?: { b: DataType.u8; z: Side } } }`,
		],
	])("a literal read into a local keeps its type: %s", (_name, type) => {
		const guards = type.includes("Guarded") ? ", guards: { g: () => true }" : "";
		for (const checks of ["readChecks: true", "readChecks: true, writeChecks: true"]) {
			const errors = typeErrorsOfGeneratedCode(
				`import { DataType, createCodec } from "@rbxts/surge";
				type Side = "l" | "r";
				type T = ${type};
				export const s = createCodec<T>({ ${checks}${guards} });`,
			);
			expect(errors).toEqual([]);
		}
	});

	test("the generated code for packed optionals passes the type check", () => {
		const errors = typeErrorsOfGeneratedCode(
			`import { DataType, createCodec } from "@rbxts/surge";
			interface Inner { count?: number; flag: boolean; label: string; maybeFlag?: boolean; anything?: unknown; }
			interface T { packed: DataType.Packed<Inner>; placements: DataType.Packed<{ one: CFrame; maybe?: CFrame; list: CFrame[] }>; variants: DataType.Packed<{ kind: "a"; x?: string } | { kind: "b" }>; holder: DataType.Packed<{ shape: { id: 1; n: number } | { id: 2; flag: boolean }; three: { t: "x" } | { t: "y" } | { t: "z" } }>; }
			export const s = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	test("the generated code for runs through nested objects, past the local budget, passes the type check", () => {
		// Enough nested fields for the object to be emitted in blocks, where a
		// run's position declared in one block would be out of scope in another.
		for (const options of ["", "{ readChecks: true }"]) {
			const errors = typeErrorsOfGeneratedCode(
				`import { DataType, createCodec } from "@rbxts/surge";
				type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
				interface Cell { x: number; y: DataType.u8; at: { z: DataType.i16 } }
				type T = { [K in \`c\${Digit}\${Digit}\`]: Cell };
				export const s = createCodec<T>(${options});`,
			);
			expect(errors).toEqual([]);
		}
	});

	test.each([
		["an array", "{ x: number }[]"],
		["an exact array", "DataType.Exact<{ x: number }[], 3>"],
		["a tuple's rest", "[string, ...{ x: number }[]]"],
		["an enum of three items", "Enum.SortOrder"],
		["an enum of five items", "Enum.ScaleType"],
		["an enum of more than five items", "Enum.Material"],
	])("the generated code for %s passes the type check under a consumer's noUncheckedIndexedAccess", (_name, type) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { DataType, createCodec } from "@rbxts/surge";
				interface T { list: ${type}; }
				export const s = createCodec<T>();`,
			{ noUncheckedIndexedAccess: true },
		);
		expect(errors).toEqual([]);
	});

	test("the generated code of a shape sized by loops over unions passes the type check under a consumer's noUnusedLocals", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface T {
				mixed: (string | number)[]; maybe?: (string | boolean)[];
				events: ({ kind: "a"; id: DataType.u8 } | { kind: "b"; text: string; tags: (string | number)[] })[];
				either: string | number;
			}
			export const s = createCodec<T>();`;
		const { printed, cleanup } = runTransform(source);
		cleanup();
		expect(printed).toMatch(/const __surge_scratch = buffer\.create\(size\d+\);/);
		const errors = typeErrorsOfGeneratedCode(source, { noUnusedLocals: true });
		// The printed file no longer calls the `createCodec` it imports. What
		// this checks is the code generated in place of the call.
		expect(errors.filter((error) => !error.startsWith("'createCodec' is declared"))).toEqual([]);
	});

	// The cursor fold (Transformer 5.31) drops each assignment of the cursor that
	// nothing reads, and the cursor itself where nothing reads it at all.
	test.each([
		[
			"a shape of fixed size",
			"interface T { id: DataType.u32; spot: { x: number; y: DataType.i16 }; tag: DataType.u8; }",
		],
		[
			"a union of objects of fixed size",
			'type T = { kind: "a"; x: number } | { kind: "b"; y: DataType.u8; z: DataType.u16 };',
		],
		[
			"a string with a count of fixed width, last",
			"interface T { id: DataType.u32; name: DataType.Length<string, DataType.u16>; }",
		],
		["an array of fixed-size elements, last", "interface T { id: DataType.u32; list: DataType.u16[]; }"],
		["an optional string, last", "interface T { id: DataType.u32; nick?: string; }"],
		["an optional buffer", "interface T { data?: buffer; id: DataType.u32; }"],
		[
			"an optional string whose presence is a packed bit",
			"type T = DataType.Packed<{ on: boolean; nick?: string }>;",
		],
		["an optional of fixed size", "interface T { id: DataType.u32; offset?: DataType.i16; }"],
		[
			"an optional of fixed size whose presence is a packed bit",
			"type T = DataType.Packed<{ on: boolean; offset?: DataType.i16 }>;",
		],
		[
			"unions whose tags are packed bits",
			'type U = { k: "a" } | { k: "b"; text: string; at: DataType.i16 }; type T = DataType.Packed<{ one: U; two: U }>;',
		],
		[
			"unions whose tags are packed bits, one in a list",
			'type U = { k: "a" } | { k: "b"; text: string; at: DataType.i16 }; type T = DataType.Packed<{ one: U; two: U; list: { of: U }[] }>;',
		],
		[
			"objects of packed booleans in a run and in an array",
			"interface F { a: boolean; b?: boolean; n: DataType.u8 } type T = DataType.Packed<{ id: DataType.u8; f: F; g: { on: boolean }; list: F[] }>;",
		],
		["an array of strings, on the scratch buffer", "interface T { id: DataType.u32; names: string[]; }"],
	])("the generated code for %s passes the type check under a consumer's noUnusedLocals", (_name, declarations) => {
		for (const options of ["", "{ readChecks: true }"]) {
			const errors = typeErrorsOfGeneratedCode(
				`import { DataType, createCodec } from "@rbxts/surge";
				${declarations}
				export const s = createCodec<T>(${options});`,
				{ noUnusedLocals: true },
			);
			expect(errors.filter((error) => !error.startsWith("'createCodec' is declared"))).toEqual([]);
		}
	});

	test("the generated code of a shape written exactly passes the type check", () => {
		// Every kind the size is read from: counted and exact strings, buffers
		// and arrays, a tuple with a string and a rest, optionals, keys that are
		// not identifiers, a packed region with optionals in it, and a blob.
		const source = (options: string) => `import { DataType, createCodec } from "@rbxts/surge";
			interface T {
				name: string; nick?: string; code: DataType.Exact<string, 4>;
				bytes: buffer; maybeBytes?: buffer;
				list: DataType.u16[]; triple: DataType.Exact<DataType.u8[], 3>;
				pair: [DataType.u8, string, ...DataType.i16[]];
				inner?: { label: string; at: Vector3 }; "odd-key"?: string; 0: string;
				flags: DataType.Packed<{ on: boolean; count?: DataType.u8; text?: string }>;
				anything: unknown;
			}
			export const s = createCodec<T>(${options});`;
		const { printed, cleanup } = runTransform(source(""));
		try {
			expect(printed).toContain("const __surge_scratch = buffer.create(");
		} finally {
			cleanup();
		}
		for (const options of ["", "{ writeChecks: true }", "{ readChecks: true }"]) {
			expect(typeErrorsOfGeneratedCode(source(options))).toEqual([]);
		}
	});

	test("a cursor codec's generated code passes the type check, and takes its state from the cursor", () => {
		// A string, a packed region, a blob and a recursive type: the scratch
		// path, the blob list, and the closure's state a helper reads.
		const source = (options: string) => `import { DataType, createCursorCodec } from "@rbxts/surge";
			interface T {
				name: string; list: DataType.u16[]; flags: DataType.Packed<{ on: boolean; count?: DataType.u8 }>;
				part: Instance; maybe?: unknown;
			}
			interface Node { id: DataType.u8; part: Instance; children: Node[]; }
			export const t = createCursorCodec<T>(${options});
			export const n = createCursorCodec<Node>(${options});
			export const fixed = createCursorCodec<{ id: DataType.u32; flags: DataType.Packed<{ a: boolean; b: boolean }> }>();
			export const nothing = createCursorCodec<{ kind: "a" }>();`;
		const { printed, cleanup } = runTransform(source(""));
		try {
			expect(printed).toMatch(
				/serialize: \(cursor: \{[^]*?\}, value: T\) => \{\n\s+let __surge_scratch = cursor\.buffer;/,
			);
			expect(printed).toContain("let __surge_capacity = buffer.len(__surge_scratch);");
			expect(printed).toContain("let __surge_cursor = cursor.offset;");
			expect(printed).toContain("const __surge_writeBlobs: Array<defined> = cursor.blobs;");
			expect(printed).toContain("let __surge_writeBlobCount = __surge_writeBlobs.size();");
			expect(printed).toContain("cursor.buffer = __surge_scratch;");
			expect(printed).toContain("cursor.offset = __surge_cursor;");
			expect(printed).toContain("let __surge_readCursor = cursor.offset;");
			expect(printed).toContain("let __surge_readBlobIndex = cursor.blobIndex;");
			expect(printed).toContain("cursor.blobIndex = __surge_readBlobIndex;");
			// No result is created or copied: the write is into the caller's buffer.
			expect(printed).not.toContain("__surge_finishWrite");
			// A recursive type sets the closure's state, which its helper reads.
			expect(printed).toMatch(/\n\s+__surge_scratch = cursor\.buffer;\n/);
			// `size` is the constant size where there is one: a u32 and a byte of
			// packed bits.
			expect(printed).toContain("size: 5");
			expect(printed).toContain("size: undefined");
			// A shape that writes and reads nothing uses nothing of the cursor.
			expect(printed).toMatch(/serialize: \(_cursor: /);
		} finally {
			cleanup();
		}
		for (const options of ["", "{ writeChecks: true }", "{ readChecks: true }"]) {
			const errors = typeErrorsOfGeneratedCode(source(options), { noUnusedLocals: true });
			expect(errors.filter((error) => !error.startsWith("'createCursorCodec' is declared"))).toEqual([]);
		}
	});

	test("the generated code for a buffer passes the type check", () => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec } from "@rbxts/surge";
			interface T { alone: buffer; member: buffer | string; maybe?: buffer; list: buffer[]; }
			export const s = createCodec<T>();`,
		);
		expect(errors).toEqual([]);
	});

	test("the generated code for a shape of every common kind passes the type check", () => {
		const errors = typeErrorsOfGeneratedCode(
			`import { DataType, createCodec } from "@rbxts/surge";
			interface Everything {
				n: number; w: DataType.u16; b: boolean; s: string; o?: string;
				list: number[]; map: Map<string, number>; set: Set<string>; record: Record<string, boolean>;
				literal: "a" | "b"; constant: 1; tagged: { kind: "x"; v: number } | { kind: "y" };
				guarded: string | number | { name: string };
				position: Vector3; tint: Color3; placement: CFrame; rig: Enum.HumanoidRigType;
				colors: ColorSequence; numbers: NumberSequence; part: Instance;
				flags: DataType.Packed<{ p: boolean; q: boolean }>;
			}
			export const s = createCodec<Everything>();`,
		);
		expect(errors).toEqual([]);
	});

	test("a file directive stays ahead of the injected import", () => {
		// Luau honours a `--!` hot comment only ahead of the first line of code,
		// and roblox-ts hoists one above its own banner only while it leads the
		// first statement. The injected import takes that position, so the
		// comments have to move with it.
		const { printed, cleanup } = runTransform(
			`//!optimize 2
			import { createCodec } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }
			const s = createCodec<P>();`,
		);
		try {
			expect(printed.indexOf("//!optimize 2")).toBeLessThan(
				printed.indexOf("import { finishWrite as __surge_finishWrite"),
			);
			expect(printed.split("//!optimize 2")).toHaveLength(2);
		} finally {
			cleanup();
		}
	});

	test("a directive survives when the first statement is the one being rewritten", () => {
		// The import does not have to be first: whatever statement the header
		// comments are attached to is the one they have to be taken off.
		const { printed, cleanup } = runTransform(
			`//!optimize 2
			const s = createCodec<P>();
			import { createCodec } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }`,
		);
		try {
			expect(printed.indexOf("//!optimize 2")).toBeLessThan(
				printed.indexOf("import { finishWrite as __surge_finishWrite"),
			);
			expect(printed.split("//!optimize 2")).toHaveLength(2);
		} finally {
			cleanup();
		}
	});

	test("a header comment above a directive keeps its order", () => {
		const { printed, cleanup } = runTransform(
			`//!native
			// What this file is for.
			import { createCodec } from "@rbxts/surge";
			interface P { tags: string[]; next?: P; }
			const s = createCodec<P>();`,
		);
		try {
			expect(printed.indexOf("//!native")).toBeLessThan(printed.indexOf("// What this file is for."));
			expect(printed.indexOf("// What this file is for.")).toBeLessThan(
				printed.indexOf("import { finishWrite as __surge_finishWrite"),
			);
		} finally {
			cleanup();
		}
	});
});

describe("transform readChecks option", () => {
	test("readChecks: true emits the bounds checks, and the same shape without them does not", () => {
		const source = `import { createCodec } from "@rbxts/surge";
			interface P { x: number; list: Array<number>; }
			const guarded = createCodec<P>({ readChecks: true });
			const plain = createCodec<P>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(0);
			// One call site checked and one not, in one file: the option is per
			// call site, so a place can hold a boundary serializer and its own.
			expect(printed.match(/@rbxts\/surge: deserialize read past the end/g)?.length).toBeGreaterThan(0);
			const [guardedHalf, plainHalf] = printed.split("const plain =");
			expect(guardedHalf).toContain("@rbxts/surge: ");
			expect(plainHalf).not.toContain("@rbxts/surge: ");
		} finally {
			cleanup();
		}
	});

	test("generated code with readChecks still type-checks in a second program", () => {
		expect(
			typeErrorsOfGeneratedCode(
				`import { createCodec } from "@rbxts/surge";
				interface P { x: number; list: Array<string>; map: Map<string, number>; tag: "a" | "b"; }
				const s = createCodec<P>({ readChecks: true });`,
			),
		).toEqual([]);
	});

	test("readChecks makes deserialize take unknown and check what it was given", () => {
		const source = `import { createCodec } from "@rbxts/surge";
			interface P { x: number; }
			const guarded = createCodec<P>({ readChecks: true });
			const plain = createCodec<P>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(0);
			const [guardedHalf, plainHalf] = printed.split("const plain =");
			expect(guardedHalf).toContain("deserialize: (input: unknown) => {");
			expect(guardedHalf).toContain('if (!typeIs(input, "buffer")) {');
			expect(guardedHalf).toContain("@rbxts/surge: deserialize was given something other than a buffer");
			expect(plainHalf).toContain("deserialize: (input: buffer) => {");
		} finally {
			cleanup();
		}
	});

	// The shape checked is the `Serialized<T>` the call site declares: read from
	// `serialize`'s result, or at a `createDeserializer` call site from
	// `deserialize`'s first call signature. It holds for a shape whose declared
	// table the walk never fills as well.
	test.each([
		["createCodec", "a blob", "interface P { x: number; part: Instance; }", true],
		["createDeserializer", "a blob", "interface P { x: number; part: Instance; }", true],
		["createDeserializer", "a declared table it never fills", `interface P { _nominal_P: "p"; x: number; }`, false],
	])("a readChecks %s of %s requires the table", (factory, _name, declaration, readsBlobs) => {
		const { printed, diagnostics, cleanup } = runTransform(
			`import { ${factory} } from "@rbxts/surge";
			${declaration}
			const s = ${factory}<P>({ readChecks: true });`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed).toContain('if (!typeIs(input, "table")) {');
			expect(printed).toContain(
				"deserialize was given something other than a table of a buffer and a blobs array",
			);
			expect(printed).not.toContain('if (!typeIs(input, "buffer")) {');
			expect(printed.includes("const __surge_readBlobs")).toBe(readsBlobs);
		} finally {
			cleanup();
		}
	});

	// Under `readChecks`, `deserialize`'s second call signature takes `unknown`,
	// so a caller can pass what a remote delivered without a cast.
	test.each([
		["no blob", "interface T { v: number; }"],
		["a blob", "interface T { v: number; part?: Instance; }"],
		["nothing to read", `interface T { kind: "only"; }`],
	])("a caller passing unknown to a readChecks deserialize of %s passes the type check", (_name, declarations) => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec, createDeserializer } from "@rbxts/surge";
			${declarations}
			const codec = createCodec<T>({ readChecks: true });
			const read = createDeserializer<T>({ readChecks: true });
			export function receive(input: unknown): T {
				return codec.deserialize(codec.serialize(read(input)));
			}`,
		);
		expect(errors).toEqual([]);
	});

	test("without readChecks, deserialize does not take unknown", () => {
		const errors = typeErrorsOfGeneratedCode(
			`import { createCodec } from "@rbxts/surge";
			interface T { v: number; }
			const codec = createCodec<T>();
			export function receive(input: unknown): T {
				return codec.deserialize(input);
			}`,
		);
		expect(errors).toHaveLength(1);
	});

	// The value decides what is emitted, so it cannot be one the game works out
	// as it runs; defaulting it to false would leave the boundary unchecked.
	test("a readChecks value that is not a literal reports a diagnostic", () => {
		const source = `import { createCodec } from "@rbxts/surge";
			interface P { x: number; }
			declare const untrusted: boolean;
			const s = createCodec<P>({ readChecks: untrusted });`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain('must be written as "true" or "false"');
			expect(diagnostics[0].start).toBe(source.indexOf("untrusted }"));
			expect(printed).toContain("createCodec<P>({ readChecks: untrusted })");
		} finally {
			cleanup();
		}
	});

	test("an unknown option reports a diagnostic", () => {
		const { diagnostics, cleanup } = runTransform(
			`import { createCodec } from "@rbxts/surge";
			interface P { x: number; }
			const s = createCodec<P>({ readChecks: true, ...{} });`,
		);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain('options take "readChecks", "writeChecks" and "guards"');
		} finally {
			cleanup();
		}
	});

	// There is no read path to check, so accepting it would say otherwise.
	test("readChecks on createSerializer reports a diagnostic", () => {
		const { diagnostics, cleanup } = runTransform(
			`import { createSerializer } from "@rbxts/surge";
			interface P { x: number; }
			const s = createSerializer<P>({ readChecks: true });`,
		);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain(
				'createSerializer() has no read side, so it takes no "readChecks"',
			);
		} finally {
			cleanup();
		}
	});
});

describe("transform writeChecks option", () => {
	test("writeChecks: true emits the write-side checks, and the same shape without them does not", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface P { name: DataType.Length<string, DataType.u8>; code: DataType.Exact<string, 4>; }
			const guarded = createCodec<P>({ writeChecks: true });
			const plain = createCodec<P>();`;
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(0);
			const [guardedHalf, plainHalf] = printed.split("const plain =");
			expect(guardedHalf).toContain("@rbxts/surge: serialize given a value whose count does not fit");
			expect(guardedHalf).toContain("@rbxts/surge: serialize given a value whose length is not");
			expect(plainHalf).not.toContain("@rbxts/surge: ");
		} finally {
			cleanup();
		}
	});

	test("createSerializer takes writeChecks, and its generated code type-checks", () => {
		expect(
			typeErrorsOfGeneratedCode(
				`import { DataType, createSerializer } from "@rbxts/surge";
				interface P { list: DataType.Length<Array<number>, DataType.u16>; pair: DataType.Exact<Array<string | undefined>, 2>; tags: DataType.Length<Map<string, number>, DataType.u8>; }
				const s = createSerializer<P>({ writeChecks: true });`,
			),
		).toEqual([]);
	});

	test("a width brand and a Vector are checked under writeChecks, and the generated code type-checks", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface P { health: DataType.u8; velocity: DataType.Vector3D<DataType.i16>; ratio: DataType.f32; }
			const guarded = createCodec<P>({ writeChecks: true });`;
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		const { printed, diagnostics, cleanup } = runTransform(source);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed).toContain("DataType.u8 width cannot hold");
			expect(printed.match(/DataType\.i16 width cannot hold/g)).toHaveLength(3);
			expect(printed).not.toContain("DataType.f32 width");
		} finally {
			cleanup();
		}
	});

	// There is no write path to check, so accepting it would say otherwise.
	test("writeChecks on createDeserializer reports a diagnostic", () => {
		const { diagnostics, cleanup } = runTransform(
			`import { createDeserializer } from "@rbxts/surge";
			interface P { x: number; }
			const d = createDeserializer<P>({ writeChecks: true });`,
		);
		try {
			expect(diagnostics).toHaveLength(1);
			expect(diagnostics[0].messageText).toContain(
				'createDeserializer() has no write side, so it takes no "writeChecks"',
			);
		} finally {
			cleanup();
		}
	});
});

describe("transform guards option", () => {
	/** The diagnostics of `source`, by message, after the transform. */
	function diagnosticsOf(source: string): string[] {
		const { diagnostics, cleanup } = runTransform(source);
		try {
			return diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
		} finally {
			cleanup();
		}
	}

	// As the printed string literal spells them, quotes escaped.
	const READ_REJECTS = 'deserialize read a value its \\"username\\" guard rejects';
	const WRITE_REJECTS = 'serialize given a value its \\"username\\" guard rejects';

	test.each([
		["{ readChecks: true, guards: { username: (name) => name.size() > 0 } }", true, false],
		["{ writeChecks: true, guards: { username: (name) => name.size() > 0 } }", false, true],
		["{ readChecks: true, writeChecks: true, guards: { username: (name) => name.size() > 0 } }", true, true],
	])("createCodec<P>(%s) calls the guard on the sides whose flag is on", (options, read, write) => {
		const { printed, diagnostics, cleanup } = runTransform(
			`import { DataType, createCodec } from "@rbxts/surge";
			interface P { name: DataType.Guarded<string, "username">; }
			const s = createCodec<P>(${options});`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			expect(printed.includes(READ_REJECTS)).toBe(read);
			expect(printed.includes(WRITE_REJECTS)).toBe(write);
		} finally {
			cleanup();
		}
	});

	// A mapped type over a `Guarded` on a collection reaches the guard as the
	// mapped type, and roblox-ts type-checks that call.
	test.each([
		["number[]", "readonly number[]"],
		["[number, string]", "readonly [number, string]"],
		["Map<string, number>", "ReadonlyMap<string, number>"],
		["Set<string>", "ReadonlySet<string>"],
	])("the generated code for a Readonly over a Guarded %s type-checks", (mutable, readonly) => {
		for (const base of [mutable, readonly]) {
			const source = `import { DataType, createCodec } from "@rbxts/surge";
				interface P { v: Readonly<DataType.Guarded<${base}, "k">>; }
				const s = createCodec<P>({ readChecks: true, writeChecks: true, guards: { k: (v) => v !== undefined } });`;
			expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		}
	});

	// The guard is read once, where the factory runs, as the argument of a
	// closure parameter, and the parameter's type gives an arrow written in the
	// literal its parameter's type once it has left the literal.
	test("each guard is evaluated once into a closure parameter, and the generated code type-checks", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface P { name: DataType.Guarded<string, "username">; alias: DataType.Guarded<string, "username">; }
			const s = createCodec<P>({ readChecks: true, writeChecks: true, guards: { username: (name) => name.size() > 0 } });`;
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		const { printed, cleanup } = runTransform(source);
		try {
			expect(printed.match(/name\.size\(\) > 0/g)).toHaveLength(1);
			expect(printed).toContain('function (__surge_guard1: __surge_Guards<P>["username"]) {');
			expect(printed).toContain("}((name) => name.size() > 0)");
			expect(printed).toContain("type Guards as __surge_Guards");
			// One key at two positions: one guard, called at each.
			expect(printed.match(/__surge_guard1\(/g)).toHaveLength(4);
		} finally {
			cleanup();
		}
	});

	// Every position a guarded value can take, on both sides, including those
	// the packed region of an object writes as bits and so never reach
	// `writeField` or `readField`.
	test("a guard at every kind of position type-checks and is called on both sides", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			type Name = DataType.Guarded<string, "name">;
			interface Node { label: Name; children: Array<Node>; }
			interface P {
				list: Array<DataType.Guarded<DataType.u8, "byte">>;
				maybe?: Name;
				either: Name | number;
				map: Map<string, DataType.Guarded<{ x: number }, "point">>;
				counted: DataType.Length<DataType.Guarded<Array<number>, "list">, DataType.u8>;
				nested: DataType.Guarded<DataType.Guarded<string, "inner">, "outer">;
				packed: DataType.Packed<{
					on: DataType.Guarded<boolean, "on">;
					flag?: DataType.Guarded<boolean, "flag">;
					count?: DataType.Guarded<DataType.u8, "count">;
					pick: DataType.Guarded<{ kind: "a" } | { kind: "b"; n: number }, "pick">;
				}>;
				first: DataType.u8;
				inRun: DataType.Packed<{
					lit: DataType.Guarded<boolean, "lit">;
					dim?: DataType.Guarded<boolean, "dim">;
				}>;
				last: DataType.u8;
				tree: Node;
			}
			const s = createCodec<P>({
				readChecks: true,
				writeChecks: true,
				guards: {
					name: (value) => value.size() > 0,
					byte: (value) => value < 200,
					point: (value) => value.x === value.x,
					list: (value) => value.size() < 10,
					inner: (value) => value !== "",
					outer: (value) => value !== "x",
					on: (value) => value,
					flag: (value) => value,
					lit: (value) => value,
					dim: (value) => value,
					count: (value) => value > 0,
					pick: (value) => value.kind === "a",
				},
			});`;
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		const { printed, cleanup } = runTransform(source);
		try {
			for (const key of [
				"name",
				"byte",
				"point",
				"list",
				"inner",
				"outer",
				"on",
				"flag",
				"lit",
				"dim",
				"count",
				"pick",
			]) {
				expect(printed).toContain(`deserialize read a value its \\"${key}\\" guard rejects`);
				expect(printed).toContain(`serialize given a value its \\"${key}\\" guard rejects`);
			}
		} finally {
			cleanup();
		}
	});

	// A string that shares one reservation with the fixed-size bytes beside it
	// (Transformer 5.19) is written and read outside `writeField` and
	// `readField`: each guard is still called once on each side.
	test("a guarded string joined with a run is checked once on each side", () => {
		const source = `import { DataType, createCodec } from "@rbxts/surge";
			interface P {
				name: DataType.Guarded<string, "name">;
				level: DataType.u8;
				byKey: Map<DataType.Guarded<string, "key">, DataType.u8>;
				byValue: Map<DataType.u8, DataType.Guarded<string, "value">>;
			}
			const s = createCodec<P>({
				readChecks: true,
				writeChecks: true,
				guards: { name: (v) => v !== "", key: (v) => v !== "", value: (v) => v !== "" },
			});`;
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		const { printed, cleanup } = runTransform(source);
		try {
			for (const key of ["name", "key", "value"]) {
				expect(printed.split(`deserialize read a value its \\"${key}\\" guard rejects`)).toHaveLength(2);
				expect(printed.split(`serialize given a value its \\"${key}\\" guard rejects`)).toHaveLength(2);
			}
		} finally {
			cleanup();
		}
	});

	test("Guarded<Guarded<T, A>, B> runs A, then B", () => {
		const { printed, diagnostics, cleanup } = runTransform(
			`import { DataType, createCodec } from "@rbxts/surge";
			type Inner = DataType.Guarded<string, "inner">;
			interface P { text: DataType.Guarded<Inner, "outer">; }
			const s = createCodec<P>({ readChecks: true, writeChecks: true, guards: { outer: () => true, inner: () => true } });`,
		);
		try {
			expect(diagnostics).toHaveLength(0);
			for (const side of ["serialize given", "deserialize read"]) {
				const inner = printed.indexOf(`${side} a value its \\"inner\\" guard rejects`);
				const outer = printed.indexOf(`${side} a value its \\"outer\\" guard rejects`);
				expect(inner).toBeGreaterThan(-1);
				expect(outer).toBeGreaterThan(inner);
			}
		} finally {
			cleanup();
		}
	});

	// A guard changes no byte, so without a flag the code is the unbranded type's.
	test("without checks, a guarded type emits what its unbranded type does", () => {
		const emitted = (property: string) => {
			const { printed, diagnostics, cleanup } = runTransform(
				`import { DataType, createCodec } from "@rbxts/surge";
				interface P { ${property}; flags: DataType.Packed<{ on: boolean; off: boolean }>; }
				const s = createCodec<P>();`,
			);
			try {
				expect(diagnostics).toHaveLength(0);
				return printed.replace(property, "");
			} finally {
				cleanup();
			}
		};
		expect(emitted('name: DataType.Guarded<Array<string>, "names">')).toBe(emitted("name: Array<string>"));
	});

	test("a codec with no flag on needs no guards", () => {
		expect(
			diagnosticsOf(
				`import { DataType, createCodec, createDeserializer } from "@rbxts/surge";
				interface P { name: DataType.Guarded<string, "username">; }
				const s = createCodec<P>();
				const d = createDeserializer<P>();`,
			),
		).toEqual([]);
	});

	test.each([
		[
			"guards with no flag on",
			`createCodec<P>({ guards: { username: () => true } })`,
			`createCodec()'s "guards" run only under "readChecks: true" or "writeChecks: true"`,
		],
		[
			"guards on createSerializer with no flag on",
			`createSerializer<P>({ guards: { username: () => true } })`,
			`createSerializer()'s "guards" run only under "writeChecks: true"`,
		],
		[
			"a key the type names that guards lacks",
			`createCodec<P>({ readChecks: true })`,
			`"P" names the guards "username", which "guards" must supply`,
		],
		[
			"a key guards has that the type does not name",
			`createCodec<P>({ writeChecks: true, guards: { username: () => true, other: () => true } })`,
			`no "DataType.Guarded" in "P" names the guard "other"`,
		],
		[
			"guards that are not an object literal",
			`createCodec<P>({ readChecks: true, guards: shared })`,
			`"guards" must be written as an object literal`,
		],
		[
			"a guard written as a spread",
			`createCodec<P>({ readChecks: true, guards: { ...shared } })`,
			`each guard in "guards" must be written as "key: guard"`,
		],
		[
			"a guard written as a method",
			`createCodec<P>({ readChecks: true, guards: { username(value: string) { return true; } } })`,
			`each guard in "guards" must be written as "key: guard"`,
		],
	])("%s reports a diagnostic", (_name, call, message) => {
		const diagnostics = diagnosticsOf(
			`import { DataType, createCodec, createSerializer } from "@rbxts/surge";
			interface P { name: DataType.Guarded<string, "username">; }
			declare const shared: { username: (value: string) => boolean };
			const s = ${call};`,
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]).toContain(message);
	});

	test.each([
		["a union", `DataType.Guarded<string, "a" | "b">`],
		["string", `DataType.Guarded<string, string>`],
		["a template literal type", "DataType.Guarded<string, `id${string}`>"],
		["a union, re-aliased", `Keyed`],
	])("a key that is %s reports a diagnostic", (_name, property) => {
		const diagnostics = diagnosticsOf(
			`import { DataType, createCodec } from "@rbxts/surge";
			type Keyed = DataType.Guarded<number, "x" | "y">;
			interface P { value: ${property}; }
			const s = createCodec<P>();`,
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]).toContain(`"DataType.Guarded"'s key must be one string literal`);
	});

	test("one key at two positions of different types reports a diagnostic", () => {
		const diagnostics = diagnosticsOf(
			`import { DataType, createCodec } from "@rbxts/surge";
			interface P { a: DataType.Guarded<string, "same">; b: DataType.Guarded<number, "same">; }
			const s = createCodec<P>();`,
		);
		expect(diagnostics).toHaveLength(1);
		expect(diagnostics[0]).toContain(`the guard "same" is named for "string" and for "number"`);
	});
});

// Positions whose `Field` the walk builds without `walk`, or whose type is not
// only `Guarded`: each keeps its guard, and a guard still changes no byte.
describe("transform guards on positions the walk builds itself", () => {
	/** Each key's guard calls on each side, by the messages that name it, with the diagnostics. */
	function checksOf(source: string): {
		diagnostics: string[];
		read: (key: string) => number;
		write: (key: string) => number;
	} {
		const { printed, diagnostics, cleanup } = runTransform(source);
		cleanup();
		const count = (text: string) => printed.split(text).length - 1;
		return {
			diagnostics: diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " ")),
			read: (key) => count(`deserialize read a value its \\"${key}\\" guard rejects`),
			write: (key) => count(`serialize given a value its \\"${key}\\" guard rejects`),
		};
	}

	/** What `createCodec<P>()` emits for `P`, from the call site on. */
	function emittedWithoutChecks(declaration: string): string {
		const { printed, diagnostics, cleanup } = runTransform(
			`import { DataType, createCodec } from "@rbxts/surge";
			${declaration}
			const s = createCodec<P>();`,
		);
		cleanup();
		expect(diagnostics).toHaveLength(0);
		return printed.slice(printed.indexOf("const s ="));
	}

	const codec = (declaration: string, guards: string, flags = "readChecks: true, writeChecks: true") =>
		`import { DataType, createCodec } from "@rbxts/surge";
		${declaration}
		const s = createCodec<P>({ ${flags}, guards: { ${guards} } });`;

	test("an opaque member of a union keeps its guard", () => {
		const source = codec(
			`interface P { target: DataType.Guarded<BasePart, "part"> | Vector3; }`,
			`part: (part) => part.Anchored`,
		);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("part"), checks.write("part")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	test("a guarded opaque member that shares the blob variant with another reports a diagnostic", () => {
		const checks = checksOf(
			codec(`interface P { target: DataType.Guarded<Part, "a"> | Model | Vector3; }`, `a: () => true`),
		);
		expect(checks.diagnostics).toHaveLength(1);
		expect(checks.diagnostics[0]).toContain(`the guard "a" is on one of this union's opaque members`);
		// One key names one type, so the only guard that can run there is on the whole union.
		expect(checks.diagnostics[0]).toContain("-- guard the whole union instead.");
	});

	test("a guard on a whole union with opaque members runs once, and the generated code type-checks", () => {
		const source = codec(
			`interface P { target: DataType.Guarded<Part | Model | Vector3, "a">; }`,
			`a: (target) => target !== undefined`,
		);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("a"), checks.write("a")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	test("a guarded variant of a packed tagged union keeps its guard and its bytes", () => {
		const declaration = (variant: string) =>
			`interface P { f: DataType.Packed<{ pick: ${variant} | { kind: "b" } }>; }`;
		const source = codec(
			declaration(`DataType.Guarded<{ kind: "a"; n: DataType.u8 }, "g">`),
			`g: (pick) => pick.n < 10`,
		);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("g"), checks.write("g")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		expect(emittedWithoutChecks(declaration(`DataType.Guarded<{ kind: "a"; n: DataType.u8 }, "g">`))).toBe(
			emittedWithoutChecks(declaration(`{ kind: "a"; n: DataType.u8 }`)),
		);
	});

	test("the element of a packed Set keeps its guard, for each member present", () => {
		const source = codec(
			`interface P { flags: DataType.Packed<{ perms: Set<DataType.Guarded<"kick" | "ban", "perm">> }>; }`,
			`perm: (perm) => perm !== "ban"`,
		);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("perm"), checks.write("perm")]).toEqual([2, 2]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	// With the checks off, no guard is emitted, so this says nothing about
	// the checks themselves: the test above covers both sides.
	test("without checks, a packed Set of a guarded element emits what the unguarded Set does", () => {
		expect(
			emittedWithoutChecks(
				`interface P { flags: DataType.Packed<{ perms: Set<DataType.Guarded<"kick" | "ban", "perm">> }>; }`,
			),
		).toBe(emittedWithoutChecks(`interface P { flags: DataType.Packed<{ perms: Set<"kick" | "ban"> }>; }`));
	});

	test("a guarded variant of a tagged union keeps its guard and its bytes", () => {
		const variant = `DataType.Guarded<{ kind: "a"; n: DataType.u8 }, "g"> | { kind: "b" }`;
		const source = codec(`interface P { pick: ${variant}; }`, `g: (pick) => pick.n < 10`);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("g"), checks.write("g")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
		expect(
			diagnosticsOfSource(`import { DataType, createCodec } from "@rbxts/surge";
			interface P { pick: ${variant}; }
			const s = createCodec<P>({ readChecks: true });`),
		).toEqual([`"P" names the guards "g", which "guards" must supply while "readChecks" or "writeChecks" is on.`]);
		expect(emittedWithoutChecks(`interface P { pick: ${variant}; }`)).toBe(
			emittedWithoutChecks(`interface P { pick: { kind: "a"; n: DataType.u8 } | { kind: "b" }; }`),
		);
	});

	test.each([
		["an intersection", `type Admin = DataType.Guarded<User, "user"> & { role: string };`],
		["an extension", `interface Admin extends DataType.Guarded<User, "user"> { role: string }`],
	])("%s of a guarded type keeps every property", (_name, admin) => {
		const user = `interface User { name: string; }`;
		expect(emittedWithoutChecks(`${user} ${admin} interface P { admin: Admin; }`)).toBe(
			emittedWithoutChecks(`${user} type Admin = User & { role: string }; interface P { admin: Admin; }`),
		);
		const source = codec(`${user} ${admin} interface P { admin: Admin; }`, `user: (user) => user.name !== ""`);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("user"), checks.write("user")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	// An intersection can merge into a property the guarded type has, and
	// distributes over a guarded union: either way the result holds data
	// the guarded type does not, and is walked whole.
	test.each([
		[
			"merges into a property of the guarded type",
			`interface User { name: string; profile: { level: number } }`,
			`DataType.Guarded<User, "user"> & { profile: { coins: number } }`,
			`User & { profile: { coins: number } }`,
			`user: (user) => user.name !== ""`,
		],
		[
			"adds to each member of a guarded union",
			`interface User { kind: "move"; x: number } interface Chat { kind: "chat"; text: string }`,
			`DataType.Guarded<User | Chat, "user"> & { seq: DataType.u16 }`,
			`(User | Chat) & { seq: DataType.u16 }`,
			`user: (user) => user.kind === "chat" || user.x === user.x`,
		],
	])("an intersection that %s keeps every property", (_name, declarations, guarded, plain, guard) => {
		expect(emittedWithoutChecks(`${declarations} interface P { v: ${guarded}; }`)).toBe(
			emittedWithoutChecks(`${declarations} interface P { v: ${plain}; }`),
		);
		const source = codec(`${declarations} interface P { v: ${guarded}; }`, guard);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("user"), checks.write("user")]).toEqual([1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	// `any` is assignable both ways to every type, so `{ x: any }` would
	// pass for `{ x: string }`, and the guard would take `{ x: any }`.
	test("one key on a type with an any and on another type is named for two types", () => {
		const checks = checksOf(
			codec(
				`interface P { a: DataType.Guarded<{ x: any }, "k">; b: DataType.Guarded<{ x: string }, "k">; }`,
				`k: () => true`,
			),
		);
		expect(checks.diagnostics.filter((d) => d.startsWith(`the guard "k" is named for`))).toHaveLength(1);
	});

	test("a union of guarded members with different keys guards each member", () => {
		const source = codec(
			`interface P { v: DataType.Guarded<string, "s"> | DataType.Guarded<number, "n">; }`,
			`s: (s) => s !== "", n: (n) => n > 0`,
		);
		const checks = checksOf(source);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("s"), checks.write("s"), checks.read("n"), checks.write("n")]).toEqual([1, 1, 1, 1]);
		expect(typeErrorsOfGeneratedCode(source)).toEqual([]);
	});

	test("one key on two identical types written apart is one guard", () => {
		const checks = checksOf(
			codec(
				`interface P { a: DataType.Guarded<{ x: number }, "pt">; b: DataType.Guarded<{ x: number }, "pt">; }`,
				`pt: (pt) => pt.x === pt.x`,
			),
		);
		expect(checks.diagnostics).toEqual([]);
		expect([checks.read("pt"), checks.write("pt")]).toEqual([2, 2]);
	});

	// A recursion helper's body leaves its own guards to the call sites, which
	// all carry them, so each value is checked once.
	test("a guarded recursive Length is checked at each helper call, not in the helper", () => {
		const { printed, diagnostics, cleanup } = runTransform(
			codec(
				`type Rows = DataType.Length<DataType.Guarded<Rows[], "rows">, DataType.u8>; interface P { rows: Rows; }`,
				`rows: (rows) => rows.size() < 10`,
			),
		);
		cleanup();
		expect(diagnostics).toHaveLength(0);
		const count = (text: string) => printed.split(text).length - 1;
		// One check for each call of a helper, none in a helper's own body.
		const calls = (side: string) => count(`_${side}(`) - count(`function surge_`) / 2;
		expect(count(`serialize given a value its \\"rows\\" guard rejects`)).toBe(calls("write"));
		expect(count(`deserialize read a value its \\"rows\\" guard rejects`)).toBe(calls("read"));
	});

	// The guard is evaluated where the factory is called, so an arrow keeps
	// the `this` of the method it is written in.
	test("a guard that uses this type-checks inside a method", () => {
		expect(
			typeErrorsOfGeneratedCode(`import { DataType, createCodec } from "@rbxts/surge";
			interface P { name: DataType.Guarded<string, "username">; }
			class Names {
				private readonly longest = 20;
				public codec() {
					return createCodec<P>({ readChecks: true, guards: { username: (name) => name.size() <= this.longest } });
				}
			}
			export = Names;`),
		).toEqual([]);
	});
});

function diagnosticsOfSource(source: string): string[] {
	const { diagnostics, cleanup } = runTransform(source);
	cleanup();
	return diagnostics.map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, " "));
}
