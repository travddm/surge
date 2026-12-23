--!native
--!optimize 2
return {
write = {
["rows"] = function(value)
	local list = value.list
	local len = #list
	local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
	buffer.writeu8(out, 0, len)
	local at = 1
	for _, item in list do
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
		buffer.writef32(out, at, x)
		buffer.writef32(out, at + 4, y)
		buffer.writef32(out, at + 8, z)
		buffer.writef32(out, at + 12, r00)
		buffer.writef32(out, at + 16, r01)
		buffer.writef32(out, at + 20, r02)
		buffer.writef32(out, at + 24, r10)
		buffer.writef32(out, at + 28, r11)
		buffer.writef32(out, at + 32, r12)
		buffer.writef32(out, at + 36, r20)
		buffer.writef32(out, at + 40, r21)
		buffer.writef32(out, at + 44, r22)
		at += 48
	end
	return out
end,
["rows copy"] = function(value)
	local list = value.list
	local len = #list
	local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
	buffer.writeu8(out, 0, len)
	local at = 1
	for _, item in list do
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
		buffer.writef32(out, at, x)
		buffer.writef32(out, at + 4, y)
		buffer.writef32(out, at + 8, z)
		buffer.writef32(out, at + 12, r00)
		buffer.writef32(out, at + 16, r01)
		buffer.writef32(out, at + 20, r02)
		buffer.writef32(out, at + 24, r10)
		buffer.writef32(out, at + 28, r11)
		buffer.writef32(out, at + 32, r12)
		buffer.writef32(out, at + 36, r20)
		buffer.writef32(out, at + 40, r21)
		buffer.writef32(out, at + 44, r22)
		at += 48
	end
	return out
end,
["columns"] = function(value)
	local list = value.list
	local len = #list
	local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
	buffer.writeu8(out, 0, len)
	local at = 1
	for _, item in list do
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
		buffer.writef32(out, at, x)
		buffer.writef32(out, at + 4, y)
		buffer.writef32(out, at + 8, z)
		buffer.writef32(out, at + 12, r00)
		buffer.writef32(out, at + 16, r10)
		buffer.writef32(out, at + 20, r20)
		buffer.writef32(out, at + 24, r01)
		buffer.writef32(out, at + 28, r11)
		buffer.writef32(out, at + 32, r21)
		buffer.writef32(out, at + 36, r02)
		buffer.writef32(out, at + 40, r12)
		buffer.writef32(out, at + 44, r22)
		at += 48
	end
	return out
end,
["columns copy"] = function(value)
	local list = value.list
	local len = #list
	local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
	buffer.writeu8(out, 0, len)
	local at = 1
	for _, item in list do
		local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
		buffer.writef32(out, at, x)
		buffer.writef32(out, at + 4, y)
		buffer.writef32(out, at + 8, z)
		buffer.writef32(out, at + 12, r00)
		buffer.writef32(out, at + 16, r10)
		buffer.writef32(out, at + 20, r20)
		buffer.writef32(out, at + 24, r01)
		buffer.writef32(out, at + 28, r11)
		buffer.writef32(out, at + 32, r21)
		buffer.writef32(out, at + 36, r02)
		buffer.writef32(out, at + 40, r12)
		buffer.writef32(out, at + 44, r22)
		at += 48
	end
	return out
end,
["columns by vector"] = function(value)
	local list = value.list
	local len = #list
	local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
	buffer.writeu8(out, 0, len)
	local at = 1
	for _, item in list do
		local p, x, y, z = item.Position, item.XVector, item.YVector, item.ZVector
		buffer.writef32(out, at, p.X)
		buffer.writef32(out, at + 4, p.Y)
		buffer.writef32(out, at + 8, p.Z)
		buffer.writef32(out, at + 12, x.X)
		buffer.writef32(out, at + 16, x.Y)
		buffer.writef32(out, at + 20, x.Z)
		buffer.writef32(out, at + 24, y.X)
		buffer.writef32(out, at + 28, y.Y)
		buffer.writef32(out, at + 32, y.Z)
		buffer.writef32(out, at + 36, z.X)
		buffer.writef32(out, at + 40, z.Y)
		buffer.writef32(out, at + 44, z.Z)
		at += 48
	end
	return out
end,
},
read = {
["rows"] = function(input)
	local count = buffer.readu8(input, 0)
	local result = table.create(count)
	local at = 1
	for i = 1, count do
		result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 16), buffer.readf32(input, at + 20), buffer.readf32(input, at + 24), buffer.readf32(input, at + 28), buffer.readf32(input, at + 32), buffer.readf32(input, at + 36), buffer.readf32(input, at + 40), buffer.readf32(input, at + 44))
		at += 48
	end
	return { list = result }
end,
["rows copy"] = function(input)
	local count = buffer.readu8(input, 0)
	local result = table.create(count)
	local at = 1
	for i = 1, count do
		result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 16), buffer.readf32(input, at + 20), buffer.readf32(input, at + 24), buffer.readf32(input, at + 28), buffer.readf32(input, at + 32), buffer.readf32(input, at + 36), buffer.readf32(input, at + 40), buffer.readf32(input, at + 44))
		at += 48
	end
	return { list = result }
end,
["columns"] = function(input)
	local count = buffer.readu8(input, 0)
	local result = table.create(count)
	local at = 1
	for i = 1, count do
		result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 24), buffer.readf32(input, at + 36), buffer.readf32(input, at + 16), buffer.readf32(input, at + 28), buffer.readf32(input, at + 40), buffer.readf32(input, at + 20), buffer.readf32(input, at + 32), buffer.readf32(input, at + 44))
		at += 48
	end
	return { list = result }
end,
["columns copy"] = function(input)
	local count = buffer.readu8(input, 0)
	local result = table.create(count)
	local at = 1
	for i = 1, count do
		result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 24), buffer.readf32(input, at + 36), buffer.readf32(input, at + 16), buffer.readf32(input, at + 28), buffer.readf32(input, at + 40), buffer.readf32(input, at + 20), buffer.readf32(input, at + 32), buffer.readf32(input, at + 44))
		at += 48
	end
	return { list = result }
end,
},
loop = function() local s = 0 for i = 1, 2e7 do s = (s * 3 + i) % 1000003 end return s end,
}
