//!native
//!optimize 2
// Native code generation, and an optimization level pinned rather than inherited: a loop over
// `CFrame`s near a half turn calls this once for each.

/**
 * The axis of `value`'s rotation times its angle, which is at most pi, taken
 * from the rotation matrix. `CFrame.ToAxisAngle` gives the same in one engine
 * call, and is what a write uses for an ordinary angle. Near a half turn the
 * axis it returns can be the wrong one, by up to 90 degrees, and near no turn
 * at all it returns an angle of 0 (docs/research/half-turn-rotations.md).
 *
 * It goes through the quaternion. Each branch gives its four components times
 * one factor, four times a component that is at least a half, so none of them
 * loses its digits to a small factor. Of a rotation's two quaternions it takes
 * the one whose `w` is not negative, whose angle is the smaller.
 */
export function rotationVector(value: CFrame): Vector3 {
	// A shortcut: no rotation at all is common, and the arithmetic below gives
	// zero for it as well. The angle from `ToAxisAngle` cannot tell it, since
	// that is 0 for a small turn too.
	if (value.XVector === Vector3.xAxis && value.YVector === Vector3.yAxis) {
		return Vector3.zero;
	}
	const [, , , r00, r01, r02, r10, r11, r12, r20, r21, r22] = value.GetComponents();
	let w: number;
	let x: number;
	let y: number;
	let z: number;
	const trace = r00 + r11 + r22;
	if (trace > 0) {
		w = trace + 1;
		x = r21 - r12;
		y = r02 - r20;
		z = r10 - r01;
	} else if (r00 >= r11 && r00 >= r22) {
		w = r21 - r12;
		x = 1 + r00 - r11 - r22;
		y = r01 + r10;
		z = r02 + r20;
	} else if (r11 >= r22) {
		w = r02 - r20;
		x = r01 + r10;
		y = 1 + r11 - r00 - r22;
		z = r12 + r21;
	} else {
		w = r10 - r01;
		x = r02 + r20;
		y = r12 + r21;
		z = 1 + r22 - r00 - r11;
	}
	if (w < 0) {
		w = -w;
		x = -x;
		y = -y;
		z = -z;
	}
	const length = math.sqrt(x * x + y * y + z * z);
	const scale = length > 0 ? (2 * math.atan2(length, w)) / length : 0;
	return new Vector3(x * scale, y * scale, z * scale);
}
