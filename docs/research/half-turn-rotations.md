# Rotations near a half turn and near none

2026-12-22 · surge `d75b364` · Roblox 0.751.0.7511598 · Lune 0.10.5

## Abstract

Up to `4a05a31`, the `AxisAngle` and `Quantized` forms took a rotation's axis
and angle from `CFrame:ToAxisAngle`. In Roblox, a half turn composed with
ordinary rotations came back up to 90° off, 4.5° on average, and the worst of
200,000 random rotations 2.3° off. Computed from the matrix where the angle is
within 0.1 radian of 0 or of π, the same half turns came back within 3.6e-5°
in the `AxisAngle` form and within 0.0042° in `Quantized`, in the same bytes.
Of the random rotations, 6.4% are that near, and one near π takes 158.9 ns to
write in the `AxisAngle` form where it took 61.3; the others are written
within 3 ns of the time before. A `CFrame` with no rotation at all is found by
a test of its own, and takes 70.2 ns where it took 52.5. A repeat of these
times ran as interpreted code, and native code was not measured.

## Background

The `AxisAngle` and `Quantized` forms of a `CFrame`'s rotation store the axis
times the angle. Up to `4a05a31`, both took the two from `CFrame:ToAxisAngle`.
[rotation-forms.md](rotation-forms.md) measured the loss of these forms, found
that it grows as the angle nears π, and that it is in what `ToAxisAngle`
returns. The matrix that `GetComponents` returns has the same rotation, so the
vector can be computed from it, by way of the quaternion, at a cost in time.

Three ways to take the vector are compared:

- _engine_: `ToAxisAngle` for every rotation, as `4a05a31` does;
- _matrix_: from `GetComponents` for every rotation;
- _matrix at the ends_: from `ToAxisAngle` where its angle is between a
  threshold and π less the threshold, and from `GetComponents` elsewhere.

`d75b364` is the third with a threshold of 0.1 radian (Transformer 5.27 in
[specs/transformer.md](../specs/transformer.md), Runtime API 5.10 in
[specs/runtime-api.md](../specs/runtime-api.md)). The tables call it
_compiled_, where the code that surge compiles was run, and not a copy of its
arithmetic. The bytes keep their layout and their size in all three.

## Method

**Accuracy.** [accuracy.luau](data/half-turn-rotations/accuracy.luau) runs in
Studio. It takes 5,000 random axes for each range of the angle, 5,000 half
turns about Y composed with a random rotation and its inverse, and 200,000
random quaternions. For each it writes the vector by each way, reads it back
as surge reads it, and reports the angle between the two rotations and the
largest difference of a rotation component. The control sends the rotation
through `ToAxisAngle` and `CFrame.fromAxisAngle` with no bytes in between.
Seed 20261225.
[accuracy-compiled.luau](data/half-turn-rotations/accuracy-compiled.luau) does
the same with the codecs that `d75b364` compiles, packed and not.

**No rotation at all.** A `CFrame` that is not rotated is common, and needs no
arithmetic. The angle cannot tell it, so three tests of the matrix were tried
at the start of the computation: the X and Y vectors against the axes,
`Rotation` against `CFrame.identity`, and the two vectors only where
`ToAxisAngle` returned less than 0.1.
[no-rotation-check.luau](data/half-turn-rotations/no-rotation-check.luau)
compares each with the computation without a test, on 200,000 rotations of
1e-10 to 1 radian. Seed 20261227.

**Time.** [write-time.luau](data/half-turn-rotations/write-time.luau) runs in
Studio. It times the write of fifty `CFrame`s by each way, the packed write
before and after, and one call of a compiled codec, packed and not. Each cell
is thirty rounds of at least 10 ms, the cells interleaved in an order that
changes each round, and _engine again_ is a second copy of the first way, the
control. The seed 20261226 fixes the `CFrame`s of a row. The job ran alone in
the machine's queue of heavy jobs. The scripts ran from a Studio plugin, since
`run-in-roblox` could not start Studio on this machine.

