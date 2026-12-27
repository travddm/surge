--!native
--!optimize 2
-- Compiled with roblox-ts v3.0.0
-- Native code generation, and an optimization level pinned rather than inherited. The generated
-- code calls `writePackedCFrame` and `readPackedCFrame` once for each packed `CFrame`, and what
-- native code is worth on them is in docs/research/native-on-the-package.md.
-- The `CFrame` encoding inside a `DataType.Packed<T>` subtree (Wire format 8.6
-- and 8.7 in docs/specs/wire-format.md). One header byte, then only the parts the
-- header does not already give:
--
--   bits 0-4: the rotation. 0-23 is an axis-aligned rotation, 31 is any other
--             rotation, followed by 3 x f32 (axis * angle, as outside Packed).
--   bits 5-6: the position. 0 is any position, followed by 3 x f32. 1 is
--             Vector3.zero and 3 is Vector3.one, with no bytes.
--
-- 1 byte for an axis-aligned rotation at the origin, 13 for one elsewhere, and
-- 25 for a CFrame with neither property, which is 1 more than outside Packed.
--
-- Unlike every other encoding, this one branches on the value, so it is a
-- runtime function and not inlined code: the branches are the encoding.
--
-- Both take the buffer and the offset and report how many bytes they used,
-- because the cursor lives in the generated code (Transformer 5.3 in
-- docs/specs/transformer.md). The caller reserves the 25 bytes of the largest form, calls,
-- and then sets its cursor from what came back.
local GENERAL_ROTATION = 31
local POSITION_ZERO = 1
local POSITION_ONE = 3
-- A CFrame stores f32 components, so `CFrame.Angles(math.pi / 2, 0, 0)` has a
-- component of -4.4e-8 where the exact rotation has 0. The tolerance is about
-- 20 times that drift. Snapping moves a rotation by at most 1e-6, which is
-- about 5 times the error of the f32 axis-angle form and far below a
-- deliberate offset.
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
--[[
	*
	 * Writes a `CFrame` at `pos` in the packed form described at the top of this
	 * file, and returns how many of the caller's reserved 25 bytes it used.
	 
]]
local function writePackedCFrame(buf, pos, value)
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
	if rotation == GENERAL_ROTATION then
		local axis, angle = value:ToAxisAngle()
		local scaled = axis * angle
		buffer.writef32(buf, pos + size, scaled.X)
		buffer.writef32(buf, pos + size + 4, scaled.Y)
		buffer.writef32(buf, pos + size + 8, scaled.Z)
		size += 12
	end
	return size
end
--[[
	*
	 * Reads what {@link writePackedCFrame} wrote at `pos`, and returns it beside
	 * how many bytes it took, for the caller to advance its read cursor by.
	 
]]
-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- a real Luau multi-return, not a stored value.
local function readPackedCFrame(buf, pos)
	local header = buffer.readu8(buf, pos)
	local rotationCode = header % 32
	local positionCode = header // 32
	local size = 1
	local position = Vector3.zero
	if positionCode == POSITION_ONE then
		position = Vector3.one
	elseif positionCode == 0 then
		position = Vector3.new(buffer.readf32(buf, pos + size), buffer.readf32(buf, pos + size + 4), buffer.readf32(buf, pos + size + 8))
		size += 12
	end
	if rotationCode ~= GENERAL_ROTATION then
		-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
		local _exp = ALIGNED_ROTATIONS[rotationCode + 1]
		local _position = position
		return _exp + _position, size
	end
	-- One constructor from a unit quaternion, as the byte-aligned form reads (Transformer 5.27 in
	-- docs/specs/transformer.md), where `fromAxisAngle` and `add` would construct two.
	local x = buffer.readf32(buf, pos + size)
	local y = buffer.readf32(buf, pos + size + 4)
	local z = buffer.readf32(buf, pos + size + 8)
	local angle = math.sqrt(x * x + y * y + z * z)
	local scale = if angle > 1e-6 then math.sin(angle * 0.5) / angle else 0.5
	local value = CFrame.new(position.X, position.Y, position.Z, x * scale, y * scale, z * scale, math.cos(angle * 0.5))
	-- eslint-disable-next-line roblox-ts/no-user-defined-lua-tuple -- the sanctioned way to return one.
	return value, size + 12
end
return {
	writePackedCFrame = writePackedCFrame,
	readPackedCFrame = readPackedCFrame,
}
