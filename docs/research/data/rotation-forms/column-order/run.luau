--!optimize 2
local N, ROUNDS = 50, 100
return function()
	print("PROBE version " .. version())
	local sets = { native = require(script.Native), plain = require(script.Plain) }
	for _ = 1, 3 do
		for _, name in { "native", "plain" } do
			local start = os.clock()
			sets[name].loop()
			print(string.format("PROBE loop %s %.4f s", name, os.clock() - start))
		end
	end
	local rng = Random.new(20261223)
	local list = table.create(N)
	for i = 1, N do
		list[i] = CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0.3, 2.8)) + rng:NextUnitVector() * 500
	end
	local value = { list = list }
	local cells = {}
	for name, set in sets do
		local bytes = {}
		for arm, write in set.write do
			local order = if string.find(arm, "rows") then "rows" else "columns"
			local out = buffer.tostring(write(value))
			assert(bytes[order] == nil or bytes[order] == out, "bytes differ: " .. arm)
			bytes[order] = out
			for i, back in set.read[order](write(value)).list do assert(back == list[i], "trip: " .. arm) end
			table.insert(cells, { name = name .. " write " .. arm, t = {}, run = function(n) for _ = 1, n do write(value) end end })
		end
		assert(bytes.rows ~= bytes.columns, "the orders write the same bytes")
		for arm, read in set.read do
			local input = set.write[arm](value)
			table.insert(cells, { name = name .. " read " .. arm, t = {}, run = function(n) for _ = 1, n do read(input) end end })
		end
	end
	table.sort(cells, function(a, b) return a.name < b.name end)
	for _, cell in cells do
		cell.run(400)
		local start = os.clock()
		cell.run(400)
		cell.times = math.max(1, math.ceil(0.01 / ((os.clock() - start) / 400)))
	end
	for _ = 1, ROUNDS do
		-- A new order each round, so that no arm always follows the same one.
		for i = #cells, 2, -1 do
			local j = rng:NextInteger(1, i)
			cells[i], cells[j] = cells[j], cells[i]
		end
		for k, cell in cells do
			local start = os.clock()
			cell.run(cell.times)
			table.insert(cell.t, (os.clock() - start) / cell.times / N * 1e9)
			if k % 9 == 0 then task.wait() end
		end
	end
	table.sort(cells, function(a, b) return a.name < b.name end)
	for _, cell in cells do
		local t = cell.t
		table.sort(t)
		print(string.format("PROBE time %-32s ns median=%.1f q1=%.1f q3=%.1f min=%.1f max=%.1f n=%d", cell.name, (t[50] + t[51]) / 2, t[25], t[76], t[1], t[100], #t))
	end
	print("PROBE done")
end
