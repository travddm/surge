--!native
--!optimize 2
local N, ROUNDS = 50, 60
return function()
	local rng = Random.new(20261228)
	local function at() return Vector3.new(rng:NextNumber(-500, 500), rng:NextNumber(-500, 500), rng:NextNumber(-500, 500)) end
	local cframes, vectors, aligned = table.create(N), table.create(N), table.create(N)
	for i = 1, N do
		cframes[i] = CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0.3, 2.8)) + at()
		vectors[i] = at()
		aligned[i] = CFrame.new(at())
	end
	local cells = {}
	local function add(name, run) table.insert(cells, { name = name, run = run, t = {} }) end
	for _, build in { "Native", "Plain" } do
		local codecs = require(script.Parent["Codecs" .. build])
		for _, kind in { "cframe", "vector" } do
			local value = { list = if kind == "cframe" then cframes else vectors }
			for arm, write in codecs[kind .. "Write"] do add(build .. " " .. kind .. " write " .. arm, function(n) for _ = 1, n do write(value) end end) end
			for arm, read in codecs[kind .. "Read"] do
				local input = codecs[kind .. "Write"][if arm == "b" or arm == "bn" then "b" else "a"](value)
				add(build .. " " .. kind .. " read " .. arm, function(n) for _ = 1, n do read(input) end end)
			end
		end
		for _, shape in { { "arbitrary", cframes }, { "aligned", aligned } } do
			for _, arm in { "1", "2", "Vec" } do
				local m = require(script.Parent["Packed" .. build .. arm])
				local write, read, list, out = m.writePackedMatrix, m.readPackedMatrix, shape[2], buffer.create(49 * N)
				local input = buffer.create(49 * N)
				local pos = 0
				for i = 1, N do pos += write(input, pos, list[i]) end
				local check = 0
				for i = 1, N do local v, size = read(input, check) if v ~= list[i] then print("PROBE packed trip differs", build, shape[1], arm, i) end check += size end
				local label = if arm == "1" then "a" elseif arm == "2" then "a2" else "b"
				add(build .. " packed " .. shape[1] .. " write " .. label, function(n) for _ = 1, n do local p = 0 for i = 1, N do p += write(out, p, list[i]) end end end)
				add(build .. " packed " .. shape[1] .. " read " .. label, function(n) for _ = 1, n do local p = 0 for i = 1, N do local _, size = read(input, p) p += size end end end)
			end
		end
	end
	table.sort(cells, function(a, b) return a.name < b.name end)
	for _, cell in cells do
		cell.run(200)
		local start = os.clock()
		cell.run(400)
		cell.times = math.max(1, math.ceil(0.01 / ((os.clock() - start) / 400)))
	end
	assert(#cells % 31 ~= 0)
	local began = os.clock()
	for round = 1, ROUNDS do
		for k = 1, #cells do
			local cell = cells[(k * 31 + round * 13) % #cells + 1]
			local start = os.clock()
			cell.run(cell.times)
			table.insert(cell.t, (os.clock() - start) / cell.times / N * 1e9)
			if k % 16 == 0 then task.wait() end
		end
		task.wait()
	end
	for _, cell in cells do
		table.sort(cell.t)
		local t = cell.t
		print(string.format("PROBE time %-36s ns median=%.1f q1=%.1f q3=%.1f min=%.1f max=%.1f n=%d", cell.name, (t[30] + t[31]) / 2, t[15], t[46], t[1], t[60], #t))
	end
	print(string.format("PROBE timing cells=%d seconds=%.1f", #cells, os.clock() - began))
end
