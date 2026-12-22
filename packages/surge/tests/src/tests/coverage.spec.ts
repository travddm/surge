//!optimize 2
import { Assert, Fact } from "@rbxts/runit";
import { DataType, createCodec } from "@rbxts/surge";

import { difference } from "../support";

interface WithCollections {
	items: number[];
	pair: [string, number];
	record: Record<string, number>;
	map: Map<string, number>;
	set: Set<string>;
}
const collectionsSerializer = createCodec<WithCollections>();

interface WithRobloxTypes {
	position: Vector3;
	orientation: CFrame;
	tint: Color3;
	rig: Enum.HumanoidRigType;
}
const robloxSerializer = createCodec<WithRobloxTypes>();

// Wire format 4.6 in docs/specs/wire-format.md: Vector2 gets its own real 2xf32
// encoding instead of going through the blob channel.
interface WithVector2 {
	offset: Vector2;
}
const vector2Serializer = createCodec<WithVector2>();

// Transformer 4.1 in docs/specs/transformer.md: a Roblox datatype with no encoding of its own
// (unlike Vector2/Vector3/CFrame/Color3 above) must still round-trip, via its
// `_nominal_Vector2int16` brand routing it to the blob channel
// instead of being walked structurally.
interface WithUnencodedDatatype {
	offset: Vector2int16;
}
const unencodedDatatypeSerializer = createCodec<WithUnencodedDatatype>();

type Shape = { kind: "circle"; radius: number } | { kind: "rect"; width: number; height: number };
const shapeSerializer = createCodec<Shape>();

type StringOrNumber = string | number;
const guardedSerializer = createCodec<StringOrNumber>();

interface Flags {
	a: DataType.Packed<boolean>;
	b: DataType.Packed<boolean>;
	c: DataType.Packed<boolean>;
}
const flagsSerializer = createCodec<Flags>();

interface TreeNode {
	value: number;
	children: TreeNode[];
}
const treeSerializer = createCodec<TreeNode>();

// Each note below that opens with a name is a regression for the review finding of that
// name, listed with what closed it in docs/research/september-2026-review.md.

// walk-type-identity: two instantiations of one generic interface must
// classify independently (keyed by `ts.Type`, not the shared declaration
// symbol) instead of one silently reusing the other's `Field`.
interface Box<T> {
	v: T;
}
interface WithGenerics {
	a: Box<number>;
	b: Box<string>;
}
const genericsSerializer = createCodec<WithGenerics>();

// recursive-union-types: a recursive discriminated union used to crash
// the whole `rbxtsc` build with an uncaught stack overflow instead of
// compiling to a recursion helper.
type Expr = { kind: "num"; v: number } | { kind: "add"; l: Expr; r: Expr };
const exprSerializer = createCodec<Expr>();

// walker-emitter-robustness: property names that are not identifiers
// used to emit `value.my-key`/`value.0`, which is invalid TypeScript.
interface WithOddKeys {
	"my-key": number;
	0: string;
	// A different table key from `1` in Luau, so the generated code must quote it as well.
	"1": string;
	plain: boolean;
}
const oddKeysSerializer = createCodec<WithOddKeys>();

// walker-emitter-robustness: a Roblox datatype as a bare union member used
// to crash the emitter (`guardFor` had no case for it).
type PlacementOrLabel = CFrame | Vector2 | string;
const datatypeUnionSerializer = createCodec<PlacementOrLabel>();

// walker-emitter-robustness: so did a recursive object type as a bare
// union member.
interface Chain {
	label: string;
	next: Chain | string;
}
const chainSerializer = createCodec<Chain>();

// walker-emitter-robustness: a re-aliased `Packed<T>` used to be walked
// structurally, leaving the booleans byte-aligned and serializing the
// `_surge_packed` brand property as an extra field.
type PackedPair = DataType.Packed<{ first: boolean; second: boolean }>;
const packedPairSerializer = createCodec<PackedPair>();

