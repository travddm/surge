--!native
--!optimize 2
local N, ROUNDS = 50, 30
return function()
	local rng = Random.new(20261226)
	local function normal() return math.sqrt(-2 * math.log(1 - rng:NextNumber())) * math.cos(2 * math.pi * rng:NextNumber()) end
	local function at() return CFrame.new(rng:NextNumber(-500, 500), rng:NextNumber(-500, 500), rng:NextNumber(-500, 500)) end
	local shapes = {
		{ "random", function() return at() * CFrame.new(0, 0, 0, normal(), normal(), normal(), normal()) end },
		{ "ordinary", function() return at() * CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0.3, 2.8)) end },
		{ "near pi", function() return at() * CFrame.fromAxisAngle(rng:NextUnitVector(), math.pi - rng:NextNumber(0, 0.05)) end },
		{ "near 0", function() return at() * CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0, 0.05)) end },
		{ "identity", at },
	}
	local cells, buf = {}, buffer.create(25 * N)
	for _, shape in shapes do
		local list = table.create(N)
		for i = 1, N do list[i] = shape[2]() end
		for _, form in { "AxisAngle", "Quantized" } do
			for _, arm in { "A", "A2", "B", "Binline", "D", "Dinline", "Drot", "Dang", "F" } do
				table.insert(cells, { name = form .. " " .. shape[1] .. " " .. arm, run = require(script.Parent.ways[arm])[form], list = list, t = {} })
			end
		end
	end
	-- The packed write, a function call for each CFrame, before (A) and as compiled (F).
	for _, shape in shapes do
		local list = table.create(N)
		for i = 1, N do list[i] = shape[2]() end
		for _, form in { "AxisAngle", "Quantized" } do
			for _, arm in { "function-per-form", "compiled" } do
				local write = require(if arm == "compiled" then script.Parent.compiled.cframe else script.Parent["function-per-form"])["writePacked" .. form]
				table.insert(cells, { name = "packed " .. form .. " " .. shape[1] .. " " .. (if arm == "function-per-form" then "A" else "F"), list = list, t = {}, run = function(items, out, count)
					local at = 0
					for i = 1, count do at += write(out, at, items[i]) end
				end })
			end
		end
	end
	-- One call of a compiled codec for each CFrame, packed against unpacked.
	local codecs = require(script.Parent.compiled.codecs).codecs
	for _, shape in { shapes[1], shapes[5] } do
		local list = table.create(N)
		for i = 1, N do list[i] = shape[2]() end
		for _, form in { "Matrix", "AxisAngle", "Quantized" } do
			for _, layout in { "bare", "packed" } do
				local codec = codecs[form .. " " .. layout]
				local bytes = table.create(N)
				for i = 1, N do bytes[i] = codec.serialize(list[i]) end
				local serialize, deserialize = codec.serialize, codec.deserialize
				table.insert(cells, { name = "serialize " .. form .. " " .. shape[1] .. " " .. layout, list = list, t = {}, run = function(items, _, count) for i = 1, count do serialize(items[i]) end end })
				table.insert(cells, { name = "deserialize " .. form .. " " .. shape[1] .. " " .. layout, list = bytes, t = {}, run = function(items, _, count) for i = 1, count do deserialize(items[i]) end end })
			end
		end
	end
	for _, cell in cells do
		for _ = 1, 200 do cell.run(cell.list, buf, N) end
		local start = os.clock()
		for _ = 1, 500 do cell.run(cell.list, buf, N) end
		cell.times = math.max(1, math.ceil(0.01 / ((os.clock() - start) / 500)))
	end
	assert(#cells % 31 ~= 0)
	for round = 1, ROUNDS do
		for k = 1, #cells do
			local cell = cells[(k * 31 + round * 13) % #cells + 1]
			local run, list = cell.run, cell.list
			local start = os.clock()
			for _ = 1, cell.times do run(list, buf, N) end
			table.insert(cell.t, (os.clock() - start) / cell.times / N * 1e9)
		end
		task.wait()
	end
	for _, cell in cells do
		table.sort(cell.t)
		print(string.format("PROBE time %-36s ns median=%.1f q1=%.1f q3=%.1f min=%.1f max=%.1f n=%d", cell.name, cell.t[15], cell.t[8], cell.t[23], cell.t[1], cell.t[30], #cell.t))
	end
end