**Native or interpreted.** The timed modules carry `--!native`. Whether
Studio ran them as native code was not checked in the run whose times are
below. The same script ran again the same evening on the same Roblox version, from a server
script, beside a loop of arithmetic in a module with `--!native` and in one
without. The loop took 0.2358 s to 0.2390 s with the directive and 0.2358 s to
0.2387 s without it, six times each on that server, and 0.2395 s to 0.2578 s
against 0.2359 s to 0.2476 s, three times each, in the plugin that started it.
A second loop, in a later session, took 0.1051 s to 0.1065 s with `--!native`,
0.1050 s to 0.1081 s with `@native` and 0.1047 s to 0.1078 s with neither in
the plugin, and 0.1004 s to 0.1060 s, 0.1004 s to 0.1071 s and 0.0999 s to
0.1062 s on the server. Studio's downloaded settings had `FFlagLuauCodegen` set
to `False` after those runs. So the second run was of interpreted code, and the
first is taken to be.

**Code size.** `mise run bench:code` on `d75b364`, against the table committed
at `4a05a31`.

## Results

### Accuracy

The angle between the rotation written and the one read, in degrees, of the
`AxisAngle` form: the largest, and the mean in parentheses. The ways use a
threshold of 0.1.

| Rotations                | Engine           | Matrix            | Matrix at the ends | Compiled          |
| ------------------------ | ---------------- | ----------------- | ------------------ | ----------------- |
| 0 to 1e-6 short of π     | 52 (2.5)         | 2.1e-5 (4.9e-6)   | 2.1e-5 (4.9e-6)    | 2.1e-5 (4.9e-6)   |
| 1e-6 to 1e-5 short of π  | 3.9 (0.2)        | 2.1e-5 (4.9e-6)   | 2.1e-5 (4.9e-6)    | 2.1e-5 (4.9e-6)   |
| 1e-5 to 1e-4 short of π  | 0.47 (0.026)     | 2e-5 (4.9e-6)     | 2e-5 (4.9e-6)      | 2e-5 (4.9e-6)     |
| 1e-4 to 1e-3 short of π  | 0.049 (0.0099)   | 2.2e-5 (5.2e-6)   | 2.2e-5 (5.2e-6)    | 2.2e-5 (5.2e-6)   |
| 1e-3 to 0.01 short of π  | 0.014 (0.0013)   | 1.9e-5 (5.4e-6)   | 1.9e-5 (5.4e-6)    | 1.9e-5 (5.4e-6)   |
| 0.01 to 0.1 short of π   | 0.0016 (0.00013) | 1.9e-5 (5.4e-6)   | 1.9e-5 (5.4e-6)    | 1.9e-5 (5.4e-6)   |
| 0.1 to 1 short of π      | 0.00016 (1.5e-5) | 2.3e-5 (6e-6)     | 0.00016 (1.5e-5)   | 0.00016 (1.5e-5)  |
| an angle of 1 to π − 1   | 2.9e-5 (6.7e-6)  | 2.4e-5 (5.1e-6)   | 2.9e-5 (6.7e-6)    | 2.9e-5 (6.7e-6)   |
| an angle of 0.1 to 1     | 5.4e-5 (7.1e-6)  | 1.7e-5 (2.4e-6)   | 5.4e-5 (7.1e-6)    | 5.4e-5 (7.1e-6)   |
| an angle of 0.01 to 0.1  | 0.00061 (5.8e-5) | 1.9e-6 (2.7e-7)   | 1.9e-6 (2.7e-7)    | 1.9e-6 (2.7e-7)   |
| an angle of 1e-3 to 0.01 | 0.0071 (0.00058) | 1.9e-7 (2.7e-8)   | 1.9e-7 (2.7e-8)    | 1.9e-7 (2.7e-8)   |
| an angle of 1e-4 to 1e-3 | 0.024 (0.007)    | 1.8e-8 (2.4e-9)   | 1.8e-8 (2.4e-9)    | 1.8e-8 (2.4e-9)   |
| an angle of 1e-5 to 1e-4 | 0.0057 (0.0031)  | 2.7e-11 (1.8e-12) | 2.7e-11 (1.8e-12)  | 2.7e-11 (1.8e-12) |
| half turns, composed     | 90 (4.5)         | 3.6e-5 (5.5e-6)   | 3.6e-5 (5.5e-6)    | 3.6e-5 (5.5e-6)   |
| 200,000 random           | 2.3 (6.8e-5)     | 5.5e-5 (5.7e-6)   | 0.00034 (1.5e-5)   | 0.00034 (1.5e-5)  |

