--!native
--!optimize 2
-- The error of each form through the codecs that surge compiles, on the rotations accuracy.luau uses.
local codecs = require(script.Parent.compiled.codecs).codecs
local PI = math.pi
local arms = {}
for _, name in { "AxisAngle bare", "AxisAngle packed", "Quantized bare", "Quantized packed" } do
	local codec = codecs[name]
	table.insert(arms, { name, function(cf) return codec.deserialize(codec.serialize(cf)) end })
end
table.insert(arms, { "engine alone", function(cf) return CFrame.fromAxisAngle(cf:ToAxisAngle()) end })
-- The largest component difference, and the angle between the two rotations in degrees, both in doubles.
local function errors(a, b)
	local p, q, m = { a:GetComponents() }, { b:GetComponents() }, 0
	for i = 4, 12 do m = math.max(m, math.abs(p[i] - q[i])) end
	local r = table.create(9, 0)
	for i = 0, 2 do for j = 0, 2 do local s = 0 for k = 0, 2 do s += p[4 + i * 3 + k] * q[4 + j * 3 + k] end r[i * 3 + j + 1] = s end end
	local x, y, z = r[8] - r[6], r[3] - r[7], r[4] - r[2]
	return m, math.deg(math.atan2(math.sqrt(x * x + y * y + z * z), r[1] + r[5] + r[9] - 1))
end
local function report(name, list)
	for _, arm in arms do
		local worst, sum, worstDeg, sumDeg, over = 0, 0, 0, 0, 0
		for _, cf in list do
			local m, d = errors(cf, arm[2](cf))
			worst = math.max(worst, m) sum += m worstDeg = math.max(worstDeg, d) sumDeg += d
			if d > 0.01 then over += 1 end
		end
		task.wait()
		print(string.format("PROBE error %-22s %-20s component max=%.2g mean=%.2g | degrees max=%.2g mean=%.2g | over 0.01 degrees %d of %d", name, arm[1], worst, sum / #list, worstDeg, sumDeg / #list, over, #list))
	end
	task.wait()
end
return function()
	local rng = Random.new(20261225)
	local EDGES = { 0, 1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1 }
	for _, near in { "pi", "0" } do
		for b = 1, #EDGES - 1 do
			local list = table.create(5000)
			for i = 1, 5000 do
				local gap = rng:NextNumber(EDGES[b], EDGES[b + 1])
				list[i] = CFrame.fromAxisAngle(rng:NextUnitVector(), if near == "pi" then PI - gap else gap)
			end
			report(string.format("%s, %g to %g", near, EDGES[b], EDGES[b + 1]), list)
		end
	end
	local list = table.create(5000)
	for i = 1, 5000 do list[i] = CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(1, PI - 1)) end
	report("between", list)
	-- A half turn with ordinary rounding: 180 degrees about an axis, composed with a rotation and its inverse.
	for i = 1, 5000 do
		local turn = CFrame.fromAxisAngle(rng:NextUnitVector(), rng:NextNumber(0, PI))
		list[i] = turn * CFrame.Angles(0, PI, 0) * turn:Inverse()
	end
	report("composed half turns", list)
	for i = 1, 5000 do list[i] = CFrame.Angles(0, PI, 0) * CFrame.Angles(rng:NextNumber(-1e-3, 1e-3), 0, rng:NextNumber(-1e-3, 1e-3)) end
	report("tilted half turns", list)
	-- Uniform random rotations: a quaternion of four normal numbers.
	local function normal() return math.sqrt(-2 * math.log(1 - rng:NextNumber())) * math.cos(2 * PI * rng:NextNumber()) end
	local all = table.create(200000)
	for i = 1, 200000 do
		all[i] = CFrame.new(0, 0, 0, normal(), normal(), normal(), normal())
	end
	task.wait()
	report("200000 random", all)
	local unequal, unsnapped = 0, 0
	for _, cf in all do
		local value = cf + Vector3.new(rng:NextNumber(-500, 500), rng:NextNumber(-500, 500), rng:NextNumber(-500, 500))
		if codecs["Matrix bare"].deserialize(codecs["Matrix bare"].serialize(value)) ~= value then unequal += 1 end
		if codecs["Matrix packed"].deserialize(codecs["Matrix packed"].serialize(value)) ~= value then unsnapped += 1 end
	end
	print("PROBE Matrix unequal bare", unequal, "packed", unsnapped, "of", #all)
end
