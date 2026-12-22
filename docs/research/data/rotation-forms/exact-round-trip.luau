-- Does CFrame -> GetComponents -> 12 f32 in a buffer -> CFrame.new give back an equal CFrame?
local SEED = 20261221
local rng = Random.new(SEED)
local buf = buffer.create(48)
local started = os.clock()

local function matrixTrip(cf: CFrame): CFrame
	local c = { cf:GetComponents() }
	for i = 1, 12 do
		buffer.writef32(buf, (i - 1) * 4, c[i])
	end
	local r = table.create(12)
	for i = 1, 12 do
		r[i] = buffer.readf32(buf, (i - 1) * 4)
	end
	return CFrame.new(r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[10], r[11], r[12])
end

local function axisAngleTrip(cf: CFrame): CFrame
	local axis, angle = cf:ToAxisAngle()
	local v = axis * angle
	buffer.writef32(buf, 0, v.X)
	buffer.writef32(buf, 4, v.Y)
	buffer.writef32(buf, 8, v.Z)
	local w = Vector3.new(buffer.readf32(buf, 0), buffer.readf32(buf, 4), buffer.readf32(buf, 8))
	if w.Magnitude == 0 then
		return CFrame.new(cf.Position)
	end
	return CFrame.fromAxisAngle(w.Unit, w.Magnitude) + cf.Position
end

local groups = {}
local order = {}
local function check(group: string, cf: CFrame)
	local g = groups[group]
	if not g then
		g = { n = 0, neq = 0, comp = 0, maxd = 0, zero = 0, notF32 = 0, nan = 0, aaNeq = 0, aaMax = 0, samples = {} }
		groups[group] = g
		table.insert(order, group)
	end
	g.n += 1
	local back = matrixTrip(cf)
	local a, b = { cf:GetComponents() }, { back:GetComponents() }
	local aa = axisAngleTrip(cf)
	local c = { aa:GetComponents() }
	if aa ~= cf then
		g.aaNeq += 1
	end
	local differs = false
	for i = 1, 12 do
		if a[i] ~= a[i] then
			g.nan += 1
		elseif a[i] ~= b[i] then
			differs = true
			g.comp += 1
			g.maxd = math.max(g.maxd, math.abs(a[i] - b[i]))
		elseif a[i] == 0 and 1 / a[i] ~= 1 / b[i] then
			g.zero += 1
		end
		buffer.writef32(buf, 0, a[i])
		if buffer.readf32(buf, 0) ~= a[i] and a[i] == a[i] then
			g.notF32 += 1
		end
		if i > 3 and c[i] == c[i] and a[i] == a[i] then
			g.aaMax = math.max(g.aaMax, math.abs(a[i] - c[i]))
		end
	end
	if back ~= cf then
		g.neq += 1
	end
	if (back ~= cf or differs) and #g.samples < 3 then
		local s = {}
		for i = 1, 12 do
			table.insert(s, string.format("%.9g>%.9g", a[i], b[i]))
		end
		table.insert(g.samples, table.concat(s, " "))
	end
end

local function unit(): Vector3
	return rng:NextUnitVector()
end
local function vec(m: number): Vector3
	return Vector3.new(rng:NextNumber(-m, m), rng:NextNumber(-m, m), rng:NextNumber(-m, m))
end
local MAGS = { 1e-5, 1, 1e3, 1e6 }
local function pos(i: number): Vector3
	return vec(MAGS[i % 4 + 1])
end
local function rot(): CFrame
	return CFrame.fromAxisAngle(unit(), rng:NextNumber(-math.pi, math.pi))
end

local N = 50000
for m = 1, 4 do
	local name = string.format("random axis-angle, position up to %g", MAGS[m])
	for _ = 1, N do
		check(name, rot() + vec(MAGS[m]))
	end
	task.wait()
end
for i = 1, N do
	local q = { rng:NextNumber(-1, 1), rng:NextNumber(-1, 1), rng:NextNumber(-1, 1), rng:NextNumber(-1, 1) }
	local p = pos(i)
	check("random quaternion", CFrame.new(p.X, p.Y, p.Z, q[1], q[2], q[3], q[4]))
end
task.wait()

