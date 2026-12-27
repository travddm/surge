//!optimize 2
import { Assert, Fact } from "@rbxts/runit";
import { DataType, createCodec } from "@rbxts/surge";

import { Rng, difference } from "../support";

// Ten booleans: the packed region crosses a byte boundary.
interface TenFlags {
	f0: boolean;
	f1: boolean;
	f2: boolean;
	f3: boolean;
	f4: boolean;
	f5: boolean;
	f6: boolean;
	f7: boolean;
	f8: boolean;
	f9: boolean;
}
const tenFlagsSerializer = createCodec<DataType.Packed<TenFlags>>();

// Booleans of a nested object, next to fields that are not booleans.
interface Settings {
	visible: boolean;
	label: string;
	audio: { muted: boolean; volume: number; spatial: boolean };
}
interface WithPackedSubtree {
	settings: DataType.Packed<Settings>;
	outside: boolean;
}
const subtreeSerializer = createCodec<WithPackedSubtree>();

// Packed optionals: a presence bit each, and no flag byte. `muted` is a
// presence bit and a value bit, with no byte of its own.
interface Profile {
	name: string;
	nickname?: string;
	level?: DataType.u8;
	verified: boolean;
	muted?: boolean;
	extra?: unknown;
}
const profileSerializer = createCodec<DataType.Packed<Profile>>();

// A packed tagged union with two variants, as a direct property: one tag bit.
type Toggle = { mode: "off" } | { mode: "on"; level: DataType.u8 };
interface Device {
	name: string;
	primary: Toggle;
	secondary: Toggle;
	// Three variants: the tag stays an index byte.
	source: { from: "battery" } | { from: "mains" } | { from: "solar"; watts: number };
}
const deviceSerializer = createCodec<DataType.Packed<Device>>();
// At the root there is no enclosing object, so the tag stays an index byte.
const toggleSerializer = createCodec<DataType.Packed<Toggle>>();

// A set of literal values is one bit per value it can hold (Wire format 8.8
// in docs/specs/wire-format.md): nine members cross a byte boundary, and the
// set need not be a direct property to be packed.
type Letter = "a" | "b" | "c" | "d" | "e" | "f" | "g" | "h" | "i";
interface WithBitSets {
	letters: Set<Letter>;
	modes?: ReadonlySet<-1 | 2 | false>;
	each: Array<Set<"x" | "y">>;
}
const bitSetsSerializer = createCodec<DataType.Packed<WithBitSets>>();
const LETTERS: ReadonlyArray<Letter> = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];

const packedCFrameSerializer = createCodec<DataType.Packed<CFrame>>();
const packedCFramesSerializer = createCodec<DataType.Packed<{ list: CFrame[]; maybe?: CFrame }>>();
const packedAxisAngleSerializer = createCodec<DataType.Packed<DataType.Transform<DataType.AxisAngle>>>();
const packedQuantizedSerializer = createCodec<DataType.Packed<DataType.Transform<DataType.Quantized>>>();

// Each form of a rotation inside `Packed<T>`, with the bytes it takes and how
// far a component may move. The `Matrix` form is exact.
const PACKED_FORMS = [
	{ codec: packedCFrameSerializer, rotationBytes: 36, epsilon: 0 },
	{ codec: packedAxisAngleSerializer, rotationBytes: 12, epsilon: 1e-4 },
	{ codec: packedQuantizedSerializer, rotationBytes: 6, epsilon: 1e-4 },
];

// Every product of quarter turns about X, Y, and Z: 64 products, which are the
// 24 axis-aligned rotations. `CFrame.Angles` leaves components of about 4e-8
// where the exact rotation has 0, so these also cover the tolerance.
function quarterTurns(x: number, y: number, z: number): CFrame {
	return CFrame.Angles(math.rad(90 * x), 0, 0)
		.mul(CFrame.Angles(0, math.rad(90 * y), 0))
		.mul(CFrame.Angles(0, 0, math.rad(90 * z)));
}