The control is off as far as the engine's column: 90 (4.5) on the composed
half turns, and 2.3 (6.5e-5) on the random rotations. Of the 5,000 composed
half turns, 1,018 came back over 0.01° off by the engine's way, and none by
the other two. Of the 200,000 random rotations, it was 124 and none.

The `Quantized` form, whose step is 0.0055°:

| Rotations                | Engine          | Matrix at the ends | Compiled        | Compiled, packed |
| ------------------------ | --------------- | ------------------ | --------------- | ---------------- |
| 0 to 1e-6 short of π     | 52 (2.5)        | 0.0044 (0.002)     | 0.0044 (0.002)  | 0.0044 (0.002)   |
| 1e-6 to 1e-5 short of π  | 3.9 (0.2)       | 0.0044 (0.002)     | 0.0044 (0.002)  | 0.0044 (0.002)   |
| 1e-5 to 1e-4 short of π  | 0.47 (0.026)    | 0.0042 (0.002)     | 0.0042 (0.002)  | 0.0042 (0.002)   |
| 1e-4 to 1e-3 short of π  | 0.05 (0.01)     | 0.0043 (0.002)     | 0.0043 (0.002)  | 0.0043 (0.002)   |
| 1e-3 to 0.01 short of π  | 0.017 (0.0025)  | 0.0041 (0.002)     | 0.0041 (0.002)  | 0.0041 (0.002)   |
| 0.01 to 0.1 short of π   | 0.0048 (0.002)  | 0.0043 (0.002)     | 0.0043 (0.002)  | 0.0043 (0.002)   |
| 0.1 to 1 short of π      | 0.0045 (0.0022) | 0.0045 (0.0022)    | 0.0045 (0.0022) | 0.0045 (0.0022)  |
| an angle of 1 to π − 1   | 0.0044 (0.0025) | 0.0044 (0.0025)    | 0.0044 (0.0025) | 0.0044 (0.0025)  |
| an angle of 0.1 to 1     | 0.0047 (0.0026) | 0.0047 (0.0026)    | 0.0047 (0.0026) | 0.0047 (0.0026)  |
| an angle of 0.01 to 0.1  | 0.0046 (0.0026) | 0.0046 (0.0026)    | 0.0046 (0.0026) | 0.0046 (0.0026)  |
| an angle of 1e-3 to 0.01 | 0.0085 (0.0027) | 0.0046 (0.0026)    | 0.0046 (0.0026) | 0.0046 (0.0026)  |
| an angle of 1e-4 to 1e-3 | 0.024 (0.0078)  | 0.0046 (0.0027)    | 0.0046 (0.0027) | 0.0046 (0.0027)  |
| an angle of 1e-5 to 1e-4 | 0.0057 (0.0031) | 0.0046 (0.0024)    | 0.0046 (0.0024) | 0.0046 (0.0024)  |
| half turns, composed     | 90 (4.5)        | 0.0042 (0.002)     | 0.0042 (0.002)  | 0.0042 (0.002)   |
| 200,000 random           | 2.3 (0.0023)    | 0.0046 (0.0023)    | 0.0046 (0.0023) | 0.0046 (0.0023)  |

The packed `AxisAngle` codec gave the same figures as the unpacked one in
every row. From [accuracy.log](data/half-turn-rotations/accuracy.log) and
[accuracy-compiled.log](data/half-turn-rotations/accuracy-compiled.log).

### The threshold

The `AxisAngle` form on the 200,000 random rotations, and the share of them
that a threshold sends to the matrix:

