--!native
--!optimize 2
local rotationVector = require(script.Parent.Parent.compiled["rotation-vector"]).rotationVector
local T = 0.1
local function writeAxisAngle(list, buf, count)
	local at = 0
	for i = 1, count do
		local cf = list[i]
		local position = cf.Position
		buffer.writef32(buf, at, position.X)
		buffer.writef32(buf, at + 4, position.Y)
		buffer.writef32(buf, at + 8, position.Z)
		local axis, angle = cf:ToAxisAngle()
		local rv = if angle > T and angle < 3.141592653589793 - T then axis * angle else rotationVector(cf)
		buffer.writef32(buf, at + 12, rv.X)
		buffer.writef32(buf, at + 16, rv.Y)
		buffer.writef32(buf, at + 20, rv.Z)
		at += 24
	end
end
local function writeQuantized(list, buf, count)
	local at = 0
	for i = 1, count do
		local cf = list[i]
		local position = cf.Position
		buffer.writef32(buf, at, position.X)
		buffer.writef32(buf, at + 4, position.Y)
		buffer.writef32(buf, at + 8, position.Z)
		local axis, angle = cf:ToAxisAngle()
		local rv = (if angle > T and angle < 3.141592653589793 - T then axis * angle else rotationVector(cf)) * 10430.060040584269
		buffer.writei16(buf, at + 12, math.round(rv.X))
		buffer.writei16(buf, at + 14, math.round(rv.Y))
		buffer.writei16(buf, at + 16, math.round(rv.Z))
		at += 18
	end
end
return { AxisAngle = writeAxisAngle, Quantized = writeQuantized }
