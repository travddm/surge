-- Runs the speed suite (section 6 of docs/specs/benchmark-harness.md) inside a real Roblox Studio
-- process, via `mise run bench:speed`. The size tier needs no Roblox process and runs under Lune
-- instead, through scripts/lune-size-runner.luau. scripts/run-studio.mjs hands this file to
-- Studio's `RunScript` task, which runs it in the opened place without simulating Play:
-- `MainServer`/`MainBenchmarks` (see default.project.json) never fire on their own, so this is the
-- only thing that runs. Reuses src/index.ts's own `runBenchmarks()` (the same function the disabled
-- `MainBenchmarks` Script calls for a manual Play-based run) rather than reimplementing it here.
-- Studio closes when this file returns, so `runBenchmarks()` does not return until the verdict is
-- printed; it waits by yielding, which is what lets Studio draw frames during the run.
--
-- The task passes no arguments into the script, so this file is the only channel a scoped run
-- (`mise run bench:speed:only`) has: scripts/record-speed-benchmarks.mjs copies this file into
-- dist/ with the run's scope -- its row patterns, columns, halves and code kind -- substituted into
-- the line below, and runs the copy. An empty scope measures the whole catalog.
-- Keep that line on one line and exactly as written -- the recorder matches it verbatim and stops
-- when it does not find it, rather than running the full catalog under a name that says otherwise.
local scope = {}
-- An error this file raises closes Studio before it reaches the output, so it leaves as the verdict.
local ran, message = pcall(function()
	require(game:GetService("ServerStorage"):WaitForChild("tests")).runBenchmarks(scope)
end)
if not ran then
	print(`BENCH_RESULT: ERROR ({message})`)
end
