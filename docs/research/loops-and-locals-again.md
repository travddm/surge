# Loop bodies, index loops and the locals budget, measured again

2026-12-22 and 2026-12-27 · `2cab752` · Roblox Studio 0.751.0.7511598 and
0.751.0.7511605 · Luau 0.751 (`luau.exe` and `luau-compile.exe`) · Lune 0.10.5

## Abstract

Three choices in surge's generated code were measured again after Luau changed
how it checks buffer accesses and counts locals: in Studio 0.751 with native
code turned on by a local flag, on the command line with Luau 0.751's native
code, and in Studio interpreted, as it runs by default. Native in Studio,
folding the cursor inside loop bodies made no row faster and slowed four of
eight decodes, to between 0.955× and 0.980×, two of them by a verdict that some
one of the sixteen processes decides; the command line slowed six decodes and
made one encode faster, at 1.051×. Writing arrays by index made no row faster
and slowed four of thirteen encodes native in Studio, the large array to 0.821×,
six on the command line and nine interpreted, in a set too coarse to resolve the
folded decodes or the wide objects. Without the locals budget, Studio 0.751
compiled every wide object the emitter counted at 296 locals or fewer, against
200 on Lune 0.10.5. One table constructor then read some wide objects faster and
others slower, from 1.256× to 0.930× native in Studio and from 1.490× to 0.907×
on the command line.

## Background

Two of the choices rest on earlier timings of native code, on a 12th Gen Intel
Core i9-12900KF. The figures here are the ones those papers adjusted for the
drift of their controls.

- **Loop bodies.** The pass that writes a reservation at the cursor's known
  value leaves a loop's body as the emitter wrote it (Transformer 5.30 in
  [specs/transformer.md](../specs/transformer.md)). Folded there too, the
  instance references' encode measured 0.910× and 0.887×, on Roblox
  0.742.0.7421053 ([cursor-known-values.md](cursor-known-values.md)).
- **Index loops.** An array is written with a generic `for`. A numeric `for`
  that reads each element at its index measured 0.887× on the large array and
  0.936× on `Blink: Entities`, on Roblox 0.740.19.7400931
  ([per-element-encode.md](per-element-encode.md)).
- **The locals budget.** Past 120 locals in a function, the emitter wraps an
  object's properties in blocks of at most 32, and the read builds the object by
  assignment rather than with one table constructor (Transformer 5.8). No timing
  stands behind it. The comment in
  [constants.ts](../../packages/rbxts-transformer-surge/src/emit/constants.ts)
  gives the limit it keeps clear of, 200 locals in a function, each counted to
  the end of its scope, as confirmed by compiling under Lune.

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
here to those same bytes, by a comparison made on 2026-12-27 that no data file
holds: what it changed since is the code of a `CFrame`.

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
each catalog row, and the size tier printed the same output for the three
catalog builds. The flat codecs wrote the same bytes as the ones with blocks.
Every value read back equal to its round trip. The round-trip suite ran in
Studio too, once interpreted and once native: 223 of its 224 cases passed both
times. The one that failed both times is of a quantized rotation, 0.00023 off
where it allows 0.0001, and no `CFrame` was timed (`checks.tsv`).

**Timings.** One process loads every build, and the reference twice, as two
copies of the same files. The columns of a row take one trial in turn, and the
first column moves by one each round, so a drift within the process reaches all
of them. This is not the speed tier's own protocol, which times one build in a
process. [runner.luau](data/loops-and-locals-again/runner.luau) is the runner. A
process gives a cell one ratio: the probe's median over the mean of the two
reference medians.

| Set                   | Ran on                                              | Date  | Processes             | Trials for each column |
| --------------------- | --------------------------------------------------- | ----- | --------------------- | ---------------------- |
| Studio, native        | Studio 0.751.0.7511605, `--task RunScript`, flag on | 12-27 | 16                    | 5 of at least 0.05 s   |
| Studio, native, first | the same                                            | 12-27 | 3                     | 9 of at least 0.1 s    |
| Studio, interpreted   | Studio 0.751.0.7511598, edit mode, a plugin         | 12-22 | 3                     | 9 of at least 0.1 s    |
| Command line          | `luau.exe` 0.751 with `--codegen`, `-O2 -g1`        | 12-27 | 16, and 16 strict off | 5 of at least 0.04 s   |
| Command line, second  | the same                                            | 12-22 | 16, and 16 strict off | 5 of at least 0.04 s   |
| Command line, first   | the same                                            | 12-22 | 5, and 3 strict off   | 9 of at least 0.05 s   |
| Lune                  | Lune 0.10.5, which compiled each module native      | 12-22 | 3                     | 5 of at least 0.04 s   |

