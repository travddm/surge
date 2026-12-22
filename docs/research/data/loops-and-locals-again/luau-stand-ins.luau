-- Stand-ins for the Roblox objects the timed rows hold, for a Luau with no Roblox API. Vectors are Luau's own.
local function kind(name)
	return { new = function(...) return { kind = name, ... } end }
end
local function enum(names)
	local items, all = {}, {}
	for name in string.gmatch(names, "%S+") do items[name] = { Name = name, Value = #all }; table.insert(all, items[name]) end
	function items.FromValue(_, value) return all[value + 1] end
	function items.GetEnumItems() return table.clone(all) end
	return items
end
local Color3 = { new = function(r, g, b) return { R = r, G = g, B = b } end, fromRGB = function(r, g, b) return { R = r / 255, G = g / 255, B = b / 255 } end }
local sequence = { new = function(keypoints) return { Keypoints = keypoints } end }
return {
	Instance = { new = function() return newproxy() end },
	Color3 = Color3, CFrame = kind("CFrame"),
	NumberSequence = sequence, ColorSequence = sequence,
	NumberSequenceKeypoint = { new = function(t, v, e) return { Time = t, Value = v, Envelope = e or 0 } end },
	ColorSequenceKeypoint = { new = function(t, c) return { Time = t, Value = c } end },
	Enum = {
		Material = enum("Air Asphalt Basalt Brick Cardboard Carpet CeramicTiles ClayRoofTiles Cobblestone Concrete CorrodedMetal CrackedLava DiamondPlate Fabric Foil ForceField Glacier Glass Granite Grass Ground Ice LeafyGrass Leather Limestone Marble Metal Mud Neon Pavement Pebble Plaster Plastic Rock RoofShingles Rubber Salt Sand Sandstone Slate SmoothPlastic Snow Water Wood WoodPlanks"),
		HumanoidRigType = enum("R6 R15"),
	},
}