| Threshold | Largest, degrees | Mean, degrees | Largest component | Taken from the matrix |
| --------- | ---------------- | ------------- | ----------------- | --------------------- |
| 0.01      | 0.0024           | 2.8e-5        | 4e-5              | 0.6%                  |
| 0.03      | 0.0011           | 2.2e-5        | 1.9e-5            | 1.9%                  |
| 0.1       | 0.00034          | 1.5e-5        | 4.8e-6            | 6.4%                  |
| 0.3       | 0.00011          | 9.7e-6        | 1.8e-6            | 19.2%                 |
| 1         | 4.2e-5           | 5.6e-6        | 1.2e-6            | 63.7%                 |

From [accuracy.log](data/half-turn-rotations/accuracy.log).

### Time

Nanoseconds for each `CFrame` written: the median of thirty rounds, and the
quartiles. The `AxisAngle` form:

| Rotations        | Engine            | Engine again      | Matrix               | At the ends          | Compiled             |
| ---------------- | ----------------- | ----------------- | -------------------- | -------------------- | -------------------- |
| random           | 64.8 [63.9, 65.4] | 65.0 [63.8, 65.7] | 134.0 [132.3, 134.7] | 69.3 [67.8, 69.6]    | 68.6 [68.1, 69.8]    |
| 0.3 to 2.8 rad   | 66.1 [65.0, 66.7] | 65.5 [65.1, 66.2] | 127.2 [126.6, 128.8] | 68.0 [67.2, 69.0]    | 68.5 [67.8, 69.1]    |
| within 0.05 of π | 61.3 [60.2, 61.6] | 61.2 [60.1, 61.5] | 130.6 [129.6, 131.4] | 154.3 [152.6, 156.0] | 158.9 [157.2, 160.8] |
| within 0.05 of 0 | 60.3 [59.5, 60.9] | 59.8 [59.1, 60.8] | 115.5 [114.4, 116.2] | 138.5 [137.2, 140.0] | 140.2 [139.0, 142.1] |
| none             | 52.5 [51.9, 53.6] | 52.8 [52.3, 53.5] | 96.6 [95.0, 98.5]    | 113.5 [112.7, 117.4] | 70.2 [69.2, 71.3]    |

The `Quantized` form:

| Rotations        | Engine            | Engine again      | Matrix               | At the ends          | Compiled             |
| ---------------- | ----------------- | ----------------- | -------------------- | -------------------- | -------------------- |
| random           | 73.8 [73.4, 75.1] | 74.3 [73.5, 75.3] | 142.3 [141.3, 143.6] | 77.0 [76.0, 77.8]    | 76.5 [75.5, 77.1]    |
| 0.3 to 2.8 rad   | 75.6 [74.6, 76.4] | 75.3 [74.1, 76.0] | 135.6 [134.5, 137.9] | 75.4 [74.0, 76.3]    | 75.5 [73.9, 76.0]    |
| within 0.05 of π | 71.3 [70.4, 71.7] | 71.5 [70.5, 72.1] | 138.6 [137.3, 140.3] | 159.8 [158.5, 161.4] | 164.1 [163.1, 166.9] |
| within 0.05 of 0 | 71.0 [70.0, 71.6] | 70.9 [69.9, 71.6] | 124.2 [121.8, 125.8] | 146.2 [144.5, 147.9] | 147.4 [146.1, 149.1] |
| none             | 60.7 [60.0, 61.4] | 60.5 [59.9, 61.2] | 104.5 [103.1, 106.4] | 123.4 [121.1, 124.6] | 76.4 [74.8, 77.4]    |

The computation as a call, and written in place, without the test for no
rotation:

