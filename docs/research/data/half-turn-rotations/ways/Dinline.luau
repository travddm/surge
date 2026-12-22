--!native
--!optimize 2
local rotationVector = require(script.Parent["rotation-vector"])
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
		if angle > T and angle < 3.141592653589793 - T then
		local rv = axis * angle
		buffer.writef32(buf, at + 12, rv.X)
		buffer.writef32(buf, at + 16, rv.Y)
		buffer.writef32(buf, at + 20, rv.Z)
		else
		local _, _, _, r00, r01, r02, r10, r11, r12, r20, r21, r22 = cf:GetComponents()
			local w, x, y, z
			local trace = r00 + r11 + r22
			if trace > 0 then
				w, x, y, z = trace + 1, r21 - r12, r02 - r20, r10 - r01
			elseif r00 >= r11 and r00 >= r22 then
				w, x, y, z = r21 - r12, 1 + r00 - r11 - r22, r01 + r10, r02 + r20
			elseif r11 >= r22 then
				w, x, y, z = r02 - r20, r01 + r10, 1 + r11 - r00 - r22, r12 + r21
			else
				w, x, y, z = r10 - r01, r02 + r20, r12 + r21, 1 + r22 - r00 - r11
			end
			if w < 0 then
				w, x, y, z = -w, -x, -y, -z
			end
			local length = math.sqrt(x * x + y * y + z * z)
			local scale = if length > 0 then 2 * math.atan2(length, w) / length else 0
				buffer.writef32(buf, at + 12, x * scale)
		buffer.writef32(buf, at + 16, y * scale)
		buffer.writef32(buf, at + 20, z * scale)
		end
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
		if angle > T and angle < 3.141592653589793 - T then
		local rv = axis * angle * 10430.060040584269
		buffer.writei16(buf, at + 12, math.round(rv.X))
		buffer.writei16(buf, at + 14, math.round(rv.Y))
		buffer.writei16(buf, at + 16, math.round(rv.Z))
		else
		local _, _, _, r00, r01, r02, r10, r11, r12, r20, r21, r22 = cf:GetComponents()
			local w, x, y, z
			local trace = r00 + r11 + r22
			if trace > 0 then
				w, x, y, z = trace + 1, r21 - r12, r02 - r20, r10 - r01
			elseif r00 >= r11 and r00 >= r22 then
				w, x, y, z = r21 - r12, 1 + r00 - r11 - r22, r01 + r10, r02 + r20
			elseif r11 >= r22 then
				w, x, y, z = r02 - r20, r01 + r10, 1 + r11 - r00 - r22, r12 + r21
			else
				w, x, y, z = r10 - r01, r02 + r20, r12 + r21, 1 + r22 - r00 - r11
			end
			if w < 0 then
				w, x, y, z = -w, -x, -y, -z
			end
			local length = math.sqrt(x * x + y * y + z * z)
			local scale = if length > 0 then 2 * math.atan2(length, w) / length else 0
				buffer.writei16(buf, at + 12, math.round(x * scale * 10430.060040584269))
		buffer.writei16(buf, at + 14, math.round(y * scale * 10430.060040584269))
		buffer.writei16(buf, at + 16, math.round(z * scale * 10430.060040584269))
		end
		at += 18
	end
end
return { AxisAngle = writeAxisAngle, Quantized = writeQuantized }
