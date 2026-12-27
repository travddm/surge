--!native
--!optimize 2
local SEED = 20261221
local rng = Random.new(SEED)
local bufA, bufB = buffer.create(49), buffer.create(49)
local codecs = require(script.Parent.CodecsNative)
local plain = require(script.Parent.CodecsPlain)
-- The bits of the twelve components: tells -0 from 0 and one NaN from another.
local function bits(cf)
	local c, r = { cf:GetComponents() }, table.create(12)
	for i = 1, 12 do buffer.writef32(bufA, 0, c[i]) r[i] = buffer.readu32(bufA, 0) end
	return r, c
end
local one = { list = table.create(1) }
local function trip(set, w, r) return function(cf) one.list[1] = cf return set.cframeRead[r](set.cframeWrite[w](one)).list[1] end end
local trips = {
	{ "rows, f32 calls, CFrame.new", trip(codecs, "a", "a") },
	{ "columns, vector calls, fromMatrix", trip(codecs, "b", "b") },
	{ "columns, vector calls, fromMatrix, no native", trip(plain, "b", "b") },
	{ "columns, vector write, CFrame.new", trip(codecs, "b", "bn") },
	{ "rows, vector position", trip(codecs, "c", "c") },
	{ "rows, vector calls", trip(codecs, "d", "d") },
	{ "CONTROL columns read as rows", trip(codecs, "b", "a") },
	{ "CONTROL fromMatrix without Z", function(cf) return CFrame.fromMatrix(cf.Position, cf.XVector, cf.YVector) end },
}
local groups, order = {}, {}
local layout = { checked = 0, rowsDiffer = 0, columnsDiffer = 0 }
local function check(group, cf)
	local g = groups[group]
	if not g then g = { n = 0, nan = 0 } for i in trips do g[i] = { neq = 0, bits = 0, max = 0 } end groups[group] = g table.insert(order, group) end
	g.n += 1
	local a, c = bits(cf)
	local hasNan = cf ~= cf
	if hasNan then g.nan += 1 end
	for i, t in trips do
		local back = t[2](cf)
		local s = g[i]
		if back ~= cf and not hasNan then s.neq += 1 end
		local b, d = bits(back)
		local same = true
		for k = 1, 12 do
			if a[k] ~= b[k] then
				same = false
				if c[k] == c[k] and d[k] == d[k] and math.abs(c[k]) < math.huge then s.max = math.max(s.max, math.abs(c[k] - d[k])) end
			end
		end
		if not same then
			s.bits += 1
			if not s.sample then s.sample = {} for k = 1, 12 do table.insert(s.sample, string.format("%.9g>%.9g", c[k], d[k])) end end
		end
	end
	-- The vector calls write the bytes the f32 calls write: rows against rows, and the columns against the rows' transpose.
	one.list[1] = cf
	local rows, rowsVec, cols = codecs.cframeWrite.a(one), codecs.cframeWrite.d(one), codecs.cframeWrite.b(one)
	layout.checked += 1
	if buffer.tostring(rows) ~= buffer.tostring(rowsVec) then layout.rowsDiffer += 1 end
	for r = 0, 2 do for k = 0, 2 do if buffer.readu32(rows, 13 + (r * 3 + k) * 4) ~= buffer.readu32(cols, 13 + (k * 3 + r) * 4) then layout.columnsDiffer += 1 end end end
end
return function()
local started = os.clock()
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


-- Past gate 1: matrices that are no rotation, and values at the ends of an f32.
local function scaled(cf, sx, sy, sz) return CFrame.fromMatrix(cf.Position, cf.XVector * sx, cf.YVector * sy, cf.ZVector * sz) end
for i = 1, N do
	local cf = rot() + pos(i)
	check("NEW scaled, uniform, 0.01 to 100", scaled(cf, table.unpack(table.create(3, 10 ^ rng:NextNumber(-2, 2)))))
	check("NEW scaled, each axis", scaled(cf, 10 ^ rng:NextNumber(-2, 2), 10 ^ rng:NextNumber(-2, 2), 10 ^ rng:NextNumber(-2, 2)))
	check("NEW mirrored, one axis", scaled(cf, if i % 3 == 0 then -1 else 1, if i % 3 == 1 then -1 else 1, if i % 3 == 2 then -1 else 1))
	check("NEW sheared", CFrame.fromMatrix(cf.Position, cf.XVector, cf.YVector + cf.XVector * rng:NextNumber(-2, 2), cf.ZVector))
	if i % 5000 == 0 then task.wait() end
end
-- The source built from twelve numbers, so that fromMatrix has no part in it.
local specials = { 0, -0, 1, -1, 1e-45, -1e-40, 1.2e-38, 3.4e38, -3.4e38, 0.1, 1 / 3 }
for i = 1, N do
	local c = table.create(12)
	for k = 1, 12 do c[k] = specials[rng:NextInteger(1, #specials)] end
	check("NEW twelve special values", CFrame.new(table.unpack(c)))
	for k = 1, 12 do c[k] = rng:NextNumber(-3, 3) end
	check("NEW twelve random numbers", CFrame.new(table.unpack(c)))
	if i % 5000 == 0 then task.wait() end
end
specials = { 0 / 0, math.huge, -math.huge, 0, 1 }
for _ = 1, 2000 do
	local c = table.create(12)
	for k = 1, 12 do c[k] = specials[rng:NextInteger(1, #specials)] end
	check("NEW NaN and infinity", CFrame.new(table.unpack(c)))
end
check("NEW all zero", CFrame.new(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0))
local gate, total = 0, 0
for _, name in order do
	local g = groups[name]
	total += g.n
	if name:sub(1, 3) ~= "NEW" then gate += g.n end
	for i, t in trips do
		local s = g[i]
		print(string.format("PROBE exact %-44s | %-46s n=%d nan=%d neq=%d bitsDiffer=%d max=%.3g", t[1], name, g.n, g.nan, s.neq, s.bits, s.max))
		if s.sample and not t[1]:match("CONTROL") then print("PROBE   sample " .. table.concat(s.sample, " ")) end
	end
end
print("PROBE bytes checked", layout.checked, "rows differ", layout.rowsDiffer, "column words differ", layout.columnsDiffer)
local function step(x) buffer.writef32(bufB, 0, x) buffer.writeu32(bufB, 0, buffer.readu32(bufB, 0) + 1) return buffer.readf32(bufB, 0) end
local seen = 0
for i = 1, 1200 do
	local cf = rot() + vec(100)
	local c = { cf:GetComponents() }
	local k = (i - 1) % 12 + 1
	c[k] = step(c[k])
	if CFrame.new(table.unpack(c)) ~= cf then seen += 1 end
end
print("PROBE control one step unequal", seen, "of 1200")
print(string.format("PROBE exact total n=%d gate=%d seconds=%.1f", total, gate, os.clock() - started))
end
