# The forms of a `CFrame`'s rotation

2026-12-21 · surge `33660ff` · Roblox 0.751.0.7511598 · Lune 0.10.5

## Abstract

At `33660ff`, a `CFrame` writes the nine rotation components of
`GetComponents` by default, and the axis-angle form it wrote before is
`Transform<DataType.AxisAngle>`. In Roblox, 826,051 `CFrame`s written as the
twelve `f32`s of `GetComponents` and read into one `CFrame.new` each compared
equal to the original. The axis-angle form came back within 2.9e-6 per
component where the angle was from 0.1 to 1 radian short of π, and with a
growing error nearer to it: up to 8.8e-4 from 1e-4 to 1e-3 short of π, and up
to 0.73 within 1e-6 of it. The `Matrix` form costs 24 bytes more for each
`CFrame` than the axis-angle. Inside `Packed<T>`, a write function per form
and one that takes the form as an argument measured within 8 ns of each other
for each `CFrame`, and the function per form was as fast as the write it
replaces. Whether those times are of native code was not checked.

## Background

A `CFrame` holds twelve `f32`s: a position and a rotation matrix. Up to
`d1572b5`, surge wrote the position and the axis times the angle, 24 bytes,
and the benchmark's fidelity column reported an error of 2e-7 for it. That
column is measured under Lune, whose `CFrame` is its own implementation
(Benchmark harness in
[specs/benchmark-harness.md](../specs/benchmark-harness.md)), so it says
nothing about how Roblox's `ToAxisAngle` rounds. Wire format 7.4 in
[specs/wire-format.md](../specs/wire-format.md) states the three forms.

A `CFrame` inside `Packed<T>` is written and read by a function of the
package, which cannot see the type. Its form has to reach it, as an argument
or as the choice of a function.

## Method

**Exact round trip.**
[exact-round-trip.luau](data/rotation-forms/exact-round-trip.luau) runs in
Studio. It writes what `GetComponents` returns as twelve `f32`s, reads them
into one `CFrame.new`, and compares the result with the original by `==` and
component by component, the sign of a zero included. The control adds one
`f32` step to one component and counts how often `==` tells the two apart.
Seed 20261221.

**Accuracy of the axis-angle forms.**
[accuracy.luau](data/rotation-forms/accuracy.luau) runs surge's arithmetic for
the `AxisAngle` and `Quantized` forms in Studio, on 20,000 random axes for
each range of the angle, and reports the largest difference of any rotation
component. The control sends the same rotation through `ToAxisAngle` and
`CFrame.fromAxisAngle` with no bytes in between, so an error it shares is not
in surge's encoding. Seed 20261222.

**Size.** `mise run bench:size` and `mise run bench:code` on `33660ff`,
against the tables committed at `d1572b5`.

**The packed functions.**
[packed-functions/run.luau](data/rotation-forms/packed-functions/run.luau)
runs in Studio. It times five builds of the packed write and read, on fifty
`CFrame`s with a random rotation and on fifty with a quarter turn about Y:

- _split header_: `33660ff` as it is, one function per form, each calling one
  shared function for the header and the position;
- _split header again_: a second copy of the same module, the control;
- _one function per form_: the same, with the header written in each function;
- _the form as an argument_: one function that branches on a string, the
  header written in it;
- _before_: `d1572b5`, which has the axis-angle form only.

Each cell is thirty rounds of at least 12 ms, the cells interleaved in an
order that changes each round. Before timing, every build's bytes were
compared with the first's: equal in each. The `CFrame`s come from the seed
20261224, fixed for every build. The job ran alone in the machine's queue of
heavy jobs, and a build outside it ended as the timing began. The scripts ran
from a Studio plugin, since `run-in-roblox` could not start Studio on this
machine. The modules carry `--!native`, and whether Studio ran them as native
code was not checked in this run. Later the same evening it ran such modules
interpreted ([half-turn-rotations.md](half-turn-rotations.md), Method).

## Results

### Exact round trip

