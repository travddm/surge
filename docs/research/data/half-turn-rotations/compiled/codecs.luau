--!native
--!optimize 2
-- Compiled with roblox-ts v3.0.0
local _abi = require(script.Parent.abi)
local __surge_finishWrite = _abi.finishWrite
local __surge_readPackedAxisAngle = _abi.readPackedAxisAngle
local __surge_readPackedMatrix = _abi.readPackedMatrix
local __surge_readPackedQuantized = _abi.readPackedQuantized
local __surge_rotationVector = _abi.rotationVector
local __surge_writePackedAxisAngle = _abi.writePackedAxisAngle
local __surge_writePackedMatrix = _abi.writePackedMatrix
local __surge_writePackedQuantized = _abi.writePackedQuantized
local codecs = {
	["AxisAngle bare"] = {
		serialize = function(value)
			local __surge_scratch = buffer.create(24)
			local position2 = value.Position
			buffer.writef32(__surge_scratch, 0, position2.X)
			buffer.writef32(__surge_scratch, 4, position2.Y)
			buffer.writef32(__surge_scratch, 8, position2.Z)
			local axis3, angle4 = value:ToAxisAngle()
			local rv5 = if angle4 > 0.1 and angle4 < 3.041592653589793 then axis3 * angle4 else __surge_rotationVector(value)
			buffer.writef32(__surge_scratch, 12, rv5.X)
			buffer.writef32(__surge_scratch, 16, rv5.Y)
			buffer.writef32(__surge_scratch, 20, rv5.Z)
			return __surge_scratch
		end,
		deserialize = function(input)
			local __surge_input = input
			local rv7 = Vector3.new(buffer.readf32(__surge_input, 12), buffer.readf32(__surge_input, 16), buffer.readf32(__surge_input, 20))
			local angle8 = math.sqrt(rv7.X * rv7.X + rv7.Y * rv7.Y + rv7.Z * rv7.Z)
			local scale9 = if angle8 > 1e-6 then math.sin(angle8 * 0.5) / angle8 else 0.5
			return CFrame.new(buffer.readf32(__surge_input, 0), buffer.readf32(__surge_input, 4), buffer.readf32(__surge_input, 8), rv7.X * scale9, rv7.Y * scale9, rv7.Z * scale9, math.cos(angle8 * 0.5))
		end,
	},
	["Quantized bare"] = {
		serialize = function(value)
			local __surge_scratch = buffer.create(18)
			local position2 = value.Position
			buffer.writef32(__surge_scratch, 0, position2.X)
			buffer.writef32(__surge_scratch, 4, position2.Y)
			buffer.writef32(__surge_scratch, 8, position2.Z)
			local axis3, angle4 = value:ToAxisAngle()
			local rv5 = (if angle4 > 0.1 and angle4 < 3.041592653589793 then axis3 * angle4 else __surge_rotationVector(value)) * 10430.060040584269
			buffer.writei16(__surge_scratch, 12, math.round(rv5.X))
			buffer.writei16(__surge_scratch, 14, math.round(rv5.Y))
			buffer.writei16(__surge_scratch, 16, math.round(rv5.Z))
			return __surge_scratch
		end,
		deserialize = function(input)
			local __surge_input = input
			local rv7 = Vector3.new(buffer.readi16(__surge_input, 12) * 0.00009587672516830327, buffer.readi16(__surge_input, 14) * 0.00009587672516830327, buffer.readi16(__surge_input, 16) * 0.00009587672516830327)
			local angle8 = math.sqrt(rv7.X * rv7.X + rv7.Y * rv7.Y + rv7.Z * rv7.Z)
			local scale9 = if angle8 > 1e-6 then math.sin(angle8 * 0.5) / angle8 else 0.5
			return CFrame.new(buffer.readf32(__surge_input, 0), buffer.readf32(__surge_input, 4), buffer.readf32(__surge_input, 8), rv7.X * scale9, rv7.Y * scale9, rv7.Z * scale9, math.cos(angle8 * 0.5))
		end,
	},
	["Matrix bare"] = {
		serialize = function(value)
			local __surge_scratch = buffer.create(48)
			local x2, y3, z4, r005, r016, r027, r108, r119, r1210, r2011, r2112, r2213 = value:GetComponents()
			buffer.writef32(__surge_scratch, 0, x2)
			buffer.writef32(__surge_scratch, 4, y3)
			buffer.writef32(__surge_scratch, 8, z4)
			buffer.writef32(__surge_scratch, 12, r005)
			buffer.writef32(__surge_scratch, 16, r016)
			buffer.writef32(__surge_scratch, 20, r027)
			buffer.writef32(__surge_scratch, 24, r108)
			buffer.writef32(__surge_scratch, 28, r119)
			buffer.writef32(__surge_scratch, 32, r1210)
			buffer.writef32(__surge_scratch, 36, r2011)
			buffer.writef32(__surge_scratch, 40, r2112)
			buffer.writef32(__surge_scratch, 44, r2213)
			return __surge_scratch
		end,
		deserialize = function(input)
			local __surge_input = input
			return CFrame.new(buffer.readf32(__surge_input, 0), buffer.readf32(__surge_input, 4), buffer.readf32(__surge_input, 8), buffer.readf32(__surge_input, 12), buffer.readf32(__surge_input, 16), buffer.readf32(__surge_input, 20), buffer.readf32(__surge_input, 24), buffer.readf32(__surge_input, 28), buffer.readf32(__surge_input, 32), buffer.readf32(__surge_input, 36), buffer.readf32(__surge_input, 40), buffer.readf32(__surge_input, 44))
		end,
	},
	["AxisAngle packed"] = (function()
		local __surge_keptScratch = buffer.create(64)
		local __surge_keptCapacity = 64
		return {
			serialize = function(value)
				local __surge_scratch = __surge_keptScratch
				local __surge_capacity = __surge_keptCapacity
				local __surge_cursor = 0
				__surge_cursor = __surge_writePackedAxisAngle(__surge_scratch, 0, value)
				__surge_keptScratch = __surge_scratch
				__surge_keptCapacity = __surge_capacity
				return __surge_finishWrite(__surge_scratch, __surge_cursor)
			end,
			deserialize = function(input)
				local __surge_input = input
				local val2, size3 = __surge_readPackedAxisAngle(__surge_input, 0)
				return val2
			end,
		}
	end)(),
	["Quantized packed"] = (function()
		local __surge_keptScratch = buffer.create(64)
		local __surge_keptCapacity = 64
		return {
			serialize = function(value)
				local __surge_scratch = __surge_keptScratch
				local __surge_capacity = __surge_keptCapacity
				local __surge_cursor = 0
				__surge_cursor = __surge_writePackedQuantized(__surge_scratch, 0, value)
				__surge_keptScratch = __surge_scratch
				__surge_keptCapacity = __surge_capacity
				return __surge_finishWrite(__surge_scratch, __surge_cursor)
			end,
			deserialize = function(input)
				local __surge_input = input
				local val2, size3 = __surge_readPackedQuantized(__surge_input, 0)
				return val2
			end,
		}
	end)(),
	["Matrix packed"] = (function()
		local __surge_keptScratch = buffer.create(64)
		local __surge_keptCapacity = 64
		return {
			serialize = function(value)
				local __surge_scratch = __surge_keptScratch
				local __surge_capacity = __surge_keptCapacity
				local __surge_cursor = 0
				__surge_cursor = __surge_writePackedMatrix(__surge_scratch, 0, value)
				__surge_keptScratch = __surge_scratch
				__surge_keptCapacity = __surge_capacity
				return __surge_finishWrite(__surge_scratch, __surge_cursor)
			end,
			deserialize = function(input)
				local __surge_input = input
				local val2, size3 = __surge_readPackedMatrix(__surge_input, 0)
				return val2
			end,
		}
	end)(),
}
return {
	codecs = codecs,
}
