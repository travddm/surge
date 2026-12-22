--!optimize 2
-- Requires each module once. A module that does not compile makes the engine print the compiler's message.
local root = script.Parent.modules
return function()
	print("RM VERSION", version())
	for _, folder in { "synthetic", "split" } do
		local names = {}
		for _, module in root[folder]:GetChildren() do table.insert(names, module.Name) end
		table.sort(names)
		for i, name in names do
			local ok, result = pcall(require, root[folder][name])
			print("RM LIMIT", folder .. "|" .. name .. "|" .. (if ok then "ok" else tostring(result):sub(1, 160)))
			if not ok or i % 20 == 0 then task.wait() end
		end
	end
end