Each set ran through a queue that ran no other heavy job beside it, on one and
the same computer, an Intel Core Ultra 9 290HX Plus with 24 threads. The CPU
load was not sampled. The earlier papers' figures are from another computer, so
a difference from one of them can be the processor's as well as Luau's.

**Whether native code ran.** Each process also timed two small kernels, one of
arithmetic and one of buffer writes and reads, in a module with `--!native` and
in one without.

**Native code in Studio.** Studio 0.751 has `FFlagLuauCodegen` off. The native
sets ran in a copy of Studio's folder with `{"FFlagLuauCodegen": "True"}` in
`ClientSettings/ClientAppSettings.json` beside the copied executable; the
installed Studio was not changed. A process counted when its log said that it
had downloaded its flags and read the local file, and its native kernels ran at
least 1.5 times as fast as its plain ones. All 19 did, on their first start
(`studio-native-launches.tsv`). In earlier starts on this computer, outside this
paper's data, a log that read `localFileCache` in place of the download named no
local file.

**What the command line lacks.** `luau.exe` has no Roblox API. A `Vector3` is
Luau's own vector, which `Vector3` is in Roblox, but the instance references'
blobs are plain userdata, the enum items are tables, and the sequences are
tables of keypoints
([luau-stand-ins.luau](data/loops-and-locals-again/luau-stand-ins.luau)). The
rows that hold none of these (the large array, the two Blink rows, strings, the
guarded union, nested arrays, sets and tuples) run the generated code as it is
but for its imports. In the tagged union, the sparse updates and the wide `vec`
and `mix` objects, `Vector3.new` was rewritten to `vector.create` as well.

**Flags.** Studio's values are those in its `StudioAppSettings.json` at each
run, the same for both versions: `FFlagLuauCodegen` False, which the local file
turned on for the native sets, `FFlagLuauCodegenBufferRangeMerge4` True, and
True for the two whose names start with `FFlagLuauCompileReuse`. `luau.exe`
knows 36 of the 699 Luau flags in that file, and ran with each at Studio's value
(`luau-flags.tsv`). The flag that turns the merging of buffer checks on is not
among them, so merging could not be turned off. One that is,
`LuauCodegenBufferMergeStrict`, changed the native code of 19 of the 212
generated modules (`strict-flag-modules.tsv`), so each command-line set has a
strict-off set beside it. The one of three processes timed every column, and
those of sixteen the eight rows of the folded loops, by index too where the row
has that column. Six of the 19 modules are the wide `mix_60` and `mix_120`,
which the sets of sixteen did not time with the flag off, so the three verdicts
on them below have no strict-off set of sixteen beside them.

**Controls.** The second copy of the reference, and the columns no probe
touches: fbs, flamework2, Blink and the hand-written codec in Studio, flamework2
and the hand-written codec on the command line, and fbs and serio on the wide
objects in Studio.

**Reading.** Written in [readings.txt](data/loops-and-locals-again/readings.txt)
before each set but Lune's, which has no reading there and is read by the first
rule. By that rule, a cell moved when every process's ratio is outside the band
of the second copy over the first, over all cells of its half.

The first command-line set resolved almost nothing by it: the two copies
differed by 0.587× to 1.329× on the rows' encode and by 0.766× to 1.453× on the
wide one, an offset that held for a whole process and changed with the next.
Sets of sixteen processes are read by a rule written after that. Their interval
is the 4th to the 13th of a cell's 16 ratios, which holds the median with 97.9%
confidence, and a cell moved when its whole interval is outside the floor: 1
plus or minus the largest distance from 1 that any cell's median of the second
copy over the first reached in that half.

Studio's native sets went the same way. The first was read by the band, under
the condition that a half counts only if its band stays within 0.95 to 1.05, and
three of the four did not. The second was run for that reason, under the
interval rule and the condition that no process be added after.

The command line was recorded a third time because the second set broke a rule:
a process whose median control is off by more than 10% is rerun, and one, at
1.147×, was not. That was found after the ratios were read. Two replacements on
2026-12-27 read 1.251× and 1.252×, so neither met the rule, and the whole set
was run again, its reading written first, as the last one whatever it showed. It
is the command line's column below, and no set is pooled with another.