| `CFrame`s                                             | Count   | Unequal | Components that differ |
| ----------------------------------------------------- | ------- | ------- | ---------------------- |
| random axis and angle, positions to 1e-5, 1, 1e3, 1e6 | 200,000 | 0       | 0                      |
| random quaternions                                    | 50,000  | 0       | 0                      |
| the 24 axis-aligned rotations, 41 positions each      | 984     | 0       | 0                      |
| quarter turns by `CFrame.Angles`                      | 64      | 0       | 0                      |
| `CFrame.Angles`                                       | 50,000  | 0       | 0                      |
| `CFrame.lookAt`                                       | 50,000  | 0       | 0                      |
| `CFrame.fromMatrix`, arbitrary vectors included       | 150,000 | 0       | 0                      |
| products, inverses, `ToObjectSpace`, `Lerp`           | 300,000 | 0       | 0                      |
| running products of up to 1,000 factors               | 20,000  | 0       | 0                      |
| a `Part`'s `CFrame`                                   | 5,000   | 0       | 0                      |
| extreme positions                                     | 3       | 0       | 0                      |

No zero lost its sign. In the control, a change of one `f32` step compared
unequal in 1,200 of 1,200. The counts are exact, so they have no spread. From
[exact-round-trip.log](data/rotation-forms/exact-round-trip.log).

### Accuracy of the axis-angle forms

The largest difference of a rotation component, by how far the angle is short
of π. The mean is over the 20,000 rotations of the range.

| Short of π by | `AxisAngle`, largest | `AxisAngle`, mean | `Quantized`, largest | `ToAxisAngle` and `fromAxisAngle`, largest |
| ------------- | -------------------- | ----------------- | -------------------- | ------------------------------------------ |
| 0 to 1e-6     | 0.73                 | 0.034             | 0.73                 | 0.73                                       |
| 1e-6 to 1e-5  | 0.055                | 2.8e-3            | 0.055                | 0.055                                      |
| 1e-5 to 1e-4  | 6.3e-3               | 3.8e-4            | 6.3e-3               | 6.3e-3                                     |
| 1e-4 to 1e-3  | 8.8e-4               | 1.6e-4            | 8.5e-4               | 8.0e-4                                     |
| 1e-3 to 0.01  | 2.6e-4               | 2.0e-5            | 2.6e-4               | 2.6e-4                                     |
| 0.01 to 0.1   | 3.1e-5               | 2.0e-6            | 8.4e-5               | 3.1e-5                                     |
| 0.1 to 1      | 2.9e-6               | 2.9e-7            | 7.2e-5               | 2.8e-6                                     |
| 1 to π        | 3.3e-4               | 2.3e-7            | 3.3e-4               | 3.3e-4                                     |

The last range holds the smallest angles. Over 200,000 random quaternions, the
`AxisAngle` form's largest difference was 1.9e-3. Of them, 12,816 were over
1e-6, 1,218 over 1e-5, 126 over 1e-4, and 3 over 1e-3. The quarter turns came
back within 2.4e-7. From [accuracy.log](data/rotation-forms/accuracy.log).

### Size

| Fifty `CFrame`s      | At `d1572b5` | `Matrix` | `AxisAngle` | `Quantized` |
| -------------------- | ------------ | -------- | ----------- | ----------- |
| arbitrary            | 1,201        | 2,401    | 1,201       | 901         |
| packed, arbitrary    | 1,251        | 2,451    | —           | —           |
| packed, axis-aligned | 651          | 651      | —           | —           |

A dash is a shape the benchmark catalog does not have. The `cframes` module's
code went from 2,264 to 2,452 bytes, and its axis-angle twin is 2,273. Both
tools count bytes of one build, so the figures have no spread. From
[benchmarks/size.md](../benchmarks/size.md) and
[benchmarks/code-size.md](../benchmarks/code-size.md) as committed at each
commit.

### The packed functions

Nanoseconds for each `CFrame`: the median of thirty rounds, and the quartiles.
The write:

