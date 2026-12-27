--!native
--!optimize 2
-- Compiled with roblox-ts v3.0.0
local TS = _G[script]
-- Native code generation, and an optimization level pinned rather than inherited. The generated
-- code calls one `writePacked` and one `readPacked` function here for each packed `CFrame`, and
-- what native code is worth on them is in docs/research/native-on-the-package.md.
-- The `CFrame` encoding inside a `DataType.Packed<T>` subtree (Wire format 8.6
-- and 8.7 in docs/specs/wire-format.md). One header byte, then only the parts the
-- header does not already give:
--
--   bits 0-4: the rotation. 0-23 is an axis-aligned rotation, 31 is any other
--             rotation, followed by the bytes of its form (Wire format 7.4),
--             the same bytes as outside Packed.
--   bits 5-6: the position. 0 is any position, followed by 3 x f32. 1 is
--             Vector3.zero and 3 is Vector3.one, with no bytes.
--
-- 1 byte for an axis-aligned rotation at the origin, 13 for one elsewhere, and
-- for a CFrame with neither property 1 more than outside Packed: 49 in the
-- `Matrix` form, 25 in `AxisAngle` and 19 in `Quantized`. The type gives the
-- form, so each form has a write and a read function of its own.
--
-- Unlike every other encoding, this one branches on the value, so it is a
-- runtime function and not inlined code: the branches are the encoding.
--
-- Each takes the buffer and the offset and reports how many bytes it used,
-- because the cursor lives in the generated code (Transformer 5.3 in
-- docs/specs/transformer.md). The caller of a write reserves the most the form
-- can take, calls, and then sets its cursor from what came back.
local rotationVector = ({ rotationVector = function() error("unused") end }).rotationVector
local GENERAL_ROTATION = 31
local POSITION_ZERO = 1
local POSITION_ONE = 3
-- A CFrame stores f32 components, so `CFrame.Angles(math.pi / 2, 0, 0)` has a
-- component of -4.4e-8 where the exact rotation has 0. The tolerance is about
-- 20 times that drift. Snapping moves a rotation's component by at most 1e-6, in
-- the `Matrix` form too, which is otherwise exact, and that is far below a
-- deliberate offset. Only the X and Y vectors are looked at, and not their
-- lengths, so a matrix along the axes that is not a rotation, as one with a
-- scale or a mirrored Z is not, is written as the rotation its X and Y name.
local ALIGNED_TOLERANCE = 1e-6
--[[
	*
	 * `axis * 2 + (negative ? 1 : 0)` for a unit vector along a coordinate axis,
	 * or -1. All three components are checked: a vector with one component above
	 * `1 - tolerance` can still have another of about `sqrt(2 * tolerance)`.
	 
]]
local function axisCode(unit)
	local x = math.abs(unit.X)
	local y = math.abs(unit.Y)
	local z = math.abs(unit.Z)
	if y <= ALIGNED_TOLERANCE and z <= ALIGNED_TOLERANCE and x > 0.5 then
		return if unit.X > 0 then 0 else 1
	end
	if x <= ALIGNED_TOLERANCE and z <= ALIGNED_TOLERANCE and y > 0.5 then
		return if unit.Y > 0 then 2 else 3
	end
	if x <= ALIGNED_TOLERANCE and y <= ALIGNED_TOLERANCE and z > 0.5 then
		return if unit.Z > 0 then 4 else 5
	end
	return -1