| Rotations        | Matrix, a call       | Matrix, in place     | At the ends, a call  | At the ends, in place |
| ---------------- | -------------------- | -------------------- | -------------------- | --------------------- |
| random           | 134.0 [132.3, 134.7] | 114.1 [113.3, 116.3] | 69.3 [67.8, 69.6]    | 69.3 [68.6, 69.7]     |
| 0.3 to 2.8 rad   | 127.2 [126.6, 128.8] | 106.1 [105.5, 107.3] | 68.0 [67.2, 69.0]    | 68.6 [67.6, 69.3]     |
| within 0.05 of π | 130.6 [129.6, 131.4] | 110.2 [109.2, 111.2] | 154.3 [152.6, 156.0] | 131.1 [129.8, 132.7]  |
| within 0.05 of 0 | 115.5 [114.4, 116.2] | 94.9 [94.3, 96.2]    | 138.5 [137.2, 140.0] | 114.5 [113.0, 116.1]  |
| none             | 96.6 [95.0, 98.5]    | 79.4 [78.3, 80.0]    | 113.5 [112.7, 117.4] | 94.9 [93.8, 96.5]     |

The tests for no rotation. All three returned what the computation returns for
each of the 200,000 small rotations, and none of them took one for no
rotation. `ToAxisAngle` returned an angle of 0 for 131,989 of those.

| Rotations        | No exit              | Two vectors (kept)   | `Rotation`           | Two vectors and the angle |
| ---------------- | -------------------- | -------------------- | -------------------- | ------------------------- |
| none             | 113.5 [112.7, 117.4] | 70.2 [69.2, 71.3]    | 124.2 [116.0, 129.4] | 71.3 [70.7, 72.6]         |
| within 0.05 of 0 | 138.5 [137.2, 140.0] | 140.2 [139.0, 142.1] | 198.6 [186.0, 212.5] | 141.7 [140.4, 143.7]      |
| within 0.05 of π | 154.3 [152.6, 156.0] | 158.9 [157.2, 160.8] | 209.6 [195.9, 219.8] | 156.0 [154.3, 158.1]      |

The packed write:

| Rotations        | `AxisAngle`, engine  | `AxisAngle`, compiled | `Quantized`, engine  | `Quantized`, compiled |
| ---------------- | -------------------- | --------------------- | -------------------- | --------------------- |
| random           | 118.8 [117.7, 119.7] | 124.1 [123.0, 125.9]  | 124.9 [123.9, 126.8] | 130.4 [129.2, 132.6]  |
| 0.3 to 2.8 rad   | 122.1 [120.7, 123.5] | 123.6 [121.6, 124.8]  | 128.4 [127.5, 130.3] | 129.3 [127.2, 131.2]  |
| within 0.05 of π | 117.1 [116.2, 118.3] | 209.9 [208.4, 213.8]  | 123.0 [121.9, 124.4] | 216.8 [215.8, 221.8]  |
| within 0.05 of 0 | 115.8 [115.0, 118.1] | 192.0 [190.6, 194.8]  | 124.1 [122.1, 125.6] | 200.0 [198.1, 204.1]  |
| none             | 111.0 [109.0, 113.0] | 109.7 [108.8, 111.6]  | 111.0 [109.6, 111.9] | 111.0 [109.3, 112.4]  |

One call of a compiled codec for one `CFrame`, its buffer included:

| Form, rotation      | `serialize`          | `serialize`, packed  | `deserialize`        | `deserialize`, packed |
| ------------------- | -------------------- | -------------------- | -------------------- | --------------------- |
| `Matrix`, random    | 122.5 [110.5, 129.8] | 217.6 [215.4, 226.8] | 78.2 [72.7, 89.0]    | 122.1 [113.4, 126.7]  |
| `Matrix`, none      | 120.6 [113.5, 126.1] | 166.4 [157.7, 169.8] | 86.8 [81.6, 92.8]    | 85.4 [81.3, 88.3]     |
| `AxisAngle`, random | 104.1 [93.4, 110.2]  | 193.5 [186.4, 202.3] | 124.5 [109.0, 133.0] | 154.4 [138.9, 163.4]  |
| `AxisAngle`, none   | 104.9 [93.6, 109.9]  | 162.1 [156.1, 167.2] | 107.7 [100.7, 111.9] | 88.7 [76.6, 94.9]     |
| `Quantized`, random | 110.2 [106.7, 113.0] | 187.6 [183.3, 198.2] | 129.0 [117.2, 135.4] | 139.5 [125.3, 157.2]  |
| `Quantized`, none   | 102.5 [94.7, 112.9]  | 167.8 [161.1, 172.2] | 106.5 [98.8, 112.5]  | 78.3 [70.6, 84.6]     |