// Transformer 5.8 in docs/specs/transformer.md: 100 fixed-size fields in one function used to
// exceed Luau's 200 registers, which fails when the module loads.
type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
type Wide = { [K in `f${"0" | "1"}${Digit}${Digit}`]: number };
const WIDE_FIELD_COUNT = 200;
const wideSerializer = createCodec<Wide>();
// Transformer 5.18: an element that declares more locals than a run holds is not
// reserved with the rest of the array, so its own fields can still be
// emitted in blocks.
const wideListSerializer = createCodec<{ rows: Wide[] }>();

// Transformer 5.5 and 5.8: a run through nested objects has to stay inside one
// block once the object is emitted in blocks.
interface Cell {
	x: number;
	at: { y: DataType.u8 };
}
type WideCells = { [K in `c${Digit}${Digit}`]: Cell };
const CELL_COUNT = 100;
const wideCellsSerializer = createCodec<WideCells>();

// Transformer 5.5: a run counts the locals each property declares, thirteen
// for a CFrame, five in the axis-angle form and six in the quantized one.
// Counted as one each, 31 CFrames next to the 32 locals sixteen strings bind ahead of a sized result (5.20) took
// `serialize` past Luau's 200 locals.
type Labels = { [K in `s${"0" | "1"}${"0" | "1" | "2" | "3" | "4" | "5" | "6" | "7"}`]: string };
type FrameKey = `c${"0" | "1" | "2"}${Digit}` | "c30";
type Frames = { [K in FrameKey]: CFrame };
type QuantizedFrames = { [K in FrameKey]: DataType.Transform<DataType.Quantized> };
interface LabelledQuantizedFrames extends Labels, QuantizedFrames {}
const labelledQuantizedFramesSerializer = createCodec<LabelledQuantizedFrames>();
interface LabelledFrames extends Labels, Frames {}
const labelledFramesSerializer = createCodec<LabelledFrames>();
type AxisAngleFrames = { [K in FrameKey]: DataType.Transform<DataType.AxisAngle> };
interface LabelledAxisAngleFrames extends Labels, AxisAngleFrames {}
const labelledAxisAngleFramesSerializer = createCodec<LabelledAxisAngleFrames>();
interface LabelledFrameSets {
	meta: Labels;
	frames: Frames;
	more: Frames;
}
const labelledFrameSetsSerializer = createCodec<LabelledFrameSets>();

// Transformer 5.20: the size of 300 strings is 301 terms, which as one chain of
// additions took `serialize` past Luau's 255 registers.
type ManyStrings = { [K in `t${"0" | "1" | "2"}${Digit}${Digit}`]: string };
const MANY_STRINGS = 300;
const manyStringsSerializer = createCodec<ManyStrings>();

// walker-emitter-robustness: a user declaration named after an injected
// `@rbxts/surge` import used to collide with it.
function grow(): string {
	return "the user's own grow";
}

// The enum-encoding finding's `Enum.KeyCode` width/O(1)-table fixture intentionally
// does not live here: the generated `{[name]: index}`/`EnumItem[]`
// tables are module constants built from *every* member up front (matching
// real Roblox), and this suite's headless Lune harness (Test harness 4.5 in
// docs/specs/test-harness.md) doesn't implement every
// real `Enum.KeyCode` member (confirmed missing at least `ButtonBack`), so
// simply loading such a module here throws before any test body runs.
// Covered instead at the transformer level -- `emit.test.ts` pins the u16
// width and table-lookup codegen, and `golden.test.mjs` asserts the same
// against this suite's own real compiled `coverage.spec.luau`.

class CoverageTest {
	@Fact
	public roundTripsCollections(): void {
		const value: WithCollections = {
			items: [1, 2, 3],
			pair: ["a", 1],
			record: { x: 1, y: 2 },
			map: new Map<string, number>([["k", 9]]),
			set: new Set<string>(["p", "q"]),
		};
		const buffer = collectionsSerializer.serialize(value);
		Assert.equal(undefined, difference(value, collectionsSerializer.deserialize(buffer)));
	}

