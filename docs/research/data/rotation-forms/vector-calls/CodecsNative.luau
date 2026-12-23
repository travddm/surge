--!native
--!optimize 2
return {
	cframeWrite = {
	a = function(value)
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
	b = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			buffer.writevectorf32x3(out, at, item.Position)
			buffer.writevectorf32x3(out, at + 12, item.XVector)
			buffer.writevectorf32x3(out, at + 24, item.YVector)
			buffer.writevectorf32x3(out, at + 36, item.ZVector)
			at += 48
		end
		return out
	end,
	c = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			local _, _1, _2, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
			buffer.writevectorf32x3(out, at, item.Position)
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
	d = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 48)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			local x, y, z, r00, r01, r02, r10, r11, r12, r20, r21, r22 = item:GetComponents()
			buffer.writevectorf32x3(out, at, Vector3.new(x, y, z))
			buffer.writevectorf32x3(out, at + 12, Vector3.new(r00, r01, r02))
			buffer.writevectorf32x3(out, at + 24, Vector3.new(r10, r11, r12))
			buffer.writevectorf32x3(out, at + 36, Vector3.new(r20, r21, r22))
			at += 48
		end
		return out
	end,
	a2 = function(value)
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
	},
	cframeRead = {
	a = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 16), buffer.readf32(input, at + 20), buffer.readf32(input, at + 24), buffer.readf32(input, at + 28), buffer.readf32(input, at + 32), buffer.readf32(input, at + 36), buffer.readf32(input, at + 40), buffer.readf32(input, at + 44))
			at += 48
		end
		return { list = result }
	end,
	b = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = CFrame.fromMatrix(buffer.readvectorf32x3(input, at), buffer.readvectorf32x3(input, at + 12), buffer.readvectorf32x3(input, at + 24), buffer.readvectorf32x3(input, at + 36))
			at += 48
		end
		return { list = result }
	end,
	bn = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 24), buffer.readf32(input, at + 36), buffer.readf32(input, at + 16), buffer.readf32(input, at + 28), buffer.readf32(input, at + 40), buffer.readf32(input, at + 20), buffer.readf32(input, at + 32), buffer.readf32(input, at + 44))
			at += 48
		end
		return { list = result }
	end,
	c = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			local p = buffer.readvectorf32x3(input, at)
			result[i] = CFrame.new(p.X, p.Y, p.Z, buffer.readf32(input, at + 12), buffer.readf32(input, at + 16), buffer.readf32(input, at + 20), buffer.readf32(input, at + 24), buffer.readf32(input, at + 28), buffer.readf32(input, at + 32), buffer.readf32(input, at + 36), buffer.readf32(input, at + 40), buffer.readf32(input, at + 44))
			at += 48
		end
		return { list = result }
	end,
	d = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			local p, x, y, z = buffer.readvectorf32x3(input, at), buffer.readvectorf32x3(input, at + 12), buffer.readvectorf32x3(input, at + 24), buffer.readvectorf32x3(input, at + 36)
			result[i] = CFrame.new(p.X, p.Y, p.Z, x.X, x.Y, x.Z, y.X, y.Y, y.Z, z.X, z.Y, z.Z)
			at += 48
		end
		return { list = result }
	end,
	a2 = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = CFrame.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8), buffer.readf32(input, at + 12), buffer.readf32(input, at + 16), buffer.readf32(input, at + 20), buffer.readf32(input, at + 24), buffer.readf32(input, at + 28), buffer.readf32(input, at + 32), buffer.readf32(input, at + 36), buffer.readf32(input, at + 40), buffer.readf32(input, at + 44))
			at += 48
		end
		return { list = result }
	end,
	},
	vectorWrite = {
	a = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 12)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			buffer.writef32(out, at, item.X)
			buffer.writef32(out, at + 4, item.Y)
			buffer.writef32(out, at + 8, item.Z)
			at += 12
		end
		return out
	end,
	b = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 12)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			buffer.writevectorf32x3(out, at, item)
			at += 12
		end
		return out
	end,
	a2 = function(value)
		local list = value.list
		local len = #list
		local out = buffer.create((if len < 254 then 1 elseif len <= 65535 then 3 else 5) + len * 12)
		buffer.writeu8(out, 0, len)
		local at = 1
		for _, item in list do
			buffer.writef32(out, at, item.X)
			buffer.writef32(out, at + 4, item.Y)
			buffer.writef32(out, at + 8, item.Z)
			at += 12
		end
		return out
	end,
	},
	vectorRead = {
	a = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = Vector3.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8))
			at += 12
		end
		return { list = result }
	end,
	b = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = buffer.readvectorf32x3(input, at)
			at += 12
		end
		return { list = result }
	end,
	a2 = function(input)
		local count = buffer.readu8(input, 0)
		local result = table.create(count)
		local at = 1
		for i = 1, count do
			result[i] = Vector3.new(buffer.readf32(input, at), buffer.readf32(input, at + 4), buffer.readf32(input, at + 8))
			at += 12
		end
		return { list = result }
	end,
	},
}
