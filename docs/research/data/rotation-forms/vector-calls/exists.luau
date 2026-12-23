return function()
	local lib, names = buffer :: any, {}
	for name in lib do table.insert(names, name) end
	table.sort(names)
	print("PROBE buffer " .. table.concat(names, " "))
	local all = true
	for _, name in { "readvectorf32x2", "writevectorf32x2", "readvectorf32x3", "writevectorf32x3" } do
		print("PROBE exists", name, typeof(lib[name]))
		all = all and typeof(lib[name]) == "function"
	end
	if not all then return false end
	-- 12 bytes and no more, at the end of a buffer and at an odd offset.
	local b = buffer.create(16)
	buffer.fill(b, 0, 0xAB)
	buffer.writevectorf32x3(b, 1, Vector3.new(1, -0, 0.1))
	print("PROBE around", buffer.readu8(b, 0), buffer.readu8(b, 13), buffer.readu8(b, 14), buffer.readu8(b, 15), "expect 171 four times")
	print("PROBE back", buffer.readvectorf32x3(b, 1) == Vector3.new(1, -0, 0.1), typeof(buffer.readvectorf32x3(b, 1)), 1 / buffer.readvectorf32x3(b, 1).Y)
	local small = buffer.create(12)
	print("PROBE 12 bytes at 0", pcall(buffer.writevectorf32x3, small, 0, Vector3.one), pcall(buffer.readvectorf32x3, small, 0))
	print("PROBE past the end", pcall(buffer.writevectorf32x3, small, 1, Vector3.one))
	print("PROBE past the end", pcall(buffer.readvectorf32x3, small, 1))
	local s = CFrame.fromMatrix(Vector3.zero, Vector3.new(2, 0, 0), Vector3.new(0, 3, 0), Vector3.new(0, 0, -5))
	print("PROBE fromMatrix scaled", s:GetComponents())
	return true
end
