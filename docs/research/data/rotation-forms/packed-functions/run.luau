--!native
--!optimize 2
return function()
local N = 50
local F, F2, A, I, O = require(script.Parent["split-header"]), require(script.Parent["split-header-again"]), require(script.Parent["form-as-argument"]), require(script.Parent["function-per-form"]), require(script.Parent.before)
local rng = Random.new(20261224)
local shapes = { arbitrary = {}, aligned = {} }
for i = 1, N do
	local p = Vector3.new(rng:NextNumber(-500, 500), rng:NextNumber(-500, 500), rng:NextNumber(-500, 500))
	shapes.arbitrary[i] = CFrame.new(p) * CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0.1, 3))
	shapes.aligned[i] = CFrame.new(p) * CFrame.Angles(0, math.pi / 2 * (i % 4), 0)
end
local function writer(fn)
	return function(arr, buf, times)
		for _ = 1, times do local c = 0 for i = 1, N do c += fn(buf, c, arr[i]) end end
	end
end
local function reader(fn)
	return function(out, buf, times)
		for _ = 1, times do local c = 0 for i = 1, N do local v, s = fn(buf, c) out[i] = v c += s end end
	end
end
local aw, ar = A.writePackedCFrame, A.readPackedCFrame
local argW = {
	Matrix = function(arr, buf, times) for _ = 1, times do local c = 0 for i = 1, N do c += aw(buf, c, arr[i], "Matrix") end end end,
	AxisAngle = function(arr, buf, times) for _ = 1, times do local c = 0 for i = 1, N do c += aw(buf, c, arr[i], "AxisAngle") end end end,
	Quantized = function(arr, buf, times) for _ = 1, times do local c = 0 for i = 1, N do c += aw(buf, c, arr[i], "Quantized") end end end,
}
local argR = {
	Matrix = function(out, buf, times) for _ = 1, times do local c = 0 for i = 1, N do local v, s = ar(buf, c, "Matrix") out[i] = v c += s end end end,
	AxisAngle = function(out, buf, times) for _ = 1, times do local c = 0 for i = 1, N do local v, s = ar(buf, c, "AxisAngle") out[i] = v c += s end end end,
	Quantized = function(out, buf, times) for _ = 1, times do local c = 0 for i = 1, N do local v, s = ar(buf, c, "Quantized") out[i] = v c += s end end end,
}
local cells = {}
for _, form in { "Matrix", "AxisAngle", "Quantized" } do
	for _, shape in { "arbitrary", "aligned" } do
		local arms = {
			{ "function", writer(F["writePacked" .. form]), reader(F["readPacked" .. form]) },
			{ "function again", writer(F2["writePacked" .. form]), reader(F2["readPacked" .. form]) },
			{ "argument, head inline", argW[form], argR[form] },
			{ "function, head inline", writer(I["writePacked" .. form]), reader(I["readPacked" .. form]) },
		}
		if form == "AxisAngle" then table.insert(arms, { "before", writer(O.writePackedCFrame), reader(O.readPackedCFrame) }) end
		local first
		for _, arm in arms do
			local buf, out = buffer.create(49 * N), table.create(N)
			arm[2](shapes[shape], buf, 1)
			arm[3](out, buf, 1)
			local worst = 0
			for i = 1, N do
				local a, b = { shapes[shape][i]:GetComponents() }, { out[i]:GetComponents() }
				for k = 1, 12 do worst = math.max(worst, math.abs(a[k] - b[k])) end
			end
			first = first or buffer.tostring(buf)
			print(string.format("PROBE check %s %s %s same bytes=%s worst=%.2g", form, shape, arm[1], tostring(first == buffer.tostring(buf)), worst))
			table.insert(cells, { name = form .. " " .. shape .. " write " .. arm[1], run = arm[2], a = shapes[shape], buf = buf, t = {} })
			table.insert(cells, { name = form .. " " .. shape .. " read " .. arm[1], run = arm[3], a = out, buf = buf, t = {} })
		end
	end
end
for _, cell in cells do
	cell.run(cell.a, cell.buf, 200)
	local start = os.clock()
	cell.run(cell.a, cell.buf, 500)
	cell.times = math.max(1, math.ceil(0.012 / ((os.clock() - start) / 500)))
end
local ROUNDS = 30
for round = 1, ROUNDS do
	for k = 1, #cells do
		local cell = cells[(k * 7 + round * 11) % #cells + 1]
		local start = os.clock()
		cell.run(cell.a, cell.buf, cell.times)
		table.insert(cell.t, (os.clock() - start) / cell.times / N * 1e9)
	end
	task.wait()
end
local function q(list, p) local c = table.clone(list) table.sort(c) return c[math.clamp(math.round(p * #c), 1, #c)] end
for _, cell in cells do
	local a, b = {}, {}
	for i, t in cell.t do table.insert(if i <= ROUNDS / 2 then a else b, t) end
	print(string.format("PROBE %-44s ns median=%.1f q1=%.1f q3=%.1f halves=%.1f/%.1f n=%d", cell.name, q(cell.t, 0.5), q(cell.t, 0.25), q(cell.t, 0.75), q(a, 0.5), q(b, 0.5), #cell.t))
end
print("PROBE cells " .. #cells)
end