| Form, rotation         | Split header         | Split header again   | One function per form | The form as an argument | Before               |
| ---------------------- | -------------------- | -------------------- | --------------------- | ----------------------- | -------------------- |
| `Matrix`, arbitrary    | 141.3 [139.9, 143.9] | 147.1 [142.3, 148.8] | 138.6 [133.8, 143.2]  | 133.7 [130.1, 137.5]    | —                    |
| `Matrix`, aligned      | 128.1 [125.6, 129.8] | 127.7 [125.0, 129.8] | 111.0 [108.9, 112.9]  | 118.1 [115.7, 118.8]    | —                    |
| `AxisAngle`, arbitrary | 129.1 [127.9, 131.1] | 126.3 [124.7, 129.0] | 118.0 [116.2, 120.3]  | 122.7 [119.8, 124.4]    | 118.4 [116.6, 120.9] |
| `AxisAngle`, aligned   | 130.3 [127.5, 131.9] | 128.1 [126.0, 129.9] | 110.7 [109.5, 112.2]  | 113.8 [111.9, 115.9]    | 113.8 [111.3, 115.8] |
| `Quantized`, arbitrary | 136.5 [133.6, 138.1] | 140.9 [138.5, 143.0] | 126.1 [124.1, 127.5]  | 130.5 [127.7, 131.8]    | —                    |
| `Quantized`, aligned   | 128.3 [126.1, 130.2] | 127.7 [124.9, 129.8] | 111.1 [109.3, 113.6]  | 112.9 [111.2, 115.8]    | —                    |

The read:

| Form, rotation         | Split header         | Split header again   | One function per form | The form as an argument | Before               |
| ---------------------- | -------------------- | -------------------- | --------------------- | ----------------------- | -------------------- |
| `Matrix`, arbitrary    | 112.3 [109.7, 119.4] | 116.7 [109.8, 121.5] | 122.3 [114.5, 126.8]  | 115.4 [109.0, 127.2]    | —                    |
| `Matrix`, aligned      | 83.6 [80.1, 86.0]    | 86.8 [82.2, 92.3]    | 80.6 [76.7, 89.9]     | 81.4 [76.8, 84.7]       | —                    |
| `AxisAngle`, arbitrary | 136.9 [130.6, 146.0] | 140.6 [134.0, 152.7] | 134.6 [127.5, 147.8]  | 142.3 [139.9, 154.9]    | 142.1 [134.6, 152.5] |
| `AxisAngle`, aligned   | 79.7 [74.8, 84.4]    | 80.9 [73.8, 86.7]    | 82.3 [79.2, 89.0]     | 85.0 [80.8, 91.2]       | 96.7 [91.8, 108.0]   |
| `Quantized`, arbitrary | 155.7 [147.0, 160.3] | 151.7 [147.0, 159.0] | 155.9 [146.7, 160.3]  | 158.4 [153.5, 164.6]    | —                    |
| `Quantized`, aligned   | 77.3 [72.7, 89.4]    | 80.8 [76.5, 84.6]    | 88.2 [78.3, 95.5]     | 71.4 [68.2, 80.6]       | —                    |

From [packed-functions.log](data/rotation-forms/packed-functions.log).

## Discussion

- The exact round trip is measured on one Roblox version. A later version
  whose constructor rounds what it is given, or makes its axes orthogonal,
  would change it.
- The control of the accuracy runs shares almost all of the error, so it comes
  from the axis and the angle that `ToAxisAngle` returns, and neither the
  `f32`s nor the read through a quaternion adds to it by much.
- A rotation near a half turn is the worst case of the two axis-angle forms. A
  game that turns things by exactly 180° has them, though an exact half turn
  about one axis came back within 2.4e-7.
- The speed of the default was not measured. `mise run bench:speed` had not
  run at `33660ff`, so what the `Matrix` form costs or saves on the `CFrame`
  rows is open.
- The split header returns two values through a call, and cost the write 3 ns
  to 20 ns for each `CFrame`, least on the `Matrix` form's arbitrary row. The
  control moved at most 6 ns on the write.
- Between a function per form and an argument, the write's differences are
  from 2 ns to 7 ns, and only the `Matrix` form's arbitrary row favors the
  argument. The read's quartiles overlap in every row.
- The times are probably of interpreted code (Method). Native code can change
  what a call and a branch cost, and with it the order of these builds, which
  lie a few nanoseconds apart. The round trip and the accuracy do not depend
  on it.

## Conclusion

The `Matrix` form gives back the `CFrame` that was written, for 24 bytes more
than the axis-angle. The two axis-angle forms lose accuracy as the angle nears
π, and the loss is in what `ToAxisAngle` returns. Inside `Packed<T>`, one
function per form with the header written in it is as fast as the write it
replaces in the run measured, and is kept.

## Data

- [data/rotation-forms/](data/rotation-forms/): each script, and the lines it
  printed in Studio.
- The size tables, at the commits named above.