	@Fact
	public roundTripsRobloxTypes(): void {
		const value: WithRobloxTypes = {
			position: new Vector3(1, 2, 3),
			orientation: new CFrame(1, 2, 3),
			// A multiple of 1/255 per channel: a `Color3` is stored as 3 x u8.
			tint: Color3.fromRGB(128, 64, 191),
			rig: Enum.HumanoidRigType.R15,
		};
		const buffer = robloxSerializer.serialize(value);
		// Every component above is exact in an f32, so each datatype compares
		// equal. `roblox.spec.ts` covers a `CFrame` with a rotation.
		Assert.equal(undefined, difference(value, robloxSerializer.deserialize(buffer)));
	}

	@Fact
	public roundTripsVector2(): void {
		const value: WithVector2 = { offset: new Vector2(4, 5) };
		const buf = vector2Serializer.serialize(value);
		// 2xf32, not the 0-byte blob channel -- this is the real encoding
		// of Wire format 4.6, not the blob fallback.
		Assert.equal(8, buffer.len(buf));
		const result = vector2Serializer.deserialize(buf);
		Assert.fuzzyEqual(value.offset.X, result.offset.X, 0.001);
		Assert.fuzzyEqual(value.offset.Y, result.offset.Y, 0.001);
	}

	@Fact
	public roundTripsUnencodedDatatypeAsAnOpaqueBlob(): void {
		const value: WithUnencodedDatatype = { offset: new Vector2int16(4, 5) };
		const { buffer: buf, blobs } = unencodedDatatypeSerializer.serialize(value);
		// Nothing is written into the buffer for a blob field -- this is the
		// whole point of the blob channel, and a real byte-size
		// assertion (not just round-trip equality) is what would have caught
		// the walker recursing into Vector2int16's declared properties instead.
		Assert.equal(0, buffer.len(buf));
		const result = unencodedDatatypeSerializer.deserialize({ buffer: buf, blobs });
		Assert.equal(value.offset, result.offset);
	}

	@Fact
	public roundTripsTaggedUnion(): void {
		for (const value of [
			{ kind: "rect", width: 2, height: 3 },
			{ kind: "circle", radius: 1.5 },
		] as Shape[]) {
			const buffer = shapeSerializer.serialize(value);
			Assert.equal(undefined, difference(value, shapeSerializer.deserialize(buffer)));
		}
	}

	@Fact
	public roundTripsGuardedUnion(): void {
		const stringValue: StringOrNumber = "hello";
		const numberValue: StringOrNumber = 42;
		const buf1 = guardedSerializer.serialize(stringValue);
		Assert.equal(stringValue, guardedSerializer.deserialize(buf1));
		const buf2 = guardedSerializer.serialize(numberValue);
		Assert.equal(numberValue, guardedSerializer.deserialize(buf2));
	}

	@Fact
	public roundTripsPackedBooleans(): void {
		const value: Flags = { a: true, b: false, c: true };
		const buf = flagsSerializer.serialize(value);
		// Asserts the packed size, not just round-trip equality -- three
		// unpacked booleans would also round-trip correctly while silently
		// costing 3 bytes instead of 1, which a pure equality check can't catch.
		Assert.equal(1, buffer.len(buf));
		const result = flagsSerializer.deserialize(buf);
		Assert.equal(value.a, result.a);
		Assert.equal(value.b, result.b);
		Assert.equal(value.c, result.c);
	}

	@Fact
	public roundTripsRecursiveType(): void {
		const value: TreeNode = { value: 1, children: [{ value: 2, children: [] }] };
		const buffer = treeSerializer.serialize(value);
		const result = treeSerializer.deserialize(buffer);
		Assert.equal(value.value, result.value);
		Assert.equal(value.children[0].value, result.children[0].value);
	}

	@Fact
	public roundTripsTwoInstantiationsOfOneGeneric(): void {
		const value: WithGenerics = { a: { v: 7 }, b: { v: "seven" } };
		const buffer = genericsSerializer.serialize(value);
		const result = genericsSerializer.deserialize(buffer);
		// Asserts both instantiations decode with their own type, not `b`
		// silently sharing `a`'s `f64` field classification.
		Assert.equal(value.a.v, result.a.v);
		Assert.equal(value.b.v, result.b.v);
	}

