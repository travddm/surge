//!optimize 2
import { Assert, Fact } from "@rbxts/runit";
import { DataType, createCodec } from "@rbxts/surge";
// eslint-disable-next-line import-x/no-unresolved -- `typesVersions` maps this subpath, which the lint resolver does not read.
import { rotationVector } from "@rbxts/surge/abi";

import { Rng } from "../support";

// The axis-angle of a rotation near no turn and near a half turn, where surge
// computes it from the matrix (Wire format 7.4 in docs/specs/wire-format.md).
//
// Lune's `CFrame` is its own implementation, and its `ToAxisAngle` does not
// have the error of Roblox's. So these facts show that `rotationVector` is
// right and that each write calls it for those angles, and only a run in
// Roblox shows that the write needs it
// (docs/research/half-turn-rotations.md).

const axisAngleSerializer = createCodec<DataType.Transform<DataType.AxisAngle>>();
const quantizedSerializer = createCodec<DataType.Transform<DataType.Quantized>>();
const packedAxisAngleSerializer = createCodec<DataType.Packed<DataType.Transform<DataType.AxisAngle>>>();
const packedQuantizedSerializer = createCodec<DataType.Packed<DataType.Transform<DataType.Quantized>>>();

const QUANTIZED_SCALE = 32767 / math.pi;

/** The rotation by `angle` about the unit vector `axis`, from Rodrigues' formula and not from the runtime's own. */
function turn(axis: Vector3, angle: number): CFrame {
	const { X: x, Y: y, Z: z } = axis;
	const c = math.cos(angle);
	const s = math.sin(angle);
	const t = 1 - c;
	return new CFrame(
		0,
		0,
		0,
		t * x * x + c,
		t * x * y - s * z,
		t * x * z + s * y,
		t * x * y + s * z,
		t * y * y + c,
		t * y * z - s * x,
		t * x * z - s * y,
		t * y * z + s * x,
		t * z * z + c,
	);
}

function randomAxis(rng: Rng): Vector3 {
	for (;;) {
		const axis = new Vector3(rng.next() * 2 - 1, rng.next() * 2 - 1, rng.next() * 2 - 1);
		if (axis.Magnitude > 0.1 && axis.Magnitude < 1) {
			return axis.Unit;
		}
	}
}

function assertClose(expected: Vector3, actual: Vector3, epsilon: number, what: string): void {
	const distance = expected.sub(actual).Magnitude;
	// The message is the value compared, so that a failure prints it. A
	// distance that is NaN fails too.
	Assert.equal(
		undefined,
		distance <= epsilon ? undefined : `${what}: expected ${expected}, got ${actual}, ${distance} apart`,
	);
}

/** Axes with every sign, with one component of zero, and with two. */
const FIXED_AXES = [
	Vector3.xAxis,
	Vector3.yAxis,
	Vector3.zAxis,
	Vector3.xAxis.mul(-1),
	Vector3.yAxis.mul(-1),
	Vector3.zAxis.mul(-1),
	new Vector3(0, 1, 1).Unit,
	new Vector3(1, 0, -1).Unit,
	new Vector3(-1, 1, 0).Unit,
	new Vector3(0, -3, 1).Unit,
	new Vector3(1, 1, 1).Unit,
	new Vector3(-1, -1, 1).Unit,
	new Vector3(1, 1e-4, 1e-4).Unit,
];

function axes(seed: number, count: number): Array<Vector3> {
	const rng = new Rng(seed);
	const list = [...FIXED_AXES];
	for (const _ of $range(1, count)) {
		list.push(randomAxis(rng));
	}
	return list;
}