**Limits.** Each of the 390 wide objects, 10 to 800 properties, was compiled as
two modules: one with a flat `serialize`, one with a flat `deserialize`. A set
of small written modules tested each rule on its own. Studio 0.751.0.7511598
required each module, and Lune and `luau-compile` compiled it, at optimization
level 2.

## Results

### Native code

| Ran on              | Arithmetic, native | Arithmetic, not | Buffers, native | Buffers, not |
| ------------------- | ------------------ | --------------- | --------------- | ------------ |
| Studio, native      | 2.80–2.85 µs       | 5.62–5.71 µs    | 3.97–4.05 µs    | 9.83–10.6 µs |
| Studio, interpreted | 5.69–5.84 µs       | 5.69–5.91 µs    | 10.2–10.8 µs    | 10.1–10.7 µs |
| `luau.exe`          | 2.74–2.80 µs       | 5.89–6.69 µs    | 3.90–4.14 µs    | 12.3–14.4 µs |

Without the local flag, `--!native` made no difference in Studio, and every
ratio of the interpreted set is of interpreted code. With it, the native kernels
ran 2.0 and 2.4 to 2.6 times as fast. With `--codegen`, `luau.exe` compiles both
modules to native code, so its figures without it are from one process of
2026-12-22 run without that option, and its native ones are of the set of
2026-12-27 with the strict flag on. Each is the lowest and highest reading, from
`native-check.tsv`; for Studio's native set, of the last reading in each
process, since the first is of a cold kernel.

The same flag on Studio's command line did nothing. Its launch parser knows an
undocumented `flags` argument, and four forms of it were tried on
0.751.0.7511598: the pair itself, a JSON object, the path of a JSON file, and
the pair beside `--skipHttpFFlags`. Studio started with each and ran
interpreted. In the last of three readings the `--!native` arithmetic took 5.81
to 5.86 µs and the plain 5.72 to 5.92 µs (`launch-flag-check.tsv`).

### The two copies and the controls

| Set                      | Encode, rows   | Decode, rows   | Encode, wide   | Decode, wide   | Controls, quartiles |
| ------------------------ | -------------- | -------------- | -------------- | -------------- | ------------------- |
| Studio, native           | [0.960, 1.040] | [0.989, 1.011] | [0.911, 1.089] | [0.981, 1.019] | [0.987, 1.011]      |
| Studio, native, first    | [0.980, 1.066] | [0.966, 1.074] | [0.977, 1.045] | [0.925, 1.041] | [0.996, 1.002]      |
| Studio, interpreted      | [0.982, 1.031] | [0.947, 1.114] | [0.978, 1.056] | [0.947, 1.031] | [0.990, 1.004]      |
| Command line             | [0.961, 1.039] | [0.994, 1.006] | [0.984, 1.016] | [0.993, 1.007] | [0.994, 1.005]      |
| Command line, strict off | [0.958, 1.042] | [0.990, 1.010] |                |                | [0.996, 1.004]      |

The figures of the two sets of three processes are the band of the two copies,
and the others the floor. The controls are each control cell's rate over its
median across the processes, 110 cells in Studio, 29 on the command line and 22
with the strict flag off. The median control of each interpreted process was
0.984×, 1.000× and 1.002×. Of the sixteen native ones in Studio, fifteen read
0.995× to 1.005× and one 0.909×, which is within the rule and kept. On the
command line all 32 read 0.989× to 1.005×, and none was rerun. The floor of
Studio's wide encodes is set by one object, `arr_36`, whose copies differ by
1.089×. From `trials.tsv`, as every timing below.

The condition of 0.95 to 1.05 came after the interpreted set. By it, that set
too resolves one half of four, the rows' encode. It can show that an index loop
is slower, and it cannot show that a folded decode or a flat read is level.

### Folded loops

Each figure is the median, and the range over three processes in the interpreted
set or the interval of the median in the native ones. "Strict off" is the
command line with `LuauCodegenBufferMergeStrict` off.