	@Fact
	public roundTripsRecursiveDiscriminatedUnion(): void {
		const value: Expr = { kind: "add", l: { kind: "num", v: 1 }, r: { kind: "num", v: 2 } };
		const buffer = exprSerializer.serialize(value);
		const result = exprSerializer.deserialize(buffer);
		Assert.equal(value.kind, result.kind);
		if (value.kind === "add" && result.kind === "add") {
			Assert.equal(value.l.kind, result.l.kind);
			Assert.equal(value.r.kind, result.r.kind);
		}
	}

	@Fact
	public roundTripsPackedBooleansAfterALargerPriorPayload(): void {
		// Regression for the wire-format-determinism finding: the packed byte is now
		// computed from all its bits at once, so any bits unused by this
		// payload's field count must come back zero even when the shared
		// scratch buffer still holds a larger previous payload's bytes here.
		flagsSerializer.serialize({ a: true, b: true, c: true });
		const buf = flagsSerializer.serialize({ a: true, b: false, c: false });
		Assert.equal(1, buffer.readu8(buf, 0));
		const result = flagsSerializer.deserialize(buf);
		Assert.true(result.a);
		Assert.false(result.b);
		Assert.false(result.c);
	}
	@Fact
	public roundTripsPropertyNamesThatAreNotIdentifiers(): void {
		const value: WithOddKeys = { "my-key": 7, 0: "zero", "1": "one", plain: true };
		const buffer = oddKeysSerializer.serialize(value);
		const result = oddKeysSerializer.deserialize(buffer);
		Assert.equal(value["my-key"], result["my-key"]);
		Assert.equal(value[0], result[0]);
		Assert.equal(value["1"], result["1"]);
		Assert.equal(value.plain, result.plain);
	}

	@Fact
	public roundTripsRobloxDatatypesAsUnionMembers(): void {
		const label: PlacementOrLabel = "spawn";
		const buf1 = datatypeUnionSerializer.serialize(label);
		Assert.equal(label, datatypeUnionSerializer.deserialize(buf1));

		const buf2 = datatypeUnionSerializer.serialize(new Vector2(4, 5));
		const offset = datatypeUnionSerializer.deserialize(buf2);
		Assert.true(typeIs(offset, "Vector2"));
		Assert.fuzzyEqual(5, (offset as Vector2).Y, 0.001);

		const buf3 = datatypeUnionSerializer.serialize(new CFrame(1, 2, 3));
		const placement = datatypeUnionSerializer.deserialize(buf3);
		Assert.true(typeIs(placement, "CFrame"));
		Assert.fuzzyEqual(3, (placement as CFrame).Position.Z, 0.001);
	}

	@Fact
	public roundTripsARecursiveTypeAsAUnionMember(): void {
		const value: Chain = { label: "a", next: { label: "b", next: "end" } };
		const buffer = chainSerializer.serialize(value);
		const result = chainSerializer.deserialize(buffer);
		const nextLink = result.next;
		Assert.true(typeIs(nextLink, "table"));
		if (typeIs(nextLink, "table")) {
			Assert.equal("b", nextLink.label);
			Assert.equal("end", nextLink.next);
		}
	}

	@Fact
	public roundTripsAReAliasedPacked(): void {
		const value: PackedPair = { first: true, second: false };
		const buf = packedPairSerializer.serialize(value);
		// One byte: both booleans packed, and no presence byte for the brand property.
		Assert.equal(1, buffer.len(buf));
		const result = packedPairSerializer.deserialize(buf);
		Assert.true(result.first);
		Assert.false(result.second);
	}

	@Fact
	public roundTripsAnObjectWiderThanTheLocalRegisterLimit(): void {
		const fields = {} as Record<string, number>;
		for (const i of $range(0, WIDE_FIELD_COUNT - 1)) {
			fields[string.format("f%03d", i)] = i;
		}
		const buf = wideSerializer.serialize(fields as Wide);
		Assert.equal(WIDE_FIELD_COUNT * 8, buffer.len(buf));
		const result = wideSerializer.deserialize(buf) as Record<string, number>;
		for (const i of $range(0, WIDE_FIELD_COUNT - 1)) {
			Assert.equal(i, result[string.format("f%03d", i)]);
		}
	}

