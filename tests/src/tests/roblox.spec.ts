//!optimize 2
import { Assert, Fact } from "@rbxts/runit";
import { DataType, createCodec } from "@rbxts/surge";

import { Rng, difference } from "../support";

interface WithSequences {
	colors: ColorSequence;
	numbers: NumberSequence;
}
const sequencesSerializer = createCodec<WithSequences>();

interface WithBlobs {
	anything: unknown;
	part: Instance;
	maybePart?: Part;
	count: number;
}
const blobsSerializer = createCodec<WithBlobs>();

// An opaque value next to a type the buffer holds: the string is written, and
// anything else goes to `blobs`.
const targetSerializer = createCodec<Instance | Vector2int16 | string>();

// An `unknown` that is `undefined` used to push no blob, so every later blob
// was read one position early (Wire format 9.3 in docs/specs/wire-format.md).
interface WithAbsentUnknowns {
	first?: unknown;
	second: unknown;
	third: unknown;
	list: unknown[];
}
const absentUnknownsSerializer = createCodec<WithAbsentUnknowns>();

// `undefined` and `void` are constants that write nothing and push no blob, so
// a blob after them keeps its place (Transformer 4.8 in
// docs/specs/transformer.md).
interface WithNothing {
	nothing: undefined;
	alsoNothing: void;
	after: unknown;
}
const nothingSerializer = createCodec<WithNothing>();

// Each element writes two bytes whatever it holds, so the array is sized by
// its count (Transformer 5.20 in docs/specs/transformer.md).
interface WithBlobArray {
	entries: Array<{ model: Instance; health: DataType.u16 }>;
}
const blobArraySerializer = createCodec<WithBlobArray>();

// Nothing here writes a byte, so `serialize` has no result to size, but it
// still reads the nested values through locals (Transformer 5.4 in
// docs/specs/transformer.md).
interface WithOnlyBlobs {
	pair: { a: Instance; b: Instance };
	slots: [Instance, { c: Instance; d: Instance }];
}
const onlyBlobsSerializer = createCodec<WithOnlyBlobs>();
const checkedOnlyBlobsSerializer = createCodec<WithOnlyBlobs>({ writeChecks: true });
const blobTupleSerializer = createCodec<[Instance, Instance]>();

// The blob list is created at the most blobs the value appends, which must not
// read an array that is not there (Transformer 5.9 in
// docs/specs/transformer.md).
interface WithOptionalBlobLists {
	list?: Instance[];
	inner?: { part: Instance; parts?: Instance[] };
}
const optionalBlobListsSerializer = createCodec<WithOptionalBlobLists>();
const packedOptionalBlobListsSerializer = createCodec<DataType.Packed<WithOptionalBlobLists>>();

// Blobs beside six bits: both booleans, `hidden`'s two, and the presence of
// `label` and `parts`.
interface WithBlobsAndBits {
	active: boolean;
	hidden?: boolean;
	label?: string;
	pair: { a: Instance; b: Instance };
	part: Instance;
	parts?: Instance[];
	solid: boolean;
}
const blobsAndBitsSerializer = createCodec<DataType.Packed<WithBlobsAndBits>>();
const listOfBlobsAndBitsSerializer = createCodec<DataType.Packed<WithBlobsAndBits[]>>();
const optionalBlobListSerializer = createCodec<Instance[] | undefined>();

// A recursive type keeps its blob list and that list's count in the closure,
// which each call resets (Transformer 5.9 in docs/specs/transformer.md).
interface PartTree {
	part: Instance;
	children: PartTree[];
}
const partTreeSerializer = createCodec<PartTree>();

interface WithDatatypes {
	position: Vector3;
	offset: Vector2;
	tint: Color3;
	placement: CFrame;
	rig: Enum.HumanoidRigType;
	path: Vector3[];
	maybeTint?: Color3;
}
const datatypesSerializer = createCodec<WithDatatypes>();

const axisAngleSerializer = createCodec<DataType.Transform<DataType.AxisAngle>>();
const narrowAxisAngleSerializer = createCodec<DataType.Transform<DataType.i16, DataType.AxisAngle>>();