| Row                 | Half   | Studio, interpreted  | Studio, native               | Command line                 | Command line, strict off     |
| ------------------- | ------ | -------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| instance references | encode | 0.996 [0.995, 1.030] | 0.946 [0.933, 0.970]         | 0.967 [0.953, 0.978]         | 0.966 [0.952, 0.975]         |
| instance references | decode | 0.995 [0.992, 1.048] | 0.974 [0.916, 1.028]         | 1.006 [1.000, 1.009]         | 1.004 [1.001, 1.008]         |
| guarded union       | encode | 0.999 [0.995, 1.009] | 0.987 [0.976, 1.007]         | 1.011 [1.007, 1.015]         | 1.013 [1.008, 1.018]         |
| guarded union       | decode | 0.996 [0.993, 1.039] | 0.955 [0.945, 0.974], slower | 0.937 [0.936, 0.940], slower | 0.940 [0.936, 0.942], slower |
| tagged union        | encode | 1.013 [1.007, 1.016] | 0.993 [0.978, 1.001]         | 0.991 [0.987, 0.996]         | 0.989 [0.975, 0.999]         |
| tagged union        | decode | 0.998 [0.894, 1.073] | 0.981 [0.934, 1.029]         | 0.990 [0.987, 0.993], slower | 0.992 [0.986, 0.998]         |
| sparse updates      | encode | 1.001 [0.993, 1.010] | 0.991 [0.976, 0.996]         | 0.984 [0.981, 0.990]         | 0.987 [0.982, 0.998]         |
| sparse updates      | decode | 0.982 [0.963, 0.995] | 0.963 [0.924, 0.982], slower | 0.943 [0.941, 0.948], slower | 0.949 [0.948, 0.956], slower |
| nested arrays       | encode | 1.030 [1.016, 1.035] | 0.994 [0.984, 1.018]         | 1.008 [1.005, 1.011]         | 1.010 [1.005, 1.014]         |
| nested arrays       | decode | 1.005 [1.001, 1.037] | 0.989 [0.953, 1.037]         | 0.995 [0.992, 0.997]         | 0.995 [0.993, 0.998]         |
| sequences           | encode | 1.009 [0.998, 1.013] | 0.991 [0.984, 0.997]         | 1.051 [1.043, 1.066], faster | 1.051 [1.035, 1.065]         |
| sequences           | decode | 0.999 [0.934, 1.011] | 0.974 [0.960, 0.999]         | 0.986 [0.983, 0.989], slower | 0.987 [0.984, 0.991]         |
| set                 | encode | 1.004 [1.001, 1.020] | 1.006 [0.983, 1.023]         | 1.002 [0.999, 1.022]         | 1.000 [0.998, 1.002]         |
| set                 | decode | 0.950 [0.947, 0.973] | 0.980 [0.969, 0.986], slower | 0.963 [0.959, 0.967], slower | 0.965 [0.960, 0.974], slower |
| tuples with a rest  | encode | 0.990 [0.979, 1.027] | 1.000 [0.979, 1.011]         | 1.011 [1.005, 1.018]         | 1.011 [0.999, 1.021]         |
| tuples with a rest  | decode | 0.992 [0.989, 0.999] | 0.975 [0.955, 0.988], slower | 0.971 [0.969, 0.975], slower | 0.972 [0.968, 0.976], slower |

The instance references' encode, the cell that decided the earlier paper, is
0.946× native in Studio and 0.967× on the command line. Its interval reaches
into the floor in both, so by the reading it moved in neither.

One cell is faster, the sequences' encode on the command line. It is also the
row whose two copies of the same code differ most there, by 1.039× and the same
way in 15 of 16 processes, so it sets the floor that it passes. Studio reads it
at 0.991×, not moved, and with the strict flag off it does not pass the floor.

The folded loops take 240 bytes, 0.4%, off the bytecode of the surge modules at
Luau 0.751, 63,600 to 63,360, on five modules, and 235 bytes at Lune 0.10.5
(`bytecode.tsv`). The round-trip suite passes on that build under Lune (`checks.tsv`).

### Index loops

Encode, the only half the change reaches:

