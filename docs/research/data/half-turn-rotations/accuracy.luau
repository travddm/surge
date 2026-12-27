--!native
--!optimize 2
-- The error of three ways to take a rotation's axis times its angle, through surge's own bytes and read.
local rotationVector = require(script.Parent.ways["rotation-vector"])
local new, old = require(script.Parent["split-header"]), require(script.Parent.before)
local PI, S = math.pi, 32767 / math.pi
local buf = buffer.create(64)
local function read(x, y, z)
	local angle = math.sqrt(x * x + y * y + z * z)
	local scale = if angle > 1e-6 then math.sin(angle * 0.5) / angle else 0.5
	return CFrame.new(0, 0, 0, x * scale, y * scale, z * scale, math.cos(angle * 0.5))
end
local function asF32(v)
	buffer.writef32(buf, 0, v.X) buffer.writef32(buf, 4, v.Y) buffer.writef32(buf, 8, v.Z)
	return read(buffer.readf32(buf, 0), buffer.readf32(buf, 4), buffer.readf32(buf, 8))
end
local function asI16(v)
	buffer.writei16(buf, 0, math.round(v.X * S)) buffer.writei16(buf, 2, math.round(v.Y * S)) buffer.writei16(buf, 4, math.round(v.Z * S))
	return read(buffer.readi16(buf, 0) / S, buffer.readi16(buf, 2) / S, buffer.readi16(buf, 4) / S)
end
local function engine(cf) local axis, angle = cf:ToAxisAngle() return axis * angle end
local THRESHOLDS = { 0.01, 0.03, 0.1, 0.3, 1 }
local ways = { { "A", engine }, { "B", rotationVector } }
for _, t in THRESHOLDS do
	table.insert(ways, { "D " .. t, function(cf)
		local axis, angle = cf:ToAxisAngle()
		return if angle > t and angle < PI - t then axis * angle else rotationVector(cf)
	end })
end
local arms = {}
for _, form in { "AxisAngle", "Quantized" } do
	for _, way in ways do
		local vector, back = way[2], if form == "AxisAngle" then asF32 else asI16
		table.insert(arms, { form .. " " .. way[1], function(cf) return back(vector(cf)) end })
	end
end
local function packed(write, readBack) return function(cf) write(buf, 0, cf) return (readBack(buf, 0)) end end
table.insert(arms, { "AxisAngle packed", packed(new.writePackedAxisAngle, new.readPackedAxisAngle) })
table.insert(arms, { "Quantized packed", packed(new.writePackedQuantized, new.readPackedQuantized) })
table.insert(arms, { "master packed", packed(old.writePackedCFrame, old.readPackedCFrame) })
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
		print(string.format("PROBE error %-22s %-18s component max=%.2g mean=%.2g | degrees max=%.2g mean=%.2g | over 0.01 degrees %d of %d", name, arm[1], worst, sum / #list, worstDeg, sumDeg / #list, over, #list))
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
	local shares = table.create(#THRESHOLDS, 0)
	for i = 1, 200000 do
		all[i] = CFrame.new(0, 0, 0, normal(), normal(), normal(), normal())
		local _, angle = all[i]:ToAxisAngle()
		for k, t in THRESHOLDS do if not (angle > t and angle < PI - t) then shares[k] += 1 end end
	end
	task.wait()
	report("200000 random", all)
	for k, t in THRESHOLDS do print(string.format("PROBE share threshold %g slow %.4f", t, shares[k] / 200000)) end
end