local AXES = { Vector3.xAxis, Vector3.yAxis, Vector3.zAxis, -Vector3.xAxis, -Vector3.yAxis, -Vector3.zAxis }
local aligned = 0
for _, x in AXES do
	for _, y in AXES do
		if x:Dot(y) == 0 then
			aligned += 1
			local r = CFrame.fromMatrix(Vector3.zero, x, y, x:Cross(y))
			check("24 axis-aligned, at origin", r)
			for i = 1, 40 do
				check("24 axis-aligned, 40 positions each", r + pos(i))
			end
		end
	end
end
for x = 0, 3 do
	for y = 0, 3 do
		for z = 0, 3 do
			check("quarter turns by CFrame.Angles", CFrame.Angles(x * math.pi / 2, y * math.pi / 2, z * math.pi / 2))
		end
	end
end
for i = 1, N do
	local p = pos(i)
	check("CFrame.Angles", CFrame.new(p) * CFrame.Angles(rng:NextNumber(-4, 4), rng:NextNumber(-4, 4), rng:NextNumber(-4, 4)))
	check("CFrame.lookAt", CFrame.lookAt(p, p + unit() * rng:NextNumber(0.1, 1000)))
	local x = unit()
	local y = x:Cross(unit()).Unit
	check("CFrame.fromMatrix, orthonormal, 3 vectors", CFrame.fromMatrix(p, x, y, x:Cross(y)))
	check("CFrame.fromMatrix, orthonormal, 2 vectors", CFrame.fromMatrix(p, x, y))
	check("CFrame.fromMatrix, arbitrary vectors", CFrame.fromMatrix(p, vec(3), vec(3), vec(3)))
	if i % 10000 == 0 then
		task.wait()
	end
end

for i = 1, N do
	local a, b, c = rot() + pos(i), rot() + pos(i + 1), rot() + vec(100)
	check("ADDED product of 2", a * b)
	check("ADDED product of 3", a * b * c)
	check("ADDED inverse", a:Inverse())
	check("ADDED inverse times self", a:Inverse() * a)
	check("ADDED ToObjectSpace", a:ToObjectSpace(b))
	check("ADDED Lerp", a:Lerp(b, rng:NextNumber()))
	if i % 10000 == 0 then
		task.wait()
	end
end
for _ = 1, 200 do
	local cf = CFrame.identity
	for i = 1, 1000 do
		cf *= rot() + vec(1)
		if i % 10 == 0 then
			check("ADDED running product, up to 1000 factors", cf)
		end
	end
end
local part = Instance.new("Part")
for i = 1, 5000 do
	part.CFrame = rot() + pos(i)
	check("ADDED a Part's CFrame", part.CFrame)
end
part:Destroy()
check("ADDED extreme positions", CFrame.new(math.huge, -math.huge, 3e38))
check("ADDED extreme positions", CFrame.new(1e-45, -1e-40, 1.2e-38))
check("ADDED extreme positions", CFrame.new(-0, 16777217, 0.1))

print(string.format("PROBE seed=%d version=%s aligned=%d", SEED, version(), aligned))
local total, bad = 0, 0
for _, name in order do
	local g = groups[name]
	total += g.n
	bad += g.neq
	print(string.format(
		"PROBE %-46s n=%d neq=%d diffComponents=%d maxDiff=%.3g zeroSign=%d notF32=%d nan=%d | axisAngle neq=%d max=%.3g",
		name, g.n, g.neq, g.comp, g.maxd, g.zero, g.notF32, g.nan, g.aaNeq, g.aaMax))
	for _, s in g.samples do
		print("PROBE   sample " .. s)
	end
end
-- Control: is `==` strict? Move one component by the smallest f32 step and compare.
local function step(x: number): number
	buffer.writef32(buf, 0, x)
	buffer.writeu32(buf, 0, buffer.readu32(buf, 0) + 1)
	return buffer.readf32(buf, 0)
end
local control, seen = 0, 0
for i = 1, 1200 do
	local cf = rot() + vec(100)
	local c = { cf:GetComponents() }
	local k = (i - 1) % 12 + 1
	c[k] = step(c[k])
	control += 1
	if CFrame.new(table.unpack(c)) ~= cf then
		seen += 1
	end
end
print(string.format("PROBE control: one f32 step in one component compares unequal in %d of %d", seen, control))
print(string.format("PROBE total n=%d neq=%d seconds=%.1f DONE", total, bad, os.clock() - started))