end
local AXES = { Vector3.xAxis, Vector3.yAxis, Vector3.zAxis }
local function axisFromCode(code)
	local axis = AXES[code // 2 + 1]
	return if code % 2 == 0 then axis else axis * (-1)
end
--[[
	*
	 * 0-23 for an axis-aligned rotation, otherwise `GENERAL_ROTATION`. The X
	 * vector has 6 directions, and the Y vector one of the 4 directions that are
	 * not on the X vector's axis; the Z vector follows from the other two.
	 
]]
local function rotationIndex(value)
	local xCode = axisCode(value.XVector)
	if xCode == -1 then
		return GENERAL_ROTATION
	end
	local yCode = axisCode(value.YVector)
	if yCode == -1 then
		return GENERAL_ROTATION
	end
	local firstCodeOnXAxis = xCode // 2 * 2
	return xCode * 4 + (if yCode < firstCodeOnXAxis then yCode else yCode - 2)
end
local ALIGNED_ROTATIONS = {}
for index = 0, 23 do
	local xCode = index // 4
	local rank = index % 4
	local firstCodeOnXAxis = xCode // 2 * 2
	local x = axisFromCode(xCode)
	local y = axisFromCode(if rank < firstCodeOnXAxis then rank else rank + 2)
	local _arg0 = CFrame.fromMatrix(Vector3.zero, x, y, x:Cross(y))
	table.insert(ALIGNED_ROTATIONS, _arg0)
end
-- The nine rotation components of `GetComponents`, three components of the
-- axis times the angle as f32s, and the same three as i16s.
local MATRIX_BYTES = 36
local AXIS_ANGLE_BYTES = 12
local QUANTIZED_BYTES = 6
-- What an axis-angle component is multiplied by before it is rounded to an
-- i16: a component is at most pi, and pi maps to the largest i16 (Wire format
-- 7.4 in docs/specs/wire-format.md).
local QUANTIZED_SCALE = 32767 / math.pi
-- Between these angles a write takes the axis and the angle from
-- `ToAxisAngle`, and outside them from `rotationVector`. The byte-aligned
-- form's write has the same two (`ENGINE_ANGLE_MIN` in the transformer's
-- `emit/constants.ts`).
local ENGINE_ANGLE_MIN = 0.1
local ENGINE_ANGLE_MAX = math.pi - ENGINE_ANGLE_MIN
--[[
	*
	 * Reads the position that follows a header with `positionCode` in its bits 5
	 * and 6, or the one the code gives, and returns it beside the bytes the header
	 * and the position took.
	 
]]
-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- a real Luau multi-return, not a stored value.
local function readPosition(buf, pos, positionCode)
	if positionCode == 0 then
		local position = Vector3.new(buffer.readf32(buf, pos + 1), buffer.readf32(buf, pos + 5), buffer.readf32(buf, pos + 9))
		-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
		return position, 13
	end
	-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
	return if positionCode == POSITION_ONE then Vector3.one else Vector3.zero, 1
end
--[[
	*
	 * The `CFrame` at `position` whose rotation is `x`, `y` and `z`, an axis times
	 * an angle. One constructor from a unit quaternion, as the byte-aligned form
	 * reads (Transformer 5.27 in docs/specs/transformer.md), where `fromAxisAngle`
	 * and `add` would construct two.
	 
]]
local function fromRotationVector(position, x, y, z)
	local angle = math.sqrt(x * x + y * y + z * z)
	local scale = if angle > 1e-6 then math.sin(angle * 0.5) / angle else 0.5
	return CFrame.new(position.X, position.Y, position.Z, x * scale, y * scale, z * scale, math.cos(angle * 0.5))
end
--[[
	*
	 * Writes a `CFrame` at `pos` as described at the top of this file, with a
	 * rotation that is not axis-aligned in the `Matrix` form, and returns how many
	 * of the 49 bytes the caller reserved it used.
	 *
	 * The header and the position are written the same way in all three writes, and
	 * stay in each: as a function of their own that returns the size and the code,
	 * they made every packed write slower (docs/research/rotation-forms.md).
	 
]]
local function writePackedMatrix(buf, pos, value)
	local position = value.Position
	local positionCode = 0
	if position == Vector3.zero then
		positionCode = POSITION_ZERO
	elseif position == Vector3.one then
		positionCode = POSITION_ONE
	end
	local rotation = rotationIndex(value)
	buffer.writeu8(buf, pos, rotation + positionCode * 32)
	local size = 1
	if positionCode == 0 then
		buffer.writef32(buf, pos + size, position.X)
		buffer.writef32(buf, pos + size + 4, position.Y)
		buffer.writef32(buf, pos + size + 8, position.Z)
		size += 12
	end
	if rotation ~= GENERAL_ROTATION then
		return size
	end
	local _, _1, _2, r00, r01, r02, r10, r11, r12, r20, r21, r22 = value:GetComponents()
	local at = pos + size
	buffer.writef32(buf, at, r00)
	buffer.writef32(buf, at + 4, r01)
	buffer.writef32(buf, at + 8, r02)
	buffer.writef32(buf, at + 12, r10)
	buffer.writef32(buf, at + 16, r11)
	buffer.writef32(buf, at + 20, r12)
	buffer.writef32(buf, at + 24, r20)
	buffer.writef32(buf, at + 28, r21)
	buffer.writef32(buf, at + 32, r22)
	return size + MATRIX_BYTES
end
--* As {@link writePackedMatrix}, in the `AxisAngle` form, of the 25 bytes the caller reserved. 
local function writePackedAxisAngle(buf, pos, value)
	local position = value.Position
	local positionCode = 0
	if position == Vector3.zero then
		positionCode = POSITION_ZERO
	elseif position == Vector3.one then
		positionCode = POSITION_ONE
	end
	local rotation = rotationIndex(value)
	buffer.writeu8(buf, pos, rotation + positionCode * 32)
	local size = 1
	if positionCode == 0 then
		buffer.writef32(buf, pos + size, position.X)
		buffer.writef32(buf, pos + size + 4, position.Y)
		buffer.writef32(buf, pos + size + 8, position.Z)
		size += 12
	end
	if rotation ~= GENERAL_ROTATION then
		return size
	end
	local axis, angle = value:ToAxisAngle()
	local scaled = if angle > ENGINE_ANGLE_MIN and angle < ENGINE_ANGLE_MAX then axis * angle else rotationVector(value)
	local at = pos + size
	buffer.writef32(buf, at, scaled.X)
	buffer.writef32(buf, at + 4, scaled.Y)
	buffer.writef32(buf, at + 8, scaled.Z)
	return size + AXIS_ANGLE_BYTES