function assertCFramesMatch(expected: CFrame, actual: CFrame, epsilon: number): void {
	const expectedComponents = [...expected.GetComponents()];
	const actualComponents = [...actual.GetComponents()];
	for (const i of $range(0, 11)) {
		Assert.fuzzyEqual(expectedComponents[i], actualComponents[i], epsilon);
	}
}

// A mapped type over the brand that keeps every property as it is, and the
// brand over a mapped type (Transformer 4.20 in docs/specs/transformer.md).
interface Switches {
	a: boolean;
	b: boolean;
}
const readonlyPackedSerializer = createCodec<Readonly<DataType.Packed<Switches>>>();
const packedReadonlySerializer = createCodec<DataType.Packed<Readonly<Switches>>>();
const packedPartialSerializer = createCodec<DataType.Packed<Partial<Switches>>>();

const FLAG_NAMES = ["f0", "f1", "f2", "f3", "f4", "f5", "f6", "f7", "f8", "f9"] as const;

class PackedTest {
	@Fact
	public packsTenBooleansIntoTwoBytes(): void {
		const rng = new Rng(9);
		for (const _ of $range(1, 100)) {
			const value = {} as { [K in keyof TenFlags]: boolean };
			for (const name of FLAG_NAMES) {
				value[name] = rng.bool();
			}
			const buf = tenFlagsSerializer.serialize(value);
			Assert.equal(2, buffer.len(buf));
			Assert.equal(undefined, difference(value, tenFlagsSerializer.deserialize(buf)));
		}
	}

	@Fact
	public setsOneBitForEachBoolean(): void {
		for (const i of $range(0, 9)) {
			const value = {} as { [K in keyof TenFlags]: boolean };
			for (const name of FLAG_NAMES) {
				value[name] = name === FLAG_NAMES[i];
			}
			const buf = tenFlagsSerializer.serialize(value);
			Assert.equal(2 ** i, buffer.readu16(buf, 0));
		}
	}

	@Fact
	public roundTripsAPackedNestedObject(): void {
		const rng = new Rng(10);
		for (const _ of $range(1, 100)) {
			const value: WithPackedSubtree = {
				settings: {
					visible: rng.bool(),
					label: rng.str(),
					audio: { muted: rng.bool(), volume: rng.f64(), spatial: rng.bool() },
				},
				outside: rng.bool(),
			};
			const buffer = subtreeSerializer.serialize(value);
			Assert.equal(undefined, difference(value, subtreeSerializer.deserialize(buffer)));
		}
	}

	@Fact
	public packsEachOptionalPresenceIntoOneBit(): void {
		const value: Profile = { name: "ab", verified: true };
		const { buffer: buf, blobs } = profileSerializer.serialize(value);
		// The packed region (6 bits), then `name`. No absent optional costs a byte.
		Assert.equal(1 + 1 + 2, buffer.len(buf));
		// `verified` is the last of the bits, which are in name order: extra,
		// level, muted (present, value), nickname, verified.
		Assert.equal(32, buffer.readu8(buf, 0));
		Assert.equal(undefined, difference(value, profileSerializer.deserialize({ buffer: buf, blobs })));
	}

	@Fact
	public roundTripsRandomPackedOptionals(): void {
		const rng = new Rng(16);
		for (const _ of $range(1, 200)) {
			const value: Profile = {
				name: rng.str(),
				nickname: rng.bool() ? rng.str() : undefined,
				level: rng.bool() ? rng.int(0, 255) : undefined,
				verified: rng.bool(),
				muted: rng.bool() ? rng.bool() : undefined,
				extra: rng.bool() ? rng.str() : undefined,
			};
			const { buffer, blobs } = profileSerializer.serialize(value);
			Assert.equal(undefined, difference(value, profileSerializer.deserialize({ buffer, blobs })));
		}
	}