interface WithQuantized {
	placement: DataType.Transform<DataType.Quantized>;
}
const quantizedSerializer = createCodec<WithQuantized>();

// The datatypes of `FIXED_DATATYPES` in the transformer: a fixed list of numbers each.
interface WithFixedDatatypes {
	cell: Vector3int16;
	cellOrLabel: Vector3int16 | string;
	maybeCell?: Vector3int16;
	inset: UDim;
	insetOrLabel: UDim | string;
	size: UDim2;
	sizeOrLabel: UDim2 | string;
	paint: BrickColor;
	paintOrLabel: BrickColor | string;
	span: NumberRange;
	spanOrLabel: NumberRange | string;
	bounds: Rect;
	boundsOrLabel: Rect | string;
	// Not a union member: the Lune runner's `DateTime` is a stand-in that `typeof` reports as a table.
	stamp: DateTime;
}
const fixedDatatypesSerializer = createCodec<WithFixedDatatypes>();

// Per-component widths: a `Vector3`'s and a `Vector2`'s components and a
// `CFrame`'s position at a width of their own, wherever a brand has to survive
// being walked into -- an array element, an optional, and a union member.
// `Cell` is a re-alias, which carries no brand alias, so its widths are read
// back out of the brand property; `i24` is the one width whose read side is
// not a single buffer call, but a u16 and a u8 folded back over the sign.
type Cell = DataType.Vector3D<DataType.i24, DataType.u8, DataType.i16>;

interface WithNarrowedComponents {
	cell: Cell;
	cellOrLabel: Cell | string;
	maybeCell?: Cell;
	placement: DataType.Transform<DataType.i16, DataType.u8, DataType.i16>;
	path: Array<DataType.Vector3D<DataType.u8>>;
	screen: DataType.Vector2D<DataType.i16, DataType.u8>;
	screenOrLabel: DataType.Vector2D<DataType.i16, DataType.u8> | string;
}
const narrowedComponentsSerializer = createCodec<WithNarrowedComponents>();

const RIGS: ReadonlyArray<Enum.HumanoidRigType> = [Enum.HumanoidRigType.R6, Enum.HumanoidRigType.R15];

function randomVector3(rng: Rng): Vector3 {
	return new Vector3(rng.f32(), rng.f32(), rng.f32());
}

class RobloxTest {
	@Fact
	public roundTripsSequences(): void {
		// Every time, value, and envelope is exact in an f32, and every
		// channel is a multiple of 1/255.
		const value: WithSequences = {
			colors: new ColorSequence([
				new ColorSequenceKeypoint(0, new Color3(1, 0, 0)),
				new ColorSequenceKeypoint(0.5, new Color3(0, 1, 0)),
				new ColorSequenceKeypoint(1, new Color3(0, 0, 1)),
			]),
			numbers: new NumberSequence([
				new NumberSequenceKeypoint(0, 0.25, 0.125),
				new NumberSequenceKeypoint(1, 8, 0.5),
			]),
		};
		const buf = sequencesSerializer.serialize(value);
		// u8 count + 3 x (f32 time + 3 x u8), then u8 count + 2 x (f32 time + f32 value + f32 envelope).
		Assert.equal(1 + 3 * 7 + 1 + 2 * 12, buffer.len(buf));
		Assert.equal("buffer", typeOf(buf));
		const result = sequencesSerializer.deserialize(buf);
		Assert.equal(value.colors, result.colors);
		Assert.equal(value.numbers, result.numbers);
		// Asserted on its own, in case `==` on a sequence ignores the envelope.
		Assert.equal(0.125, result.numbers.Keypoints[0].Envelope);
		Assert.equal(0.5, result.numbers.Keypoints[1].Envelope);
	}

	@Fact
	public passesUnknownAndInstanceValuesThroughTheBlobChannel(): void {
		const anything = { nested: ["any", "shape"] };
		const part = new Instance("Part");
		const value: WithBlobs = { anything, part, maybePart: part, count: 3 };
		const { buffer: buf, blobs } = blobsSerializer.serialize(value);
		// `count`, and the presence bytes of `anything` and `maybePart`. A blob writes nothing into the buffer.
		Assert.equal(8 + 1 + 1, buffer.len(buf));
		Assert.equal(3, blobs.size());
		const result = blobsSerializer.deserialize({ buffer: buf, blobs });
		// By identity: a blob is passed through, not copied.
		Assert.equal(anything, result.anything);
		Assert.equal(part, result.part);
		Assert.equal(part, result.maybePart);
		Assert.equal(3, result.count);
	}

