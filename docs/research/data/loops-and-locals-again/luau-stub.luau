-- In place of a library that needs Roblox: its entries build, and the runner never times them.
local nothing = setmetatable({}, { __index = function() return function() return { encode = function() return { bytes = 0, side = 0 } end } end end })
return nothing