	@Fact
	public packsEachAxisAlignedRotationIntoItsOwnHeaderByte(): void {
		const headers = new Set<number>();
		for (const x of $range(0, 3)) {
			for (const y of $range(0, 3)) {
				for (const z of $range(0, 3)) {
					const value = quarterTurns(x, y, z);
					const buf = packedCFrameSerializer.serialize(value);
					Assert.equal(1, buffer.len(buf));
					headers.add(buffer.readu8(buf, 0));
					assertCFramesMatch(value, packedCFrameSerializer.deserialize(buf), 1e-6);
				}
			}
		}
		Assert.equal(24, headers.size());
	}

	@Fact
	public writesOnlyThePartsOfACFrameThatTheHeaderDoesNotGive(): void {
		const aligned = CFrame.Angles(0, math.rad(90), 0);
		const tilted = CFrame.Angles(0.3, -1.1, 2);
		for (const { codec, rotationBytes, epsilon } of PACKED_FORMS) {
			const cases: Array<[CFrame, number]> = [
				[aligned, 1],
				[aligned.add(Vector3.one), 1],
				[aligned.add(new Vector3(1, 2, 3)), 1 + 12],
				[tilted, 1 + rotationBytes],
				[tilted.add(Vector3.one), 1 + rotationBytes],
				[tilted.add(new Vector3(1, 2, 3)), 1 + 12 + rotationBytes],
			];
			for (const [value, size] of cases) {
				const buf = codec.serialize(value);
				Assert.equal(size, buffer.len(buf));
				// An axis-aligned rotation is read from the header, whatever the form.
				assertCFramesMatch(
					value,
					codec.deserialize(buf),
					size > 13 || size === 1 + rotationBytes ? epsilon : 1e-6,
				);
			}
		}
	}

	// Within 1e-6 of an axis-aligned rotation, the header gives that rotation,
	// so even the `Matrix` form does not keep the difference (Wire format 8.7
	// in docs/specs/wire-format.md).
	@Fact
	public snapsARotationWithinTheToleranceInEveryForm(): void {
		const nearly = CFrame.Angles(0, math.rad(90) + 5e-7, 0);
		for (const { codec } of PACKED_FORMS) {
			const buf = codec.serialize(nearly);
			Assert.equal(1, buffer.len(buf));
			Assert.true(
				codec.deserialize(buf) === codec.deserialize(codec.serialize(CFrame.Angles(0, math.rad(90), 0))),
			);
		}
	}

	@Fact
	public doesNotSnapARotationThatIsOnlyNearlyAxisAligned(): void {
		const value = CFrame.Angles(0, math.rad(90) + 1e-4, 0);
		for (const [codec, size, epsilon] of [
			[packedCFrameSerializer, 1 + 36, 0],
			[packedAxisAngleSerializer, 1 + 12, 1e-5],
		] as const) {
			const buf = codec.serialize(value);
			Assert.equal(size, buffer.len(buf));
			// Snapping would move a component by 1e-4.
			assertCFramesMatch(value, codec.deserialize(buf), epsilon);
		}
	}

	@Fact
	public roundTripsRandomPackedCFrames(): void {
		const rng = new Rng(17);
		for (const _ of $range(1, 100)) {
			const list = new Array<CFrame>();
			for (const __ of $range(1, rng.int(0, 4))) {
				const rotation = rng.bool()
					? quarterTurns(rng.int(0, 3), rng.int(0, 3), rng.int(0, 3))
					: CFrame.Angles(rng.next() * 6 - 3, rng.next() * 6 - 3, rng.next() * 6 - 3);
				list.push(rng.bool() ? rotation : rotation.add(new Vector3(rng.f32(), rng.f32(), rng.f32())));
			}
			const value = { list, maybe: rng.bool() ? list[0] : undefined };
			const buffer = packedCFramesSerializer.serialize(value);
			const result = packedCFramesSerializer.deserialize(buffer);
			Assert.equal(list.size(), result.list.size());
			list.forEach((expected, i) => assertCFramesMatch(expected, result.list[i], 1e-4));
			Assert.equal(value.maybe === undefined, result.maybe === undefined);
		}
	}