| Row                 | Studio, interpreted          | Studio, native               | Command line                 |
| ------------------- | ---------------------------- | ---------------------------- | ---------------------------- |
| instance references | 0.955 [0.951, 0.968], slower | 1.011 [0.967, 1.029]         | 1.013 [1.004, 1.029]         |
| guarded union       | 0.975 [0.971, 0.986]         | 0.960 [0.948, 0.994]         | 0.945 [0.940, 0.949], slower |
| tagged union        | 0.980 [0.977, 0.986]         | 0.962 [0.952, 0.970]         | 0.944 [0.931, 0.953], slower |
| sparse updates      | 0.963 [0.957, 0.973], slower | 1.000 [0.988, 1.029]         | 0.990 [0.987, 1.001]         |
| nested arrays       | 0.956 [0.939, 0.964], slower | 0.987 [0.973, 0.998]         | 0.993 [0.987, 0.998]         |
| sequences           | 0.955 [0.924, 1.017]         | 0.969 [0.949, 0.987]         | 1.039 [1.011, 1.052]         |
| tuples with a rest  | 0.990 [0.979, 1.008]         | 0.976 [0.958, 0.994]         | 0.978 [0.970, 0.990]         |
| large array         | 0.849 [0.848, 0.854], slower | 0.821 [0.814, 0.832], slower | 0.804 [0.801, 0.807], slower |
| Blink: Booleans     | 0.916 [0.909, 0.927], slower | 0.842 [0.818, 0.871], slower | 0.814 [0.809, 0.820], slower |
| Blink: Entities     | 0.937 [0.934, 0.952], slower | 0.942 [0.923, 0.953], slower | 0.937 [0.927, 0.951], slower |
| string-heavy        | 0.953 [0.928, 0.955], slower | 0.980 [0.955, 0.987]         | 0.974 [0.965, 0.999]         |
| enum-heavy          | 0.895 [0.873, 0.897], slower | 0.916 [0.901, 0.923], slower | 0.881 [0.864, 0.898], slower |
| leaderboard         | 0.970 [0.809, 0.974], slower | 0.992 [0.979, 0.998]         | 0.994 [0.988, 0.998]         |

No cell moved faster. Bytecode is 8 bytes larger in all at Luau 0.751 and 1 byte
at Lune 0.10.5. The round-trip suite fails on this build under Lune, in four
cases that pass an array with an `__iter` metamethod, which an index loop does
not call (`checks.tsv`). With the strict flag off, the command line reads the
same two unions slower by index, at 0.946× [0.939, 0.954] and 0.939× [0.934,
0.948], and of the eight rows no other.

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
before it. The lowest count that failed is 201 on Lune and 297 in Studio. Lune
and `luau-compile` gave every failure as "Out of local registers when trying to
allocate …: exceeded limit 200", and never named the limit of 255 registers on a
wide object. Studio said only "Requested module experienced an error while
loading", so that its limit is the same one is inferred from its failing on the
same 108 modules as `luau-compile`.

The written modules, the same in number on each runner but where two are given
(`synthetic-limits.tsv`):

| Module                                       | Lune 0.10.5          | Studio 0.751         |
| -------------------------------------------- | -------------------- | -------------------- |
| locals all used at the end                   | 198 compile, 199 not | 198 compile, 199 not |
| locals each used once, in the next statement | 150 compile, 199 not | 3,000 compile        |
| locals that hold a number                    | 3,000 compile        | 3,000 compile        |
| arguments of one call                        | 251 compile, 252 not | 251 compile, 252 not |
| 190 live locals and a call of `K` arguments  | 60 compile, 70 not   | 60 compile, 70 not   |

The function in each takes two parameters, which count. Under Lune the last two
rows failed with "Out of registers …: exceeded limit 255". Studio named no limit
here either, and changed over at the same numbers.

### What a flat read is worth