	@Fact
	public writesAnOpaqueUnionMemberAsTheLastVariantAndABlob(): void {
		// Variants: str, then the one opaque variant.
		const text = targetSerializer.serialize("hi");
		Assert.equal(1 + 1 + 2, buffer.len(text.buffer));
		Assert.equal(0, buffer.readu8(text.buffer, 0));
		Assert.equal(0, text.blobs.size());
		Assert.equal("hi", targetSerializer.deserialize(text));

		const part = new Instance("Part");
		const instance = targetSerializer.serialize(part);
		Assert.equal(1, buffer.len(instance.buffer));
		Assert.equal(1, buffer.readu8(instance.buffer, 0));
		Assert.equal(1, instance.blobs.size());
		// By identity: a blob is passed through, not copied.
		Assert.equal(part, targetSerializer.deserialize(instance));

		const point = new Vector2int16(3, -4);
		const opaque = targetSerializer.serialize(point);
		Assert.equal(1, buffer.readu8(opaque.buffer, 0));
		Assert.equal(point, targetSerializer.deserialize(opaque));
	}

	@Fact
	public keepsLaterBlobsInPlaceWhenAnUnknownIsUndefined(): void {
		const value: WithAbsentUnknowns = { second: undefined, third: "third", list: ["a", 2] };
		const { buffer: buf, blobs } = absentUnknownsSerializer.serialize(value);
		// Three presence bytes, then the one-byte count and one presence byte per element of `list`.
		Assert.equal(3 + 1 + 2, buffer.len(buf));
		Assert.equal(3, blobs.size());
		Assert.equal(undefined, difference(value, absentUnknownsSerializer.deserialize({ buffer: buf, blobs })));
	}

	@Fact
	public writesNothingForUndefinedAndVoidProperties(): void {
		const value: WithNothing = { nothing: undefined, alsoNothing: undefined, after: "after" };
		const { buffer: buf, blobs } = nothingSerializer.serialize(value);
		// Only the presence byte of `after`.
		Assert.equal(1, buffer.len(buf));
		Assert.equal(1, blobs.size());
		Assert.equal(undefined, difference(value, nothingSerializer.deserialize({ buffer: buf, blobs })));
	}

	@Fact
	public writesNoBlobForAnAbsentOptionalBlob(): void {
		const value: WithBlobs = { anything: "text", part: new Instance("Part"), count: 0 };
		const { buffer, blobs } = blobsSerializer.serialize(value);
		Assert.equal(2, blobs.size());
		Assert.undefined(blobsSerializer.deserialize({ buffer, blobs }).maybePart);
	}

	@Fact
	public roundTripsARecursiveTypeThatHoldsABlobOnEachCall(): void {
		const root = new Instance("Part");
		const first = new Instance("Folder");
		const second = new Instance("Part");
		const value: PartTree = {
			part: root,
			children: [
				{ part: first, children: [] },
				{ part: second, children: [] },
			],
		};
		// Twice, so a count left over from the first call would misplace the
		// second call's blobs.
		for (const _ of $range(1, 2)) {
			const { buffer: buf, blobs } = partTreeSerializer.serialize(value);
			Assert.equal(3, blobs.size());
			const result = partTreeSerializer.deserialize({ buffer: buf, blobs });
			Assert.equal(root, result.part);
			Assert.equal(first, result.children[0].part);
			Assert.equal(second, result.children[1].part);
		}
	}

