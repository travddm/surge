--!native
--!optimize 2
local X, Y, ZERO, IDENTITY = Vector3.xAxis, Vector3.yAxis, Vector3.zero, CFrame.identity
return function(cf: CFrame, angle: number): Vector3
	if angle < 0.1 and cf.XVector == X and cf.YVector == Y then return ZERO end
	local _, _, _, r00, r01, r02, r10, r11, r12, r20, r21, r22 = cf:GetComponents()
	local w, x, y, z
	local trace = r00 + r11 + r22
	if trace > 0 then
		w, x, y, z = trace + 1, r21 - r12, r02 - r20, r10 - r01
	elseif r00 >= r11 and r00 >= r22 then
		w, x, y, z = r21 - r12, 1 + r00 - r11 - r22, r01 + r10, r02 + r20
	elseif r11 >= r22 then
		w, x, y, z = r02 - r20, r01 + r10, 1 + r11 - r00 - r22, r12 + r21
	else
		w, x, y, z = r10 - r01, r02 + r20, r12 + r21, 1 + r22 - r00 - r11
	end
	if w < 0 then
		w, x, y, z = -w, -x, -y, -z
	end
	local length = math.sqrt(x * x + y * y + z * z)
	local scale = if length > 0 then 2 * math.atan2(length, w) / length else 0
	return Vector3.new(x * scale, y * scale, z * scale)
end