| Object    | Half   | Studio, interpreted          | Studio, native               | Command line                 |
| --------- | ------ | ---------------------------- | ---------------------------- | ---------------------------- |
| `num_150` | encode | 1.009 [0.993, 1.020]         | 1.027 [1.016, 1.040]         | 0.997 [0.992, 1.008]         |
| `num_150` | decode | 1.006 [1.001, 1.012]         | 1.023 [0.994, 1.044]         | 1.004 [0.995, 1.012]         |
| `str_50`  | encode | 1.001 [0.989, 1.020]         | 1.003 [0.990, 1.021]         | 0.990 [0.985, 0.993]         |
| `str_50`  | decode | 0.950 [0.940, 0.959]         | 0.939 [0.930, 0.949], slower | 0.927 [0.924, 0.930], slower |
| `vec_80`  | encode | 1.000 [0.999, 1.032]         | 1.041 [1.016, 1.060]         | 0.997 [0.976, 1.028]         |
| `vec_80`  | decode | 1.029 [1.019, 1.062]         | 0.996 [0.977, 1.024]         | 1.002 [0.993, 1.011]         |
| `mix_60`  | encode | 1.003 [1.000, 1.003]         | 0.987 [0.970, 1.000]         | 0.981 [0.975, 0.984], slower |
| `mix_60`  | decode | 0.989 [0.975, 0.990]         | 1.001 [0.984, 1.006]         | 0.981 [0.978, 0.986], slower |
| `opt_28`  | encode | 0.984 [0.981, 1.007]         | 0.999 [0.992, 1.017]         | 0.999 [0.997, 1.003]         |
| `opt_28`  | decode | 1.064 [1.047, 1.066], faster | 1.256 [1.238, 1.278], faster | 1.490 [1.477, 1.522], faster |
| `arr_22`  | encode | 1.008 [0.998, 1.022]         | 0.990 [0.974, 1.013]         | 1.015 [1.009, 1.017]         |
| `arr_22`  | decode | 1.034 [1.026, 1.047]         | 1.131 [1.109, 1.142], faster | 1.208 [1.205, 1.214], faster |
| `num_400` | encode | 1.006 [0.991, 1.026]         | 1.024 [0.993, 1.037]         | 0.999 [0.994, 1.004]         |
| `num_400` | decode | 1.006 [0.983, 1.024]         | 1.003 [0.996, 1.026]         | 1.004 [1.000, 1.007]         |
| `str_64`  | encode | 1.001 [0.986, 1.004]         | 1.006 [0.997, 1.037]         | 0.986 [0.978, 0.995]         |
| `str_64`  | decode | 0.938 [0.936, 0.965]         | 0.930 [0.914, 0.938], slower | 0.907 [0.903, 0.910], slower |
| `vec_150` | encode | 1.019 [1.013, 1.020]         | 1.021 [0.988, 1.043]         | 1.012 [0.995, 1.028]         |
| `vec_150` | decode | 0.973 [0.929, 1.059]         | 1.031 [0.991, 1.048]         | 1.002 [0.982, 1.014]         |
| `mix_120` | encode | 0.982 [0.971, 0.991]         | 0.990 [0.982, 1.005]         | 1.029 [1.005, 1.042]         |
| `mix_120` | decode | 0.975 [0.974, 0.981]         | 0.987 [0.980, 1.008]         | 0.975 [0.972, 0.979], slower |
| `opt_60`  | encode | 1.002 [0.984, 1.002]         | 1.002 [0.983, 1.013]         | 0.992 [0.990, 0.994]         |
| `opt_60`  | decode | 1.005 [1.001, 1.016]         | 1.056 [1.039, 1.075], faster | 1.067 [1.059, 1.070], faster |
| `arr_36`  | encode | 1.016 [0.970, 1.065]         | 1.001 [0.984, 1.037]         | 0.986 [0.984, 0.989]         |
| `arr_36`  | decode | 1.035 [1.030, 1.075]         | 1.028 [1.010, 1.039]         | 1.029 [1.026, 1.031], faster |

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

### Verdicts that one process decides

Each process of the two sets of sixteen was left out in turn, and the other
fifteen read from the 4th to the 12th ratio with a floor of their own
(`leave-one-out.cjs`). This changes no verdict above.

- Studio, native: 11 of its 13 verdicts hold in all sixteen readings. The folded
  decode of the set loses its verdict in 7 of them, and that of the tuples with
  a rest in 10. Two cells that did not move would: the folded decode of the
  sequences slower in 4, and the flat `vec_150` decode faster in 1.
- Command line: 21 of its 22 hold in all sixteen. The flat `mix_60` encode loses
  its verdict in 8.

### The other sets

Studio's first native set is unresolved by its own rule in three halves: both of
the rows and the wide decode. As leads, its band moved eight cells: index loops
slower on the large array (0.819× [0.817, 0.827]), `Blink: Booleans` (0.854×
[0.836, 0.867]), `Blink: Entities` (0.958× [0.945, 0.970]), the enum row (0.920×
[0.907, 0.923]) and the tagged union (0.958× [0.950, 0.966]), and flat reads
faster on `opt_28` (1.243× [1.225, 1.275]), `arr_22` (1.117× [1.093, 1.127]) and
`opt_60` (1.067× [1.062, 1.067]). The second set moved each the same way but the
tagged union, which it did not move.