	@Fact
	public roundTripsAnArrayOfObjectsThatHoldABlob(): void {
		const part = new Instance("Part");
		const folder = new Instance("Folder");
		const value: WithBlobArray = {
			entries: [
				{ model: part, health: 1 },
				{ model: folder, health: 65535 },
			],
		};
		const { buffer: buf, blobs } = blobArraySerializer.serialize(value);
		// The one-byte count and each element's u16.
		Assert.equal(1 + 2 + 2, buffer.len(buf));
		Assert.equal(2, blobs.size());
		const result = blobArraySerializer.deserialize({ buffer: buf, blobs });
		Assert.equal(part, result.entries[0].model);
		Assert.equal(folder, result.entries[1].model);
		Assert.equal(1, result.entries[0].health);
		Assert.equal(65535, result.entries[1].health);
	}

	@Fact
	public roundTripsNestedObjectsAndTuplesThatHoldOnlyBlobs(): void {
		const [a, b] = [new Instance("Part"), new Instance("Folder")];
		const [first, c, d] = [new Instance("Part"), new Instance("Folder"), new Instance("Part")];
		const value: WithOnlyBlobs = { pair: { a, b }, slots: [first, { c, d }] };
		for (const serializer of [onlyBlobsSerializer, checkedOnlyBlobsSerializer]) {
			const { buffer: buf, blobs } = serializer.serialize(value);
			Assert.equal(0, buffer.len(buf));
			Assert.undefined(difference([a, b, first, c, d], blobs));
			Assert.undefined(difference(value, serializer.deserialize({ buffer: buf, blobs })));
		}

		const tuple = blobTupleSerializer.serialize([a, b]);
		Assert.equal(0, buffer.len(tuple.buffer));
		Assert.undefined(difference([a, b], tuple.blobs));
		Assert.undefined(difference([a, b], blobTupleSerializer.deserialize(tuple)));
	}

	@Fact
	public roundTripsOptionalListsOfBlobsThatAreAbsent(): void {
		const [a, b] = [new Instance("Part"), new Instance("Folder")];
		const absent: WithOptionalBlobLists = {};
		const partly: WithOptionalBlobLists = { inner: { part: a } };
		const present: WithOptionalBlobLists = { list: [a, b], inner: { part: b, parts: [a] } };
		for (const serializer of [optionalBlobListsSerializer, packedOptionalBlobListsSerializer]) {
			for (const [value, count] of [
				[absent, 0],
				[partly, 1],
				[present, 4],
			] as Array<[WithOptionalBlobLists, number]>) {
				const { buffer: buf, blobs } = serializer.serialize(value);
				Assert.equal(count, blobs.size());
				Assert.undefined(difference(value, serializer.deserialize({ buffer: buf, blobs })));
			}
		}

		const nothing = optionalBlobListSerializer.serialize(undefined);
		Assert.equal(0, nothing.blobs.size());
		Assert.undefined(optionalBlobListSerializer.deserialize(nothing));
		const list = optionalBlobListSerializer.serialize([a, b]);
		Assert.undefined(difference([a, b], optionalBlobListSerializer.deserialize(list)));
	}

	@Fact
	public roundTripsPackedObjectsThatHoldBlobsAndBits(): void {
		const [a, b, part] = [new Instance("Part"), new Instance("Folder"), new Instance("Part")];
		const [c, d] = [new Instance("Folder"), new Instance("Part")];
		const bare: WithBlobsAndBits = { active: false, pair: { a, b }, part, solid: true };
		const full: WithBlobsAndBits = {
			active: true,
			hidden: false,
			label: "ab",
			pair: { a: b, b: a },
			part: c,
			parts: [d, part],
			solid: false,
		};
		// The byte of bits, then the count and bytes of `label` and the count of `parts`.
		for (const [value, bytes, held] of [
			[bare, 1, [a, b, part]],
			[full, 5, [b, a, c, d, part]],
		] as Array<[WithBlobsAndBits, number, Instance[]]>) {
			const { buffer: buf, blobs } = blobsAndBitsSerializer.serialize(value);
			Assert.equal(bytes, buffer.len(buf));
			Assert.undefined(difference(held, blobs));
			Assert.undefined(difference(value, blobsAndBitsSerializer.deserialize({ buffer: buf, blobs })));
		}

		const list = listOfBlobsAndBitsSerializer.serialize([full, bare]);
		Assert.equal(7, buffer.len(list.buffer));
		Assert.undefined(difference([b, a, c, d, part, a, b, part], list.blobs));
		Assert.undefined(difference([full, bare], listOfBlobsAndBitsSerializer.deserialize(list)));
	}