	@Fact
	public packsTheTagOfATwoVariantUnionIntoOneBit(): void {
		const value: Device = {
			name: "",
			primary: { mode: "off" },
			secondary: { mode: "on", level: 9 },
			source: { from: "mains" },
		};
		const buf = deviceSerializer.serialize(value);
		// The packed region (2 tag bits), `name`, the level of `secondary`, and the index byte of `source`.
		Assert.equal(1 + 1 + 1 + 1, buffer.len(buf));
		// Bit 0 is `primary` (off, the first variant), bit 1 is `secondary` (on, the second).
		Assert.equal(2, buffer.readu8(buf, 0));
		Assert.equal(undefined, difference(value, deviceSerializer.deserialize(buf)));
		// One index byte and nothing else.
		Assert.equal(1, buffer.len(toggleSerializer.serialize({ mode: "off" })));
	}

	@Fact
	public roundTripsRandomPackedTaggedUnions(): void {
		const rng = new Rng(18);
		const toggle = (): Toggle => (rng.bool() ? { mode: "off" } : { mode: "on", level: rng.int(0, 255) });
		for (const _ of $range(1, 100)) {
			const choice = rng.int(0, 2);
			const value: Device = {
				name: rng.str(),
				primary: toggle(),
				secondary: toggle(),
				source:
					choice === 0
						? { from: "battery" }
						: choice === 1
							? { from: "mains" }
							: { from: "solar", watts: rng.f64() },
			};
			const buffer = deviceSerializer.serialize(value);
			Assert.equal(undefined, difference(value, deviceSerializer.deserialize(buffer)));
			const alone = toggleSerializer.serialize(value.primary);
			Assert.equal(undefined, difference(value.primary, toggleSerializer.deserialize(alone)));
		}
	}

	@Fact
	public roundTripsRandomBitSets(): void {
		const rng = new Rng(41);
		for (const _ of $range(1, 100)) {
			const letters = new Set<Letter>();
			for (const letter of LETTERS) {
				if (rng.bool()) {
					letters.add(letter);
				}
			}
			const each = new Array<Set<"x" | "y">>();
			for (const __ of $range(1, rng.int(0, 3))) {
				const pair = new Set<"x" | "y">();
				if (rng.bool()) pair.add("x");
				if (rng.bool()) pair.add("y");
				each.push(pair);
			}
			const value: WithBitSets = {
				letters,
				modes: rng.bool() ? new Set<-1 | 2 | false>(rng.bool() ? [-1, false] : [2]) : undefined,
				each,
			};
			const bytes = bitSetsSerializer.serialize(value);
			// A presence bit, two bytes of letters, a one-byte count, a byte per
			// element, and a byte of modes when present.
			Assert.equal(1 + 2 + 1 + each.size() + (value.modes === undefined ? 0 : 1), buffer.len(bytes));
			Assert.equal(undefined, difference(value, bitSetsSerializer.deserialize(bytes)));
		}
	}

	@Fact
	public packsAReadonlyBrandAndABrandOverAMappedType(): void {
		const value = { a: true, b: false };
		for (const serializer of [readonlyPackedSerializer, packedReadonlySerializer]) {
			const bytes = serializer.serialize(value);
			Assert.equal(1, buffer.len(bytes));
			Assert.equal(undefined, difference(value, serializer.deserialize(bytes)));
		}
		for (const partial of [{}, { a: true }, { b: false }, { a: false, b: true }]) {
			Assert.equal(
				undefined,
				difference(partial, packedPartialSerializer.deserialize(packedPartialSerializer.serialize(partial))),
			);
		}
	}
}

export = PackedTest;