end
--* As {@link writePackedMatrix}, in the `Quantized` form, of the 19 bytes the caller reserved. 
local function writePackedQuantized(buf, pos, value)
	local position = value.Position
	local positionCode = 0
	if position == Vector3.zero then
		positionCode = POSITION_ZERO
	elseif position == Vector3.one then
		positionCode = POSITION_ONE
	end
	local rotation = rotationIndex(value)
	buffer.writeu8(buf, pos, rotation + positionCode * 32)
	local size = 1
	if positionCode == 0 then
		buffer.writef32(buf, pos + size, position.X)
		buffer.writef32(buf, pos + size + 4, position.Y)
		buffer.writef32(buf, pos + size + 8, position.Z)
		size += 12
	end
	if rotation ~= GENERAL_ROTATION then
		return size
	end
	local axis, angle = value:ToAxisAngle()
	-- The scale last, as generated code does it: one step can come out otherwise
	-- where the vector's f32s round differently.
	local scaled = (if angle > ENGINE_ANGLE_MIN and angle < ENGINE_ANGLE_MAX then axis * angle else rotationVector(value)) * QUANTIZED_SCALE
	local at = pos + size
	buffer.writei16(buf, at, math.round(scaled.X))
	buffer.writei16(buf, at + 2, math.round(scaled.Y))
	buffer.writei16(buf, at + 4, math.round(scaled.Z))
	return size + QUANTIZED_BYTES
end
--[[
	*
	 * Reads what {@link writePackedMatrix} wrote at `pos`, and returns it beside
	 * how many bytes it took, for the caller to advance its read cursor by.
	 
]]
-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- a real Luau multi-return, not a stored value.
local function readPackedMatrix(buf, pos)
	local header = buffer.readu8(buf, pos)
	local rotationCode = header % 32
	local position, size = readPosition(buf, pos, header // 32)
	if rotationCode ~= GENERAL_ROTATION then
		-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
		return ALIGNED_ROTATIONS[rotationCode + 1] + position, size
	end
	local at = pos + size
	local value = CFrame.new(position.X, position.Y, position.Z, buffer.readf32(buf, at), buffer.readf32(buf, at + 4), buffer.readf32(buf, at + 8), buffer.readf32(buf, at + 12), buffer.readf32(buf, at + 16), buffer.readf32(buf, at + 20), buffer.readf32(buf, at + 24), buffer.readf32(buf, at + 28), buffer.readf32(buf, at + 32))
	-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
	return value, size + MATRIX_BYTES
end
--* As {@link readPackedMatrix}, for what {@link writePackedAxisAngle} wrote. 
-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- a real Luau multi-return, not a stored value.
local function readPackedAxisAngle(buf, pos)
	local header = buffer.readu8(buf, pos)
	local rotationCode = header % 32
	local position, size = readPosition(buf, pos, header // 32)
	if rotationCode ~= GENERAL_ROTATION then
		-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
		return ALIGNED_ROTATIONS[rotationCode + 1] + position, size
	end
	local at = pos + size
	local x = buffer.readf32(buf, at)
	local y = buffer.readf32(buf, at + 4)
	local z = buffer.readf32(buf, at + 8)
	-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
	return fromRotationVector(position, x, y, z), size + AXIS_ANGLE_BYTES
end
--* As {@link readPackedMatrix}, for what {@link writePackedQuantized} wrote. 
-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- a real Luau multi-return, not a stored value.
local function readPackedQuantized(buf, pos)
	local header = buffer.readu8(buf, pos)
	local rotationCode = header % 32
	local position, size = readPosition(buf, pos, header // 32)
	if rotationCode ~= GENERAL_ROTATION then
		-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
		return ALIGNED_ROTATIONS[rotationCode + 1] + position, size
	end
	local at = pos + size
	local x = buffer.readi16(buf, at) / QUANTIZED_SCALE
	local y = buffer.readi16(buf, at + 2) / QUANTIZED_SCALE
	local z = buffer.readi16(buf, at + 4) / QUANTIZED_SCALE
	-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
	return fromRotationVector(position, x, y, z), size + QUANTIZED_BYTES
end
return {
	writePackedMatrix = writePackedMatrix,
	writePackedAxisAngle = writePackedAxisAngle,
	writePackedQuantized = writePackedQuantized,
	readPackedMatrix = readPackedMatrix,
	readPackedAxisAngle = readPackedAxisAngle,
	readPackedQuantized = readPackedQuantized,
}