The second command-line set, with process 15 as recorded, moved fourteen cells:
six folded decodes slower (the instance references, tagged union, sparse
updates, sequences, set and tuples with a rest), two index loops slower (the
large array and the enum row), and the flat decodes of `opt_28`, `arr_22` and
`arr_36` faster and of `str_50`, `str_64` and `opt_60` slower. Ten verdicts
depend on that process:

- Left out, the instance references' encode becomes slower, folded and by index,
  the nested arrays' encode by index becomes faster, at 1.05× [1.04, 1.16], and
  the folded decode of the tuples with a rest is no longer slower.
- With either replacement in its place, the folded encode of the instance
  references becomes slower and their decode no longer is, the nested arrays by
  index become faster again, and four more index loops slower: the tagged union,
  sparse updates and the two Blink rows. With the second, the flat `arr_36`
  decode is no longer faster.

With the strict flag off that set moved six cells, all slower: the instance
references in both halves folded, at 0.889× [0.871, 0.913] on encode, and on
encode by index, the sparse updates and sequences decodes folded, and the tagged
union by index. The first command-line set moved one cell, the flat `opt_28`
decode, at 1.228× [1.217, 1.307], and its strict-off set that one and the flat
`arr_22` decode, at 1.514× [1.257, 1.680] and 1.175× [1.168, 1.213]. The Lune
set's two copies differed by 0.642× to 1.088× on the rows' encode and by 0.619×
to 1.489× on the wide one, and it moved `opt_28` alone, at 1.399× [1.305,
1.465].

## Discussion

- **Folded loops.** Native in Studio the change is slower wherever it moved a
  cell. The guarded union, sparse updates, the set and the tuples with a rest
  decode slower there and on the command line, with the strict flag on or off.
  The tagged union and the sequences do so only on the command line with it on.
  The one faster cell, the sequences' encode, is on the command line alone.
  Merged buffer checks do not pay for the slower ones: `luau-compile` 0.751
  gives each of the eight rows as many length checks with its loops folded as
  without (`buffer-checks.tsv`). Why the form is slower is not established.
- **Index loops.** The large array, the enum row and the two Blink rows are
  slower in all three sets. The enum row's 0.881× on the command line is of
  tables standing in for enum items; with the real ones Studio reads 0.916×.
- **`Blink: Booleans`** was left unread in the earlier paper, because its encode
  ran in one of two modes in each Studio run. Here the first copy of the
  reference, native in Studio, made 321k to 350k calls a second in 14 processes
  and 270k and 293k in two, and the verdict holds without any one of them. That
  a process times all its columns is no proof that they share a mode.
- **Against the earlier papers.** The instance references' encode was 0.910× and
  0.887× in October and is 0.946× here, and in September the large array was
  0.887× and `Blink: Entities` 0.936×, against 0.821× and 0.942×. Studio's
  version, Luau's and the computer all changed between, so how much each is
  worth is not known.
- **The budget.** A write needs few locals live at once, and none tried failed
  in Studio. A read of strings holds a position or a length and a value for each
  property until the constructor, so it still ends near 100 strings. The
  emitter's count says little about that: it counts a local to the end of the
  function, and it counts the positions the later pass folds away, so `num_800`
  counts 802 and declares almost none.
- **A flat read** under native code is slower on both objects of strings and
  faster on both of optionals and on the smaller one of arrays, in both sets,
  and level on numbers and vectors. The mix and the larger object of arrays
  moved on the command line only. Two sizes were tried for each kind. No encode
  moved in Studio, whose floor there, 8.9%, hides any smaller change.

Threats to these readings:

- **An interval describes one session.** The second and third command-line sets
  ran the same files, on 2026-12-22 and 2026-12-27. The intervals of 17 of the
  53 cells do not overlap between them, and the flat `opt_60` decode went from
  slower, 0.957× [0.936, 0.964], to faster, 1.067× [1.059, 1.070]. The native
  arithmetic kernel took 2.80 to 3.29 µs on the first day, 3.22 at the median,
  and 2.74 to 2.80 µs on the second, 2.75 at the median. Both of Studio's native
  sets are of one day.
- **Each probe is one copy of its code.** Two copies of the same code can differ
  the same way in nearly every process: native in Studio, `Blink: Booleans`
  encode in 16 of 16, by 1.040×, and `arr_36` encode in 15 of 16, by 1.089×.
  More processes do not remove that. The floor allows for it only as far as the
  copies measured show it. Studio's verdicts nearest their floor are the folded
  decodes of the tuples with a rest, 0.001 from it, the set, 0.003, and sparse
  updates, 0.008, and `Blink: Entities` by index, 0.006.