	@Fact
	public roundTripsRandomDatatypes(): void {
		const rng = new Rng(11);
		for (const _ of $range(1, 100)) {
			const path = new Array<Vector3>();
			for (const __ of $range(1, rng.int(0, 4))) {
				path.push(randomVector3(rng));
			}
			const value: WithDatatypes = {
				position: randomVector3(rng),
				offset: new Vector2(rng.f32(), rng.f32()),
				tint: Color3.fromRGB(rng.int(0, 255), rng.int(0, 255), rng.int(0, 255)),
				// Translation only: a rotation does not survive the axis-angle encoding bit for bit.
				placement: new CFrame(randomVector3(rng)),
				rig: rng.pick(RIGS),
				path,
				maybeTint: rng.bool() ? Color3.fromRGB(rng.int(0, 255), 0, 255) : undefined,
			};
			const buffer = datatypesSerializer.serialize(value);
			Assert.equal(undefined, difference(value, datatypesSerializer.deserialize(buffer)));
		}
	}

	@Fact
	public roundTripsRandomFixedDatatypes(): void {
		const rng = new Rng(14);
		for (const _ of $range(1, 100)) {
			const cell = new Vector3int16(rng.int(-32768, 32767), rng.int(-32768, 32767), rng.int(-32768, 32767));
			const inset = new UDim(rng.f32(), rng.int(-2147483648, 2147483647));
			const size = new UDim2(
				rng.f32(),
				rng.int(-2147483648, 2147483647),
				rng.f32(),
				rng.int(-2147483648, 2147483647),
			);
			const paint = new BrickColor(rng.pick([1, 21, 194, 1004, 1032]));
			const span = new NumberRange(-rng.int(0, 1000) / 8, rng.int(0, 1000) / 8);
			const bounds = new Rect(rng.f32(), rng.f32(), rng.f32(), rng.f32());
			const stamp = DateTime.fromUnixTimestampMillis(rng.int(0, 4102444800000));
			const value: WithFixedDatatypes = {
				cell,
				cellOrLabel: rng.bool() ? cell : rng.str(),
				maybeCell: rng.bool() ? cell : undefined,
				stamp,
				bounds,
				boundsOrLabel: rng.bool() ? bounds : rng.str(),
				span,
				spanOrLabel: rng.bool() ? span : rng.str(),
				paint,
				paintOrLabel: rng.bool() ? paint : rng.str(),
				size,
				sizeOrLabel: rng.bool() ? size : rng.str(),
				inset,
				insetOrLabel: rng.bool() ? inset : rng.str(),
			};
			const buffer = fixedDatatypesSerializer.serialize(value);
			Assert.equal("buffer", typeOf(buffer));
			Assert.equal(undefined, difference(value, fixedDatatypesSerializer.deserialize(buffer)));
		}
	}

	// Every component is a whole number inside the width that holds it, so a
	// narrowed value comes back exactly. What a component outside its width
	// does is a write-side contract, documented on `DataType.Vector2D` and
	// `DataType.Vector3D`, and not something a round trip can show.
	@Fact
	public roundTripsNarrowedComponents(): void {
		const rng = new Rng(15);
		for (const _ of $range(1, 100)) {
			const cell = new Vector3(rng.int(-8388608, 8388607), rng.int(0, 255), rng.int(-32768, 32767));
			const path = new Array<Vector3>();
			for (const __ of $range(1, rng.int(0, 4))) {
				path.push(new Vector3(rng.int(0, 255), rng.int(0, 255), rng.int(0, 255)));
			}
			const screen = new Vector2(rng.int(-32768, 32767), rng.int(0, 255));
			const value: WithNarrowedComponents = {
				cell,
				cellOrLabel: rng.bool() ? cell : rng.str(),
				maybeCell: rng.bool() ? cell : undefined,
				// Translation only: a rotation does not survive the axis-angle encoding bit for bit.
				placement: new CFrame(rng.int(-32768, 32767), rng.int(0, 255), rng.int(-32768, 32767)),
				path,
				screen,
				screenOrLabel: rng.bool() ? screen : rng.str(),
			};
			const buffer = narrowedComponentsSerializer.serialize(value);
			Assert.equal("buffer", typeOf(buffer));
			Assert.equal(undefined, difference(value, narrowedComponentsSerializer.deserialize(buffer)));
		}
	}

