--!native
--!optimize 2
local function arithmetic(n: number) local x = 0.5 for i = 1, n do x = x * 1.0000001 + i * 0.5 - x * 0.25 end return x end
local function buffers(b: buffer, n: number) for i = 0, n - 1 do buffer.writeu16(b, i * 2, i) end local s = 0 for i = 0, n - 1 do s += buffer.readu16(b, i * 2) end return s end
return { arithmetic = arithmetic, buffers = buffers }
