--!optimize 2
-- Times every arm of every row in one process. Prints "RM ..." lines.
local root = script.Parent
local trees, wide = root.trees, root.wide
local TRIALS, TRIAL_SECONDS, WARM_UP, CHUNK, YIELD_AFTER = 9, 0.1, 0.05, 250, 0.25
local sinceYield = 0
local function chunk(run)
	local start = os.clock()
	for _ = 1, CHUNK do run() end
	local elapsed = os.clock() - start
	sinceYield += elapsed
	if sinceYield >= YIELD_AFTER then sinceYield = 0; task.wait() end
	return elapsed
end
local function trial(run, seconds)
	local elapsed, calls = 0, 0
	while elapsed < seconds do elapsed += chunk(run); calls += CHUNK end
	return calls / elapsed
end
local function settle() for _ = 1, 3 do task.wait() end sinceYield = 0 end
local function row(set, name, half, columns)
	local rates = {}
	for i, c in columns do rates[i] = {}; trial(c.run, WARM_UP) end
	for t = 1, TRIALS do
		for k = 1, #columns do
			local i = (k + t - 2) % #columns + 1
			table.insert(rates[i], trial(columns[i].run, TRIAL_SECONDS))
		end
	end
	for i, c in columns do
		local parts = {}
		for _, r in rates[i] do table.insert(parts, string.format("%.0f", r)) end
		print("RM ROW", set .. "|" .. name .. "|" .. half .. "|" .. c.name .. "|" .. table.concat(parts, " "))
	end
	settle()
end
local function native()
	local b = buffer.create(2000)
	for name, m in { native = require(root.KNative), plain = require(root.KPlain) } do
		local a = trial(function() m.arithmetic(1000) end, 0.2)
		local w = trial(function() m.buffers(b, 1000) end, 0.2)
		print("RM NATIVE", string.format("%s arithmetic %.3f us buffers %.3f us", name, 1e6 / a, 1e6 / w))
	end
end
local CONTROLS = { "fbs", "flamework2", "blink", "baseline" }
local BOTH = { "instance-refs", "guarded-union", "tagged-union", "sparse-updates", "nested-arrays", "sequences", "id-set", "tuple-rest" }
local ENCODE = { "large-array", "blink-benches", "string-heavy", "enum-heavy", "leaderboard" }
local function fixturesOf(tree, module)
	local out = {}
	for _, fixture in require(trees[tree].bench.fixtures[module]) do
		if type(fixture) == "table" and fixture.entries then out[fixture.name] = fixture end
	end
	return out
end
local function catalogRows(modules, halves)
	for _, module in modules do
		local ref = fixturesOf("ref", module)
		local arms = { ref2 = fixturesOf("ref2", module), fold = fixturesOf("fold", module), index = fixturesOf("index", module) }
		local names = {}
		for name in ref do table.insert(names, name) end
		table.sort(names)
		for _, name in names do
			for _, half in halves do
				local columns = {}
				local function add(label, fixture, library)
					for _, e in fixture.entries do
						if e.library == library then
							if half == halves[1] then
								local m = e.measure()
								print("RM CHECK", name .. "|" .. label .. "|" .. m.bytes .. "|" .. m.side .. "|" .. tostring(m.roundTrip) .. "|" .. tostring(m.maxError))
							end
							table.insert(columns, { name = label, run = e[half] })
						end
					end
				end
				add("ref", ref[name], "surge")
				add("ref2", arms.ref2[name], "surge")
				if modules == BOTH then add("fold", arms.fold[name], "surge") end
				if half == "encode" and module ~= "id-set" then add("index", arms.index[name], "surge") end
				for _, library in CONTROLS do add(library, ref[name], library) end
				row("catalog", name, half, columns)
			end
		end
	end
end
local WIDE = { "num_150", "str_50", "vec_80", "mix_60", "opt_28", "arr_22", "num_400", "str_64", "vec_150", "mix_120", "opt_60", "arr_36" }
local MIXED = { "str", "vec", "u8", "bool", "opt" }
local function valueOf(kind, i)
	if kind == "mix" then kind = MIXED[i % 5 + 1] end
	if kind == "num" then return i * 1.5 end
	if kind == "str" then return "value " .. i end
	if kind == "vec" then return Vector3.new(i, i + 1, i + 2) end
	if kind == "u8" then return i % 256 end
	if kind == "bool" then return i % 2 == 0 end
	if kind == "opt" then return if i % 2 == 0 then "value " .. i else nil end
	return { 1, 2, 3, i % 256 }
end
local function same(a, b)
	if type(a) ~= "table" then return a == b end
	if type(b) ~= "table" then return false end
	for k, v in a do if not same(v, b[k]) then return false end end
	for k in b do if a[k] == nil then return false end end
	return true
end
local function wideRows()
	for _, shape in WIDE do
		local kind, n = shape:match("(%a+)_(%d+)")
		local value = {}
		for i = 0, tonumber(n) - 1 do value["p" .. i] = valueOf(kind, i) end
		local encode, decode, bytes = {}, {}, nil
		for _, arm in { "blocks", "blocks2", "flat" } do
			local ok, module = pcall(require, wide[arm][shape])
			if not ok then print("RM WIDEFAIL", shape, arm, module) continue end
			local codec = module.codec
			local encoded = codec.serialize(value)
			local text = buffer.tostring(encoded)
			bytes = bytes or text
			print("RM CHECK", shape .. "|" .. arm .. "|" .. #text .. "|bytes same as blocks " .. tostring(text == bytes) .. "|round trip " .. tostring(same(value, codec.deserialize(encoded))))
			table.insert(encode, { name = arm, run = function() codec.serialize(value) end })
			table.insert(decode, { name = arm, run = function() codec.deserialize(encoded) end })
		end
		local controls = require(wide.ctl[shape])
		for _, name in { "fbs", "serio" } do
			local c = controls[name]
			local e = c.serialize(value)
			table.insert(encode, { name = name, run = function() c.serialize(value) end })
			table.insert(decode, { name = name, run = if name == "fbs" then function() c.deserialize(e.buffer, e.blobs) end else function() c.deserialize(e) end })
		end
		row("wide", shape, "encode", encode)
		row("wide", shape, "decode", decode)
	end
end
return function(trials, seconds)
	TRIALS, TRIAL_SECONDS = trials or TRIALS, seconds or TRIAL_SECONDS
	print("RM VERSION", version())
	native()
	settle()
	catalogRows(BOTH, { "encode", "decode" })
	catalogRows(ENCODE, { "encode" })
	wideRows()
	native()
end