	@Fact
	public roundTripsAnArrayOfObjectsWiderThanTheLocalRegisterLimit(): void {
		const rows = new Array<Wide>();
		for (const row of $range(0, 1)) {
			const fields = {} as Record<string, number>;
			for (const i of $range(0, WIDE_FIELD_COUNT - 1)) {
				fields[string.format("f%03d", i)] = row * 1000 + i;
			}
			rows.push(fields as Wide);
		}
		const result = wideListSerializer.deserialize(wideListSerializer.serialize({ rows })).rows;
		Assert.equal(2, result.size());
		for (const row of $range(0, 1)) {
			const fields = result[row] as Record<string, number>;
			for (const i of $range(0, WIDE_FIELD_COUNT - 1)) {
				Assert.equal(row * 1000 + i, fields[string.format("f%03d", i)]);
			}
		}
	}

	@Fact
	public roundTripsNestedObjectsWiderThanTheLocalRegisterLimit(): void {
		const cells = {} as Record<string, Cell>;
		for (const i of $range(0, CELL_COUNT - 1)) {
			cells[string.format("c%02d", i)] = { x: i + 0.5, at: { y: i } };
		}
		const buf = wideCellsSerializer.serialize(cells as WideCells);
		// An f64 and a u8 per cell.
		Assert.equal(CELL_COUNT * 9, buffer.len(buf));
		const result = wideCellsSerializer.deserialize(buf) as Record<string, Cell>;
		for (const i of $range(0, CELL_COUNT - 1)) {
			const cell = result[string.format("c%02d", i)];
			Assert.equal(i + 0.5, cell.x);
			Assert.equal(i, cell.at.y);
		}
	}

	@Fact
	public roundTripsRunsOfCFramesNextToBoundStrings(): void {
		// No object spread: a golden check of this file rules out the copy it
		// lowers to.
		const labels = {} as Record<string, string>;
		const both = {} as Record<string, string | CFrame>;
		for (const tens of $range(0, 1)) {
			for (const ones of $range(0, 7)) {
				labels[`s${tens}${ones}`] = `label ${tens}${ones}`;
				both[`s${tens}${ones}`] = `label ${tens}${ones}`;
			}
		}
		const frames = {} as Record<string, CFrame>;
		for (const i of $range(0, 30)) {
			frames[string.format("c%02d", i)] = new CFrame(i, i + 1, i + 2);
			both[string.format("c%02d", i)] = new CFrame(i, i + 1, i + 2);
		}
		const matrices = both as unknown as LabelledFrames;
		const matricesBuf = labelledFramesSerializer.serialize(matrices);
		Assert.equal(undefined, difference(matrices, labelledFramesSerializer.deserialize(matricesBuf)));
		const turned = both as unknown as LabelledAxisAngleFrames;
		const turnedBuf = labelledAxisAngleFramesSerializer.serialize(turned);
		Assert.equal(undefined, difference(turned, labelledAxisAngleFramesSerializer.deserialize(turnedBuf)));
		const quantized = both as unknown as LabelledQuantizedFrames;
		const quantizedBuf = labelledQuantizedFramesSerializer.serialize(quantized);
		Assert.equal(undefined, difference(quantized, labelledQuantizedFramesSerializer.deserialize(quantizedBuf)));
		const sets: LabelledFrameSets = { meta: labels as Labels, frames: frames as Frames, more: frames as Frames };
		const setsBuf = labelledFrameSetsSerializer.serialize(sets);
		Assert.equal(undefined, difference(sets, labelledFrameSetsSerializer.deserialize(setsBuf)));
	}

	@Fact
	public roundTripsAnObjectWhoseSizeHasHundredsOfTerms(): void {
		const value = {} as Record<string, string>;
		for (const i of $range(0, MANY_STRINGS - 1)) {
			value[string.format("t%03d", i)] = `text ${i}`;
		}
		const buf = manyStringsSerializer.serialize(value as ManyStrings);
		Assert.equal(undefined, difference(value, manyStringsSerializer.deserialize(buf)));
	}

	@Fact
	public leavesAUserDeclarationNamedAfterAnInjectedImportAlone(): void {
		Assert.equal("the user's own grow", grow());
	}
}

export = CoverageTest;
