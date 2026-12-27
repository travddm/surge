# Loop bodies, index loops and the locals budget, measured again

2026-12-22 and 2026-12-27 · `2cab752` · Roblox Studio 0.751.0.7511598 and
0.751.0.7511605 · Luau 0.751 (`luau.exe` and `luau-compile.exe`) · Lune 0.10.5

## Abstract

Three choices in surge's generated code were measured again after Luau changed
how it checks buffer accesses and counts locals: in Studio 0.751, interpreted as
it runs by default and native with a local flag, and in the command-line Luau
0.751 with native code. Folding the cursor inside loop bodies made no row
faster, and under native code it slowed four of the eight decodes in Studio, to
between 0.955× and 0.980×, and six on the command line, to between 0.899× and
0.982×. Writing arrays by index made none faster either, and slowed nine of
thirteen encodes interpreted and four native in Studio, the large array to
0.849× and 0.821×. Without the locals budget, Studio 0.751 compiled every wide
object the emitter counted at 296 locals or fewer, against 200 on Lune 0.10.5.
One table constructor then read some wide objects faster and others slower,
native in Studio from 1.256× to 0.930×, and one that Studio read at 1.056× the
command line read at 0.957×.

## Background

Each choice rests on an earlier measurement, all of native code, on a 12th Gen
Intel Core i9-12900KF:

- **Loop bodies.** The pass that writes a reservation at the cursor's known
  value leaves a loop's body as the emitter wrote it (Transformer 5.30 in
  [specs/transformer.md](../specs/transformer.md)). Folded there too, the
  instance references' encode measured 0.910× and 0.887×, on Roblox
  0.742.0.7421053 ([cursor-known-values.md](cursor-known-values.md)).
- **Index loops.** An array is written with a generic `for`. A numeric `for`
  that reads each element at its index measured 0.887× on the large array and
  0.943× on `Blink: Entities`, on Roblox 0.740.19.7400931
  ([per-element-encode.md](per-element-encode.md)).
- **The locals budget.** Past 120 locals in a function, the emitter wraps an
  object's properties in blocks of at most 32, and the read builds the object by
  assignment rather than with one table constructor (Transformer 5.8). Luau
  allowed 200 locals in a function, each counted to the end of its scope.

