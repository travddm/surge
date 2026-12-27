--!native
--!optimize 2
-- Compiled with roblox-ts v3.0.0
-- Native code generation, and an optimization level pinned rather than inherited: a loop over
-- `CFrame`s near a half turn calls this once for each.
--[[
	*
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
	 
]]
local function rotationVector(value)
	-- No rotation at all is common, and needs none of the below. The angle from
	-- `ToAxisAngle` cannot tell it: that is 0 for a small turn too.
	if value.XVector == Vector3.xAxis and value.YVector == Vector3.yAxis then
		return Vector3.zero
	end
	local _, _1, _2, r00, r01, r02, r10, r11, r12, r20, r21, r22 = value:GetComponents()
	local w
	local x
	local y
	local z
	local trace = r00 + r11 + r22
	if trace > 0 then
		w = trace + 1
		x = r21 - r12
		y = r02 - r20
		z = r10 - r01
	elseif r00 >= r11 and r00 >= r22 then
		w = r21 - r12
		x = 1 + r00 - r11 - r22
		y = r01 + r10
		z = r02 + r20
	elseif r11 >= r22 then
		w = r02 - r20
		x = r01 + r10
		y = 1 + r11 - r00 - r22
		z = r12 + r21
	else
		w = r10 - r01
		x = r02 + r20
		y = r12 + r21
		z = 1 + r22 - r00 - r11
	end
	if w < 0 then
		w = -w
		x = -x
		y = -y
		z = -z
	end
	local length = math.sqrt(x * x + y * y + z * z)
	local scale = if length > 0 then (2 * math.atan2(length, w)) / length else 0
	return Vector3.new(x * scale, y * scale, z * scale)
end
return {
	rotationVector = rotationVector,
}