From [write-time.log](data/half-turn-rotations/write-time.log) and
[no-rotation-check.log](data/half-turn-rotations/no-rotation-check.log).

The second run, which had the check beside it, gave the same picture. In the
`AxisAngle` form, the engine's way and the compiled one took 70.2 ns and 71.2 ns
from 0.3 to 2.8 rad, 63.4 ns and 163.7 ns near π, 62.6 ns and 150.2 ns near 0,
and 57.0 ns and 74.3 ns with no rotation, the quartiles of each at most 10 ns
apart. Every compiled write, packed or not,
was within 8% of the first run's median. The calls of a compiled codec took from
0.71 to 1.01 of the first run's.

### Code size

The module of one `CFrame` array went from 2,273 to 2,378 bytes in the
`AxisAngle` form, and from 2,471 to 2,526 in the `Quantized` form. The figure
is a count for one build, so it has no spread. From
[benchmarks/code-size.md](../benchmarks/code-size.md) as committed at each
commit.

## Discussion

- The control shares the engine's error on the half turns, and has no bytes
  in it, so the error is in the axis that `ToAxisAngle` returns. The angle it
  returns for a small rotation can be 0, which loses the rotation: at 1e-4 to
  1e-3 radian the engine's way was up to 0.024° off.
- Every rotation from the matrix is the most accurate way, and about twice
  the time of the engine's on an ordinary rotation. The two ends alone keep
  the ordinary rotation's time.
- A larger threshold is more accurate and sends more rotations to the
  matrix. At 0.1 the largest error of the `AxisAngle` form is under a tenth of
  the `Quantized` form's step, and the `Quantized` form's error is its step's.
- Written in place, the computation saves about 20 ns for each rotation near
  an end. It would be repeated in the code of each `CFrame` a type has, and
  the helper is once in the package.
- The test of the two vectors gives a `CFrame` with no rotation most of its
  time back and costs the rotations near an end 1 ns to 5 ns. The test with
  the angle did not measure faster, and the one through `Rotation` measured
  slower than no test.
- Inside `Packed<T>`, the header gives a `CFrame` with no rotation before
  any vector is computed, so its time did not change.
- The three ways were compared on matrices that are rotations. One that is
  scaled or sheared was not run.
- The times are of interpreted code (Method). A game's server may run the same modules
  as native code, and that was not measured. The computation from the matrix is
  arithmetic in Luau, which native code can speed up, where `ToAxisAngle` is a
  call of the engine. So the cost near an end, the 20 ns that the call adds and
  the choice between the tests for no rotation could all come out differently.
  The accuracy and the bytes do not depend on it.
- One Roblox version and one desktop machine were measured. The codec
  rows time one call for one `CFrame`, its buffer included, and their quartiles
  are wide. They do not replace `mise run bench:speed`, which had not run at
  `d75b364`.

## Conclusion

`ToAxisAngle` is accurate enough for the two forms from 0.1 radian to π − 0.1,
and not nearer to the ends. Taking the vector from the matrix there removes
the error, and leaves the bytes' size and an ordinary rotation's time as they
were. Its cost is on the rotations near an end, which take up to 2.6 times as
long to write in interpreted code, and 1.8 times inside `Packed<T>`. The cost
in native code is open.

## Data

- [data/half-turn-rotations/](data/half-turn-rotations/): each script, and
  the lines it printed in Studio. The scripts are the ones that ran, with the
  paths of their modules changed to this folder's. The packed write before,
  and the two modules `accuracy.luau` compares with, are in
  [data/rotation-forms/packed-functions/](data/rotation-forms/packed-functions/).
- The second run and the two loops are given in the text, and their logs are
  not in the folder.
- The code-size tables, at the commits named above.