Luau has since changed under all three. Its [December 2026
recap](https://luau.org/news/2026-12-18-luau-recap-runtime-2026/) lists the
merging of separate buffer length checks in native code, and locals that reuse
each other's registers within one scope. The [Studio 743 release
notes](https://create.roblox.com/docs/release-notes/release-notes-743) state
that a local stops counting toward the limit of 200 after its last use, and that
a local holding a constant does not count.

## Method

**Probe builds.** Each change was made in a temporary copy of the transformer at
`2cab752`, alone, by the edits in
[probe-builds.cjs](data/loops-and-locals-again/probe-builds.cjs). The copy with
no change on compiled every benchmark module to the bytes the committed
transformer does. Master at `edc7d93` compiles every row and wide object timed
here to those same bytes: what it changed since is the code of a `CFrame`.

- _Folded loops_: the pass treats a loop's body as it does any block, as
  `c0635cf` did. It changed the codecs of eight rows: instance references,
  guarded union, tagged union, sparse updates, nested arrays, sequences, set and
  tuples with a rest.
- _Index loops_: an array's length is bound once, and `for i = 1, len` reads
  `arr[i]`, as `e2deaf7` and rbxts-transformer-surge `ff2f6ec` did. It changed
  the `serialize` of every row that writes an array. The `CFrame` rows, the
  layout, the tree and the tuples were left out of the timings.
- _Flat_: the budget raised to 100,000, so that no function gets blocks. No
  benchmark row's read is built by assignment, so this was measured on generated
  objects of `N` properties of one kind, from
  [wide-shapes.cjs](data/loops-and-locals-again/wide-shapes.cjs): `num`, `str`,
  `vec`, `opt` (an optional string), `arr` (an array of `u8`), `mix` (five kinds
  in turn) and `chk` (strings, with `readChecks` and `writeChecks` on).

**The same work.** In every set each probe wrote the reference's byte count on
each catalog row, and the size tier's output was the same for the three catalog
builds. The flat codecs wrote the same bytes as the ones with blocks. Every
value read back equal to its round trip. The round-trip suite ran in Studio too,
once interpreted and once native: 223 of its 224 cases passed both times. The
one that failed both times is of a quantized rotation, 0.00023 off where it
allows 0.0001, and no `CFrame` was timed (`checks.tsv`).

**Timings.** One process loads every build, and the reference twice, as two
copies of the same files. The columns of a row take one trial in turn, and the
first column moves by one each round, so a drift within the process reaches all
of them. This is not the speed tier's own protocol, which times one build in a
process. [runner.luau](data/loops-and-locals-again/runner.luau) is the runner. A
process gives a cell one ratio: the probe's median over the mean of the two
reference medians.

| Set                   | Ran on                                              | Processes | Trials for each column |
| --------------------- | --------------------------------------------------- | --------- | ---------------------- |
| Studio, interpreted   | Studio 0.751.0.7511598, edit mode, a plugin         | 3         | 9 of at least 0.1 s    |
| Studio, native, first | Studio 0.751.0.7511605, `--task RunScript`, flag on | 3         | 9 of at least 0.1 s    |
| Studio, native        | the same                                            | 16        | 5 of at least 0.05 s   |
| Command line, first   | `luau.exe` 0.751 with `--codegen`, `-O2 -g1`        | 5         | 9 of at least 0.05 s   |
| Command line          | the same                                            | 16        | 5 of at least 0.04 s   |
| Lune                  | Lune 0.10.5, which compiled each module native      | 3         | 5 of at least 0.04 s   |

The two native sets of Studio ran on 2026-12-27, the others on 2026-12-22. Each
set ran through a queue that ran no other heavy job beside it, on one and the
same computer, an Intel Core Ultra 9 290HX Plus with 24 threads. The CPU load
was not sampled. The earlier papers' figures are from another computer, so a
difference from one of them can be the processor's as well as Luau's.

**Whether native code ran.** Each process also timed two small kernels, one of
arithmetic and one of buffer writes and reads, in a module with `--!native` and
in one without.

**Native code in Studio.** Studio 0.751 has `FFlagLuauCodegen` off. The native
sets ran in a copy of Studio's folder with `{"FFlagLuauCodegen": "True"}` in
`ClientSettings/ClientAppSettings.json` beside the copied executable; the
installed Studio was not changed. Studio read that file only when it had just
downloaded its flags, and its log says which it did. A process counted when its
log named the download and the local file, and its native kernels ran at least
1.5 times as fast as its plain ones. All 19 did, on their first start
(`studio-native-launches.tsv`).

**What the command line lacks.** `luau.exe` has no Roblox API. A `Vector3` is
Luau's own vector, which `Vector3` is in Roblox, but the instance references'
blobs are plain userdata, the enum items are tables, and the sequences are
tables of keypoints
([luau-stand-ins.luau](data/loops-and-locals-again/luau-stand-ins.luau)). The
rows that hold none of these (the large array, the two Blink rows, strings,
unions, nested arrays, sets and tuples) run the generated code as it is.

**Flags.** Studio's values are those in its `StudioAppSettings.json` at each
run, the same for both versions: `FFlagLuauCodegen` False, which the local file
turned on for the native sets, `FFlagLuauCodegenBufferRangeMerge4` True, and
True for the two whose names start with `FFlagLuauCompileReuse`. `luau.exe`
knows 36 of the 699 Luau flags in that file, and ran with each at Studio's
value. The flag that turns the merging of buffer checks on is not among them, so
merging could not be turned off. One that is, `LuauCodegenBufferMergeStrict`,
changed the native code of 19 of the 212 generated modules, so the eight rows of
the folded loops were also timed with it off.

**Controls.** The second copy of the reference, and the columns no probe
touches: fbs, flamework2, Blink and the hand-written codec in Studio, flamework2
and the hand-written codec on the command line, and fbs and serio on the wide
objects in Studio.

**Reading.** Written before the runs, in
[readings.txt](data/loops-and-locals-again/readings.txt). In the interpreted
set, a cell moved when every process's ratio is outside the band of the second
copy over the first, over all cells of its half. The first command-line set
failed to resolve anything by that rule: the two copies differed by up to 0.587×
and 1.329× on encode, an offset that held for a whole process and changed with
the next. The second command-line set was run for that reason, under a rule
written after the first and before the second. Its interval is the 4th to the
13th of a cell's 16 ratios, which holds the median with 97.9% confidence, and a
cell moved when its whole interval is outside the floor: 1 plus or minus the
largest distance from 1 that any cell's median of the second copy over the first
reached in that half.

Studio's native sets went the same way. The first was read by the band, under
the condition that a half counts only if its band stays within 0.95 to 1.05, and
three of the four did not. The second was run for that reason, and is read alone
by the interval and the floor. That rule was chosen after the first set was
read, and written before the second ran, with the condition that no process be
added after.

**Limits.** Each of the 390 wide objects, 10 to 800 properties, was compiled as
two modules: one with a flat `serialize`, one with a flat `deserialize`. A set
of small written modules tested each rule on its own. Studio 0.751.0.7511598
required each module, and Lune and `luau-compile` compiled it, at optimization
level 2.

## Results

### Native code

| Ran on              | Arithmetic, native | Arithmetic, not | Buffers, native | Buffers, not |
| ------------------- | ------------------ | --------------- | --------------- | ------------ |
| Studio, interpreted | 5.69–5.84 µs       | 5.69–5.91 µs    | 10.2–10.8 µs    | 10.1–10.7 µs |
| Studio, native      | 2.80–2.85 µs       | 5.62–5.71 µs    | 3.97–4.05 µs    | 9.83–10.6 µs |
| `luau.exe`          | 2.80–3.32 µs       | 5.89–6.69 µs    | 3.97–4.67 µs    | 12.3–14.4 µs |

Without the local flag, `--!native` made no difference in Studio, and every
ratio of the interpreted set is of interpreted code. With it, the native kernels
ran 2.0 and 2.4 to 2.6 times as fast. With `--codegen`, `luau.exe` compiles both
modules to native code, so its figures without it are from a process run without
that option. Each is the lowest and highest reading, from `native-check.tsv`;
for Studio's native set, of the last reading in each process, since the first is
of a cold kernel.

The same flag on Studio's command line did nothing. Its launch parser knows an
undocumented `flags` argument, and four forms of it were tried on
0.751.0.7511598: the pair itself, a JSON object, the path of a JSON file, and
the pair beside `--skipHttpFFlags`. Studio started with each and ran
interpreted. In the last of three readings the `--!native` arithmetic took 5.81
to 5.86 µs and the plain 5.72 to 5.92 µs (`launch-flag-check.tsv`).

### The two copies and the controls

| Set                   | Encode, rows   | Decode, rows   | Encode, wide   | Decode, wide   | Controls, quartiles |
| --------------------- | -------------- | -------------- | -------------- | -------------- | ------------------- |
| Studio, interpreted   | [0.982, 1.031] | [0.947, 1.114] | [0.978, 1.056] | [0.947, 1.031] | [0.990, 1.004]      |
| Studio, native, first | [0.980, 1.066] | [0.966, 1.074] | [0.977, 1.045] | [0.925, 1.041] | [0.996, 1.002]      |
| Studio, native        | [0.960, 1.040] | [0.989, 1.011] | [0.911, 1.089] | [0.981, 1.019] | [0.987, 1.011]      |
| Command line          | [0.954, 1.046] | [0.992, 1.008] | [0.984, 1.016] | [0.988, 1.012] | [0.987, 1.022]      |

The figures of the two sets of three processes are the band of the two copies,
and those of the two sets of sixteen the floor. The controls are each control
cell's rate over its median across the processes, 110 cells in Studio and 29 on
the command line. The median control of each interpreted process was 0.984×,
1.000× and 1.002×. Of the sixteen native ones in Studio, fifteen read 0.995× to
1.005× and one 0.909×, and one of the sixteen on the command line read 1.147×;
both are kept. The floor of Studio's wide encodes is set by one object,
`arr_36`, whose copies differ by 1.089×. From `trials.tsv`, as every timing
below.

### Folded loops

Each figure is the median, and the range over three processes in the interpreted
set or the interval of the median in the native ones. "Strict off" is the
command-line set with `LuauCodegenBufferMergeStrict` off, whose floor is [0.974,
1.026] on encode and [0.985, 1.015] on decode.

| Row                 | Half   | Studio, interpreted  | Studio, native               | Command line, native         | Command line, strict off     |
| ------------------- | ------ | -------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| instance references | encode | 0.996 [0.995, 1.030] | 0.946 [0.933, 0.970]         | 0.896 [0.879, 0.959]         | 0.889 [0.871, 0.913], slower |
| instance references | decode | 0.995 [0.992, 1.048] | 0.974 [0.916, 1.028]         | 0.950 [0.927, 0.985], slower | 0.952 [0.942, 0.971], slower |
| guarded union       | encode | 0.999 [0.995, 1.009] | 0.987 [0.976, 1.007]         | 0.981 [0.971, 0.994]         | 0.982 [0.978, 0.990]         |
| guarded union       | decode | 0.996 [0.993, 1.039] | 0.955 [0.945, 0.974], slower | 0.997 [0.984, 1.016]         | 1.005 [0.975, 1.010]         |
| tagged union        | encode | 1.013 [1.007, 1.016] | 0.993 [0.978, 1.001]         | 0.998 [0.980, 1.141]         | 0.988 [0.972, 0.997]         |
| tagged union        | decode | 0.998 [0.894, 1.073] | 0.981 [0.934, 1.029]         | 0.981 [0.961, 0.990], slower | 0.991 [0.954, 1.003]         |
| sparse updates      | encode | 1.001 [0.993, 1.010] | 0.991 [0.976, 0.996]         | 0.985 [0.963, 1.003]         | 0.993 [0.949, 1.005]         |
| sparse updates      | decode | 0.982 [0.963, 0.995] | 0.963 [0.924, 0.982], slower | 0.899 [0.842, 0.923], slower | 0.913 [0.896, 0.950], slower |
| nested arrays       | encode | 1.030 [1.016, 1.035] | 0.994 [0.984, 1.018]         | 0.994 [0.976, 1.025]         | 1.002 [0.978, 1.019]         |
| nested arrays       | decode | 1.005 [1.001, 1.037] | 0.989 [0.953, 1.037]         | 0.999 [0.985, 1.008]         | 0.995 [0.986, 1.010]         |
| sequences           | encode | 1.009 [0.998, 1.013] | 0.991 [0.984, 0.997]         | 1.034 [0.919, 1.075]         | 1.018 [0.890, 1.038]         |
| sequences           | decode | 0.999 [0.934, 1.011] | 0.974 [0.960, 0.999]         | 0.959 [0.947, 0.981], slower | 0.954 [0.941, 0.963], slower |
| set                 | encode | 1.004 [1.001, 1.020] | 1.006 [0.983, 1.023]         | 1.001 [0.974, 1.026]         | 1.004 [0.984, 1.031]         |
| set                 | decode | 0.950 [0.947, 0.973] | 0.980 [0.969, 0.986], slower | 0.955 [0.888, 0.979], slower | 0.956 [0.925, 0.987]         |
| tuples with a rest  | encode | 0.990 [0.979, 1.027] | 1.000 [0.979, 1.011]         | 1.000 [0.972, 1.077]         | 0.974 [0.945, 0.993]         |
| tuples with a rest  | decode | 0.992 [0.989, 0.999] | 0.975 [0.955, 0.988], slower | 0.982 [0.979, 0.991], slower | 0.982 [0.972, 0.989]         |

The instance references' encode, the cell that decided the earlier paper, is
0.946× native in Studio and 0.896× on the command line. The top of each
interval, 0.970× and 0.959×, is above the bottom of its floor, 0.960× and
0.954×, so by the reading it moved in neither. It did with the strict flag off,
at 0.889×.

The folded loops take 240 bytes, 0.4%, off the bytecode of the surge modules at
Luau 0.751, 63,600 to 63,360, on five modules, and 235 bytes at Lune 0.10.5
(`bytecode.tsv`). The round-trip suite passes on that build under Lune.

### Index loops

Encode, the only half the change reaches:

| Row                 | Studio, interpreted          | Studio, native               | Command line, native         |
| ------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| instance references | 0.955 [0.951, 0.968], slower | 1.011 [0.967, 1.029]         | 0.932 [0.907, 0.969]         |
| guarded union       | 0.975 [0.971, 0.986]         | 0.960 [0.948, 0.994]         | 0.981 [0.962, 0.985]         |
| tagged union        | 0.980 [0.977, 0.986]         | 0.962 [0.952, 0.970]         | 0.951 [0.935, 0.970]         |
| sparse updates      | 0.963 [0.957, 0.973], slower | 1.000 [0.988, 1.029]         | 0.955 [0.944, 0.968]         |
| nested arrays       | 0.956 [0.939, 0.964], slower | 0.987 [0.973, 0.998]         | 1.050 [1.033, 1.157]         |
| sequences           | 0.955 [0.924, 1.017]         | 0.969 [0.949, 0.987]         | 1.003 [0.904, 1.078]         |
| tuples with a rest  | 0.990 [0.979, 1.008]         | 0.976 [0.958, 0.994]         | 0.993 [0.973, 1.020]         |
| large array         | 0.849 [0.848, 0.854], slower | 0.821 [0.814, 0.832], slower | 0.810 [0.803, 0.823], slower |
| Blink: Booleans     | 0.916 [0.909, 0.927], slower | 0.842 [0.818, 0.871], slower | 0.933 [0.827, 0.965]         |
| Blink: Entities     | 0.937 [0.934, 0.952], slower | 0.942 [0.923, 0.953], slower | 0.948 [0.895, 0.970]         |
| string-heavy        | 0.953 [0.928, 0.955], slower | 0.980 [0.955, 0.987]         | 0.947 [0.933, 0.975]         |
| enum-heavy          | 0.895 [0.873, 0.897], slower | 0.916 [0.901, 0.923], slower | 0.855 [0.827, 0.865], slower |
| leaderboard         | 0.970 [0.809, 0.974], slower | 0.992 [0.979, 0.998]         | 0.964 [0.938, 1.203]         |

No cell moved faster. Bytecode is 8 bytes larger in all at Luau 0.751 and 1 byte
at Lune 0.10.5. The round-trip suite fails on this build under Lune, in four
cases that pass an array with an `__iter` metamethod, which an index loop does
not call: `iteratesAnArrayOfArraysOnce…`, `iteratesAnArrayOfObjectsOnce…`,
`iteratesAnArrayOfUnionsOnce…` and `runsAnotherSerializerInsideAnIterator`.

### How far the budget can rise

The largest flat object that compiled and the smallest that did not, with the
locals the emitter counted in the function in parentheses. Studio and
`luau-compile` 0.751 agree on all 780 modules (`wide-limits.tsv`):

| Function | Kind | Lune 0.10.5, compiled | Lune 0.10.5, failed | Studio 0.751, compiled | Studio 0.751, failed |
| -------- | ---- | --------------------- | ------------------- | ---------------------- | -------------------- |
| write    | str  | 98 (296)              | 100 (302)           | 200 (602)              | none                 |
| write    | chk  | 98 (296)              | 100 (302)           | 160 (482)              | none                 |
| write    | arr  | 48 (290)              | 50 (302)            | 120 (722)              | none                 |
| write    | opt  | 90 (436)              | 92 (446)            | 160 (786)              | none                 |
| write    | vec  | 195 (392)             | 200 (402)           | 260 (522)              | none                 |
| write    | mix  | 130 (317)             | 135 (328)           | 300 (737)              | none                 |
| read     | str  | 66 (200)              | 68 (206)            | 98 (296)               | 100 (302)            |
| read     | chk  | 64 (195)              | 66 (201)            | 96 (291)               | 98 (297)             |
| read     | arr  | 38 (230)              | 40 (242)            | 120 (722)              | none                 |
| read     | opt  | 64 (386)              | 66 (398)            | 160 (962)              | none                 |
| read     | vec  | 260 (262)             | none                | 260 (262)              | none                 |
| read     | mix  | 125 (295)             | 130 (307)           | 175 (412)              | 180 (424)            |
| both     | num  | 800 (802)             | none                | 800 (802)              | none                 |

"None" means that no size tried failed, and the largest tried is in the column
before it. The lowest count that failed is 201 on Lune and 297 in Studio. Every
failure was "Out of local registers when trying to allocate …: exceeded limit
200". No wide object reached the limit of 255 registers.

The written modules, the same in number on each runner but where two are given
(`synthetic-limits.tsv`):

| Module                                       | Lune 0.10.5          | Studio 0.751         |
| -------------------------------------------- | -------------------- | -------------------- |
| locals all used at the end                   | 198 compile, 199 not | 198 compile, 199 not |
| locals each used once, in the next statement | 150 compile, 199 not | 3,000 compile        |
| locals that hold a number                    | 3,000 compile        | 3,000 compile        |
| arguments of one call                        | 251 compile, 252 not | 251 compile, 252 not |
| 190 live locals and a call of `K` arguments  | 60 compile, 70 not   | 60 compile, 70 not   |

The function in each takes two parameters, which count. The last two rows failed
with "Out of registers …: exceeded limit 255", so that limit still holds.

### What a flat read is worth

| Object    | Half   | Studio, interpreted          | Studio, native               | Command line, native         |
| --------- | ------ | ---------------------------- | ---------------------------- | ---------------------------- |
| `num_150` | encode | 1.009 [0.993, 1.020]         | 1.027 [1.016, 1.040]         | 1.002 [0.973, 1.008]         |
| `num_150` | decode | 1.006 [1.001, 1.012]         | 1.023 [0.994, 1.044]         | 1.009 [0.984, 1.022]         |
| `str_50`  | encode | 1.001 [0.989, 1.020]         | 1.003 [0.990, 1.021]         | 0.984 [0.972, 0.997]         |
| `str_50`  | decode | 0.950 [0.940, 0.959]         | 0.939 [0.930, 0.949], slower | 0.925 [0.914, 0.941], slower |
| `vec_80`  | encode | 1.000 [0.999, 1.032]         | 1.041 [1.016, 1.060]         | 0.981 [0.950, 1.039]         |
| `vec_80`  | decode | 1.029 [1.019, 1.062]         | 0.996 [0.977, 1.024]         | 0.992 [0.983, 1.010]         |
| `mix_60`  | encode | 1.003 [1.000, 1.003]         | 0.987 [0.970, 1.000]         | 0.993 [0.967, 1.003]         |
| `mix_60`  | decode | 0.989 [0.975, 0.990]         | 1.001 [0.984, 1.006]         | 1.006 [0.979, 1.013]         |
| `opt_28`  | encode | 0.984 [0.981, 1.007]         | 0.999 [0.992, 1.017]         | 1.000 [0.906, 1.005]         |
| `opt_28`  | decode | 1.064 [1.047, 1.066], faster | 1.256 [1.238, 1.278], faster | 1.250 [1.213, 1.263], faster |
| `arr_22`  | encode | 1.008 [0.998, 1.022]         | 0.990 [0.974, 1.013]         | 0.995 [0.973, 1.021]         |
| `arr_22`  | decode | 1.034 [1.026, 1.047]         | 1.131 [1.109, 1.142], faster | 1.190 [1.181, 1.205], faster |
| `num_400` | encode | 1.006 [0.991, 1.026]         | 1.024 [0.993, 1.037]         | 0.999 [0.988, 1.016]         |
| `num_400` | decode | 1.006 [0.983, 1.024]         | 1.003 [0.996, 1.026]         | 1.000 [0.994, 1.010]         |
| `str_64`  | encode | 1.001 [0.986, 1.004]         | 1.006 [0.997, 1.037]         | 0.996 [0.981, 1.009]         |
| `str_64`  | decode | 0.938 [0.936, 0.965]         | 0.930 [0.914, 0.938], slower | 0.925 [0.919, 0.930], slower |
| `vec_150` | encode | 1.019 [1.013, 1.020]         | 1.021 [0.988, 1.043]         | 1.005 [0.968, 1.020]         |
| `vec_150` | decode | 0.973 [0.929, 1.059]         | 1.031 [0.991, 1.048]         | 0.993 [0.972, 1.014]         |
| `mix_120` | encode | 0.982 [0.971, 0.991]         | 0.990 [0.982, 1.005]         | 1.017 [0.994, 1.030]         |
| `mix_120` | decode | 0.975 [0.974, 0.981]         | 0.987 [0.980, 1.008]         | 1.001 [0.976, 1.022]         |
| `opt_60`  | encode | 1.002 [0.984, 1.002]         | 1.002 [0.983, 1.013]         | 1.011 [1.004, 1.012]         |
| `opt_60`  | decode | 1.005 [1.001, 1.016]         | 1.056 [1.039, 1.075], faster | 0.957 [0.936, 0.964], slower |
| `arr_36`  | encode | 1.016 [0.970, 1.065]         | 1.001 [0.984, 1.037]         | 1.000 [0.996, 1.024]         |
| `arr_36`  | decode | 1.035 [1.030, 1.075]         | 1.028 [1.010, 1.039]         | 1.034 [1.017, 1.044], faster |

Bytecode at Luau 0.751, `-O2 -g1`, with blocks and flat (`wide-bytecode.tsv`,
which has Lune's figures too):

| Object    | Blocks | Flat   | Difference |
| --------- | ------ | ------ | ---------- |
| `num_150` | 16,467 | 16,462 | −5         |
| `num_400` | 44,018 | 44,013 | −5         |
| `str_50`  | 24,079 | 23,947 | −132       |
| `str_64`  | 30,796 | 30,636 | −160       |
| `vec_80`  | 26,216 | 26,216 | 0          |
| `vec_150` | 48,961 | 48,956 | −5         |
| `mix_60`  | 21,278 | 21,267 | −11        |
| `mix_120` | 42,193 | 42,175 | −18        |
| `opt_28`  | 19,185 | 19,145 | −40        |
| `opt_60`  | 40,949 | 40,789 | −160       |
| `arr_22`  | 13,795 | 13,841 | +46        |
| `arr_36`  | 22,547 | 22,589 | +42        |

### The other sets

Studio's first native set is unresolved by its own rule in three halves: both of
the rows and the wide decode. As leads, its band moved eight cells, each the
same way as the second set where that one moved it: index loops slower on the
large array (0.819× [0.817, 0.827]), `Blink: Booleans` (0.854× [0.836, 0.867]),
`Blink: Entities` (0.958× [0.945, 0.970]), the enum row (0.920× [0.907, 0.923])
and the tagged union (0.958× [0.950, 0.966]), and flat reads faster on `opt_28`
(1.243× [1.225, 1.275]), `arr_22` (1.117× [1.093, 1.127]) and `opt_60` (1.067×
[1.062, 1.067]). It moved no folded cell.

The first command-line set moved one cell, the flat `opt_28` decode, at 1.228×
[1.217, 1.307]. The Lune set's two copies differed by up to 0.619× and 1.489×,
and it moved the same cell alone, at 1.399× [1.305, 1.465]. All are in
`trials.tsv`.

## Discussion

- **Folded loops.** Under native code the change is slower wherever it moved a
  cell, in both sets. Sparse updates, the set and the tuples with a rest decode
  slower in both, the guarded union only in Studio, and the instance references,
  the tagged union and the sequences only on the command line. Merged buffer
  checks do not pay for it: `luau-compile` 0.751 gives each of the eight rows as
  many length checks with its loops folded as without (`buffer-checks.tsv`).
  Interpreted, the form makes no difference that three processes can show. Why
  it is slower in native code is still not established.
- **Index loops.** The large array and the enum row are slower in all three
  sets, and the two Blink rows in both of Studio's. The enum row's 0.855× on the
  command line is of tables standing in for enum items; with the real ones
  Studio reads 0.916×.
- **Against the earlier papers.** The instance references' encode was 0.910× and
  0.887× in October and is 0.946× here, and in September the large array was
  0.887× and `Blink: Entities` 0.943×, against 0.821× and 0.942×. Studio's
  version, Luau's and the computer all changed between, so how much each is
  worth is not known.
- **The budget.** A write needs few locals live at once, and none tried failed
  in Studio. A read of strings holds a position or a length and a value for each
  property until the constructor, so it still ends at 198 live locals, near 100
  strings. The emitter's count says little about that: it counts a local to the
  end of the function, and it counts the positions the later pass folds away, so
  `num_800` counts 802 and declares almost none.
- **A flat read** under native code is slower on both objects of strings and
  faster on the smaller ones of optionals and of arrays, in both sets, and level
  on numbers, vectors and the mix. The two disagree on the larger object of
  optionals: Studio reads it faster, at 1.056× [1.039, 1.075], and the command
  line slower, at 0.957× [0.936, 0.964], each outside its floor. Why was not
  established, and two sizes were tried for each kind. No encode moved, and
  Studio's floor there, 8.9%, hides any smaller change.
- The two native sets agree on direction in every other cell that both moved.
  Their intervals do not overlap in 8 of the 53 cells, so the size of an effect
  on the command line is not its size in Studio. Studio has 663 Luau flags that
  build does not know, its own `Vector3`, instances and enums, and another
  allocator around the same Luau.
- Studio's native sets ran with a flag that Roblox has off. They show this Luau
  with native code on. What a live server or a player's client runs was not
  measured.
- On the command line the instance references carry less weight than the other
  rows, because their blobs are stand-ins. Storing a blob is one table write of
  a userdata in both, and what the probe changes is the cursor beside it.
- Native code generation is off by Roblox's own decision. On 2026-12-08 an
  account whose title on the developer forum is Roblox Staff answered a report
  about live servers and Studio: it "has been disabled" for issues that need a
  fix. On 2026-12-12 the same account gave the release of January 5 as the
  estimate ([topic
  5023237](https://devforum.roblox.com/t/native-code-gen-disabled/5023237)).
- The floors of the rows' native encode, 4.0% in Studio and 4.6% on the command
  line, hide a smaller change there. Five of the index loops' medians on the
  command line, 0.932× to 0.951×, are below its floor with an interval that
  reaches into it.
- Studio's limits are of edit mode. A live server or client may run other flags,
  and that was not tried.
- One computer, an Intel Core Ultra 9 290HX Plus. An ARM device compiles other
  native code.

## Conclusion

Folding the cursor into loop bodies made no row faster on Studio 0.751,
interpreted or native, and slowed four decodes there under native code and six
on the command line. Writing arrays by index made none faster either, and slowed
nine of thirteen encodes interpreted, four native in Studio and two on the
command line. The limit of 200 locals now counts only live ones: Studio compiled
every wide object the emitter counted at 296 or fewer without blocks, and Lune
0.10.5 every one at 200 or fewer. What one constructor then does for a wide read
depends on its properties: native in Studio, 1.256× [1.238, 1.278] at best, on
optionals, and 0.930× [0.914, 0.938] at worst, on strings.

## Data

All in [data/loops-and-locals-again/](data/loops-and-locals-again/):

- `trials.tsv`: every trial of every set, in calls a second. `node analyze.cjs`
  prints the figures of the sets it is given: `studio`, `studio-native-first`
  and `studio-native-second` for Studio, `native-first` and `native-second` for
  the command line, each with a `-strict-off` set beside it, and `lune`.
- `studio-native-launches.tsv`: each start of the copied Studio, its log's name
  and what the log says of the flags.
- `launch-flag-check.tsv`: the kernels under each form of the launch argument.
- `native-check.tsv`, `studio-flags.tsv` and `luau-flags.tsv`: the kernels, and
  the flags Studio and `luau.exe` ran with. `checks.tsv`: the bytes and round
  trips of the first process of each set, and the round-trip suite in Studio.
- `wide-limits.tsv`, `synthetic-limits.tsv`, `bytecode.tsv`, `wide-bytecode.tsv`
  and `buffer-checks.tsv`, the length checks and instructions in each codec's
  native code.
- `readings.txt`: the readings as they were written before each set.
- `probe-builds.cjs`, `wide-shapes.cjs`, `runner.luau`, `limits-runner.luau`,
  `luau-bundle.cjs` and `luau-stand-ins.luau`: what built and ran the probes.
  They name paths of the folder they ran in, so they show the steps and do not
  run from here.
- `luau.exe` and `luau-compile.exe` are from the `luau-windows.zip` of Luau's
  [0.751 release](https://github.com/luau-lang/luau/releases/tag/0.751), SHA-256
  `07381c4c45006cbf4e26082729163ad89a7dea41430430c5dbb1322ab99e1752`.
