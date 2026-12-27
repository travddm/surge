-- The exits give what the helper without one gives, and only an exact identity takes them.
return function()
	local rng = Random.new(20261227)
	local full, vec, rot, ang = require(script.Parent.ways["rotation-vector"]), require(script.Parent.compiled["rotation-vector"]).rotationVector, require(script.Parent.ways["rotation-vector-drot"]), require(script.Parent.ways["rotation-vector-dang"])
	local checked, differ, lost, zeroAngle = 0, 0, 0, 0
	for e = -9, 0 do for _ = 1, 20000 do
		local cf = CFrame.fromAxisAngle(rng:NextUnitVector(), 10 ^ (e - rng:NextNumber())) + Vector3.new(rng:NextNumber(-500, 500), 1, 2)
		local _, angle = cf:ToAxisAngle()
		local a = full(cf)
		checked += 1
		if angle == 0 then zeroAngle += 1 end
		if a ~= vec(cf) or a ~= rot(cf) or a ~= ang(cf, angle) then differ += 1 end
		if a == Vector3.zero then lost += 1 end
	end end
	print("PROBE same checked", checked, "differ", differ, "lost", lost, "angle 0 from ToAxisAngle", zeroAngle)
	local id = CFrame.new(1, 2, 3)
	print("PROBE identity", select(2, id:ToAxisAngle()), full(id), vec(id), rot(id), ang(id, 0))
end