class RotationTest {
	@Fact
	public findsTheAxisOfAHalfTurn(): void {
		for (const axis of axes(41, 500)) {
			// 2aa' - I, with no sine: exactly a half turn, about `axis` or the
			// axis opposite, which are the same rotation.
			const { X: x, Y: y, Z: z } = axis;
			const half = new CFrame(
				0,
				0,
				0,
				2 * x * x - 1,
				2 * x * y,
				2 * x * z,
				2 * x * y,
				2 * y * y - 1,
				2 * y * z,
				2 * x * z,
				2 * y * z,
				2 * z * z - 1,
			);
			const vector = rotationVector(half);
			const expected = axis.mul(vector.Dot(axis) < 0 ? -math.pi : math.pi);
			assertClose(expected, vector, 2e-6, `a half turn about ${axis}`);
		}
	}

	@Fact
	public findsTheAxisAndTheAngleOfAnyTurn(): void {
		const angles = [1e-7, 1e-5, 1e-3, 0.05, 0.1, 1, 2, 2.2, 3, math.pi - 0.1, math.pi - 1e-2, math.pi - 1e-4];
		for (const axis of axes(42, 100)) {
			for (const angle of angles) {
				assertClose(axis.mul(angle), rotationVector(turn(axis, angle)), 2e-6, `${angle} about ${axis}`);
			}
		}
	}

	@Fact
	public keepsASmallTurn(): void {
		for (const axis of axes(43, 100)) {
			for (const angle of [1e-7, 1e-5, 1e-3]) {
				assertClose(axis.mul(angle), rotationVector(turn(axis, angle)), angle * 1e-5, `${angle} about ${axis}`);
			}
		}
		Assert.true(rotationVector(new CFrame(1, 2, 3)) === Vector3.zero);
	}

	// Both writes multiply in one order. In another, a component halfway between
	// two steps rounds to a different one.
	@Fact
	public writesTheSameStepsPackedAndNot(): void {
		const rng = new Rng(45);
		for (const _ of $range(1, 20000)) {
			const value = turn(randomAxis(rng), 0.2 + rng.next() * 2.7);
			const bare = quantizedSerializer.serialize(value);
			const packed = packedQuantizedSerializer.serialize(value);
			for (const at of [0, 2, 4]) {
				Assert.equal(buffer.readi16(bare, 12 + at), buffer.readi16(packed, 1 + at));
			}
		}
	}

	// Each write takes `rotationVector`'s result as it is within 0.1 of no turn
	// and of a half turn. The two forms' f32s and i16s are read from the bytes,
	// after 12 bytes of position, and inside `Packed` after the header alone.
	@Fact
	public writesTheComputedVectorNearNoTurnAndNearAHalfTurn(): void {
		for (const axis of axes(44, 100)) {
			for (const angle of [1e-4, 0.01, 0.099, math.pi - 0.099, math.pi - 0.01, math.pi - 1e-5]) {
				const value = turn(axis, angle);
				const vector = rotationVector(value);
				const scaled = vector.mul(QUANTIZED_SCALE);
				const packedAxisAngle = packedAxisAngleSerializer.serialize(value);
				const packedQuantized = packedQuantizedSerializer.serialize(value);
				Assert.equal(13, buffer.len(packedAxisAngle));
				Assert.equal(7, buffer.len(packedQuantized));
				for (const [bytes, at] of [
					[axisAngleSerializer.serialize(value), 12],
					[packedAxisAngle, 1],
				] as const) {
					Assert.equal(vector.X, buffer.readf32(bytes, at));
					Assert.equal(vector.Y, buffer.readf32(bytes, at + 4));
					Assert.equal(vector.Z, buffer.readf32(bytes, at + 8));
				}
				for (const [bytes, at] of [
					[quantizedSerializer.serialize(value), 12],
					[packedQuantized, 1],
				] as const) {
					Assert.equal(math.round(scaled.X), buffer.readi16(bytes, at));
					Assert.equal(math.round(scaled.Y), buffer.readi16(bytes, at + 2));
					Assert.equal(math.round(scaled.Z), buffer.readi16(bytes, at + 4));
				}
			}
		}
	}
}

export = RotationTest;