	// The default form writes the twelve f32s a `CFrame` holds, so it comes back
	// as the `CFrame` that was written, by `==` and by each component.
	@Fact
	public roundTripsACFrameExactly(): void {
		const rng = new Rng(12);
		for (const _ of $range(1, 200)) {
			const placement = CFrame.Angles(rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3)
				.mul(CFrame.Angles(rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3))
				.add(randomVector3(rng));
			const value: WithDatatypes = {
				position: Vector3.zero,
				offset: Vector2.zero,
				tint: new Color3(),
				placement,
				rig: Enum.HumanoidRigType.R6,
				path: [],
			};
			const buffer = datatypesSerializer.serialize(value);
			const result = datatypesSerializer.deserialize(buffer).placement;
			Assert.true(placement === result);
			const expectedComponents = [...placement.GetComponents()];
			const actualComponents = [...result.GetComponents()];
			for (const i of $range(0, 11)) {
				Assert.equal(expectedComponents[i], actualComponents[i]);
			}
		}
	}

	@Fact
	public roundTripsAnAxisAngleRotationWithinF32Precision(): void {
		const rng = new Rng(12);
		for (const _ of $range(1, 100)) {
			const placement = CFrame.Angles(rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3).add(
				new Vector3(rng.int(-32768, 32767), rng.int(-32768, 32767), rng.int(-32768, 32767)),
			);
			const bytes = axisAngleSerializer.serialize(placement);
			Assert.equal(24, buffer.len(bytes));
			const narrow = narrowAxisAngleSerializer.serialize(placement);
			Assert.equal(18, buffer.len(narrow));
			const expectedComponents = [...placement.GetComponents()];
			for (const result of [
				axisAngleSerializer.deserialize(bytes),
				narrowAxisAngleSerializer.deserialize(narrow),
			]) {
				const actualComponents = [...result.GetComponents()];
				for (const i of $range(0, 11)) {
					Assert.fuzzyEqual(expectedComponents[i], actualComponents[i], 0.0001);
				}
			}
		}
	}

	// Each i16 is within half a step, pi / 32767 / 2, of the component it
	// rounds, so the rotation read back is within about 8.3e-5 radians of the
	// one written, and so is each matrix component (Wire format 7.4 in
	// docs/specs/wire-format.md). The fixed rotations are the ones a quantized
	// form is likeliest to get wrong: none, half turns about each axis, where
	// the angle is at the fold, angles just either side of it, and a turn about
	// X, which serio's form loses.
	@Fact
	public roundTripsAQuantizedRotationWithinItsStep(): void {
		const rng = new Rng(31);
		const rotations = [
			new CFrame(),
			CFrame.fromAxisAngle(Vector3.xAxis, math.pi),
			CFrame.fromAxisAngle(Vector3.yAxis, math.pi),
			CFrame.fromAxisAngle(Vector3.zAxis, -math.pi),
			CFrame.fromAxisAngle(Vector3.xAxis, 1),
			CFrame.fromAxisAngle(new Vector3(1, 1, 1).Unit, math.pi - 1e-4),
			CFrame.fromAxisAngle(new Vector3(1, 2, 3).Unit, math.pi + 0.05),
		];
		for (const _ of $range(1, 200)) {
			rotations.push(CFrame.Angles(rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3));
		}
		for (const rotation of rotations) {
			const placement = rotation.add(randomVector3(rng));
			const bytes = quantizedSerializer.serialize({ placement });
			Assert.equal(18, buffer.len(bytes));
			const result = quantizedSerializer.deserialize(bytes).placement;
			const expectedComponents = [...placement.GetComponents()];
			const actualComponents = [...result.GetComponents()];
			for (const i of $range(0, 11)) {
				Assert.fuzzyEqual(expectedComponents[i], actualComponents[i], 0.0001);
			}
		}
	}
}

export = RobloxTest;
