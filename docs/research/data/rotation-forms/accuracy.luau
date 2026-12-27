-- surge's exact AxisAngle and Quantized round trips, binned by how far the angle is from pi.
local rng = Random.new(20261222)
local buf = buffer.create(24)
local function fromVector(x, y, z)
	local angle = math.sqrt(x * x + y * y + z * z)
	local scale = if angle > 1e-6 then math.sin(angle * 0.5) / angle else 0.5
	return CFrame.new(0, 0, 0, x * scale, y * scale, z * scale, math.cos(angle * 0.5))
end
local function axisAngle(cf)
	local axis, angle = cf:ToAxisAngle()
	local rv = axis * angle
	buffer.writef32(buf, 0, rv.X) buffer.writef32(buf, 4, rv.Y) buffer.writef32(buf, 8, rv.Z)
	return fromVector(buffer.readf32(buf, 0), buffer.readf32(buf, 4), buffer.readf32(buf, 8))
end
local Q = 32767 / math.pi
local function quantized(cf)
	local axis, angle = cf:ToAxisAngle()
	local rv = axis * ((if angle > math.pi then angle - 2 * math.pi else angle) * Q)
	buffer.writei16(buf, 0, math.round(rv.X)) buffer.writei16(buf, 2, math.round(rv.Y)) buffer.writei16(buf, 4, math.round(rv.Z))
	return fromVector(buffer.readi16(buf, 0) / Q, buffer.readi16(buf, 2) / Q, buffer.readi16(buf, 4) / Q)
end
local function diff(a, b)
	local p, q, m = { a:GetComponents() }, { b:GetComponents() }, 0
	for i = 4, 12 do m = math.max(m, math.abs(p[i] - q[i])) end
	return m
end
-- Is the loss in ToAxisAngle itself? The length of the axis it returns, and the engine's own way back.
local function engine(cf)
	local axis, angle = cf:ToAxisAngle()
	return CFrame.fromAxisAngle(axis, angle)
end
local EDGES = { 0, 1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1, math.pi }
for b = 1, #EDGES - 1 do
	local lo, hi = EDGES[b], EDGES[b + 1]
	local mA, mQ, mE, sA, n, len, bigA = 0, 0, 0, 0, 20000, 0, 0
	for _ = 1, n do
		local gap = rng:NextNumber(lo, hi)
		local cf = CFrame.fromAxisAngle(rng:NextUnitVector(), math.pi - gap)
		local a = diff(cf, axisAngle(cf))
		mA = math.max(mA, a) sA += a
		if a > 1e-6 then bigA += 1 end
		mQ = math.max(mQ, diff(cf, quantized(cf)))
		mE = math.max(mE, diff(cf, engine(cf)))
		len = math.max(len, math.abs(cf:ToAxisAngle().Magnitude - 1))
	end
	print(string.format("PROBE pi-angle in [%g, %g] n=%d axisAngle max=%.2g mean=%.2g over1e-6=%d | quantized max=%.2g | engine fromAxisAngle max=%.2g | axis length error=%.2g", lo, hi, n, mA, sA / n, bigA, mQ, mE, len))
	task.wait()
end
local mA, mQ, over6, over5, over4, over3, n = 0, 0, 0, 0, 0, 0, 200000
for i = 1, n do
	local cf = CFrame.new(0, 0, 0, rng:NextNumber(-1, 1), rng:NextNumber(-1, 1), rng:NextNumber(-1, 1), rng:NextNumber(-1, 1))
	local a = diff(cf, axisAngle(cf))
	mA = math.max(mA, a)
	if a > 1e-6 then over6 += 1 end
	if a > 1e-5 then over5 += 1 end
	if a > 1e-4 then over4 += 1 end
	if a > 1e-3 then over3 += 1 end
	mQ = math.max(mQ, diff(cf, quantized(cf)))
	if i % 50000 == 0 then task.wait() end
end
print(string.format("PROBE random quaternions n=%d axisAngle max=%.2g over 1e-6=%d 1e-5=%d 1e-4=%d 1e-3=%d | quantized max=%.2g", n, mA, over6, over5, over4, over3, mQ))
local mm = 0
for x = 0, 3 do for y = 0, 3 do for z = 0, 3 do
	local cf = CFrame.Angles(x * math.pi / 2, y * math.pi / 2, z * math.pi / 2)
	mm = math.max(mm, diff(cf, axisAngle(cf)))
end end end
print(string.format("PROBE quarter turns axisAngle max=%.2g", mm))
print("PROBE total DONE")