- The floors of the rows' native encode, 4.0% in Studio and 3.9% on the command
  line, hide a smaller change there. "No row faster" is above those.
- The two native sets agree on direction in every cell that both moved, but
  their intervals do not overlap in 13 of 53, so the size of an effect on the
  command line is not its size in Studio. Studio's flag file names 663 Luau
  flags that `luau.exe` does not know, some of which its source may no longer
  hold, and Studio has its own `Vector3`, instances and enums and another
  allocator. The instance references' blobs on the command line are stand-ins.
- Studio's native sets ran with a flag that Roblox has off. What a live server
  or a player's client runs was not measured, and Studio's limits are of edit
  mode. On 2026-12-08 an account whose title on the developer forum is Roblox
  Staff wrote that native code generation "has been disabled" for issues that
  need a fix, and on 2026-12-12 gave the release of January 5 as the estimate
  ([topic
  5023237](https://devforum.roblox.com/t/native-code-gen-disabled/5023237)).
- One computer. An ARM device compiles other native code.

## Conclusion

With native code on in Studio 0.751, folding the cursor into loop bodies made no
row faster and slowed four decodes, two of which hold whichever process is left
out: the guarded union, 0.955× [0.945, 0.974], and sparse updates, 0.963×
[0.924, 0.982]. Writing arrays by index made none faster and slowed four of
thirteen encodes. The command line agrees with both and adds one encode that
folding made faster, the sequences at 1.051× [1.043, 1.066], which Studio reads
at 0.991×. Interpreted, index loops slowed nine encodes, and the folded decodes
were not resolved. Studio compiled every wide object the emitter counted at 296
locals or fewer without blocks, and Lune 0.10.5 every one at 200 or fewer. What
one constructor then does for a wide read depends on its properties: native in
Studio, 1.256× [1.238, 1.278] at best, on optionals, and 0.930× [0.914, 0.938]
at worst, on strings.

## Data

All in [data/loops-and-locals-again/](data/loops-and-locals-again/):

- `trials.tsv`: every trial of every set, in calls a second. `node analyze.cjs`
  prints the figures of the sets it is given: `studio-native-second`, the native
  set of the tables, `studio-native-first` and `studio` for Studio;
  `native-third`, the command line of the tables, `native-second` and
  `native-first`, each with a `-strict-off` set beside it; and `lune`.
  `native-second-rerun` holds the two replacements of process 15, which
  `node leave-one-out.cjs native-second 15 native-second-rerun` puts in its
  place.
- `studio-native-launches.tsv`: each start of the copied Studio, its log's name
  and what the log says of the flags.
- `launch-flag-check.tsv`: the kernels under each form of the launch argument.
- `native-check.tsv`, `studio-flags.tsv` and `luau-flags.tsv`: the kernels, and
  the flags Studio and `luau.exe` ran with. `checks.tsv`: the bytes and round
  trips of the first process of each set, the round-trip suite in Studio and
  under Lune, and the hash of the size tier's output.
- `wide-limits.tsv`, `synthetic-limits.tsv`, `bytecode.tsv`, `wide-bytecode.tsv`
  and `buffer-checks.tsv`, the length checks and instructions in each codec's
  native code. `strict-flag-modules.tsv`: the modules whose native code the strict
  flag changes.
- `readings.txt`: the readings as they were written, before each set but Lune's.
- What built and ran the probes: `probe-builds.cjs`; `wide-shapes.cjs`,
  `wide-split.cjs`, which makes the two modules of a wide object, and
  `wide-controls.cjs`, its fbs and serio codecs; `synthetic-modules.cjs`;
  `kernels.luau`, whose plain copy lacks the first line; `runner.luau` and
  `limits-runner.luau`; `luau-bundle.cjs`, `luau-stand-ins.luau` and
  `luau-stub.luau`. They name paths of the folder they ran in, so they show the
  steps and do not run from here.
- `luau.exe` and `luau-compile.exe` are from the `luau-windows.zip` of Luau's
  [0.751 release](https://github.com/luau-lang/luau/releases/tag/0.751), SHA-256
  `07381c4c45006cbf4e26082729163ad89a7dea41430430c5dbb1322ab99e1752`.
