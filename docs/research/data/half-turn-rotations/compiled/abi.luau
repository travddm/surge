local abi = {}
for _, name in { "alloc", "cframe", "rotation-vector" } do
	for key, value in require(script.Parent[name]) do abi[key] = value end
end
return abi
