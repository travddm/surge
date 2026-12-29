# Objects with packed bits, sized ahead and in a shared reservation

2026-12-28 · `a74c5de`, `2402c7e` and `236c7c5` · Roblox Studio
0.751.0.7511605

## Abstract

An object in `Packed<T>` whose region held a tagged union's tag kept the
scratch buffer, and one whose region held only `boolean`s reserved on its own.
This sizes the first ahead of its write and lets the second join its
neighbors' reservation, with no byte changed. Encoding a list of flag objects
is 1.073× in native code and 1.032× interpreted; one object with tags moved in
one of three native sets, by 1.067× and 1.072×, and not interpreted. Encoding a
list whose elements hold a tag is slower, interpreted on all four shapes, down
to 0.821×, and in native code on three, down to 0.832×, because the size takes
a loop over the elements. Such a list keeps the scratch buffer, and the rest is
kept.

## Background

A sized `serialize` (Transformer 5.20 in
[specs/transformer.md](../specs/transformer.md)) creates its result at its
size and checks no capacity. Where an array's elements vary in size, the size
takes a loop over them ahead of the write. That loop measured faster than the
scratch buffer on an array of tagged unions
([exact-sizing-with-loops.md](exact-sizing-with-loops.md)) and on an array of
objects that hold a string
([object-array-loop-sizing.md](object-array-loop-sizing.md)), and slower on an
array of strings
([string-and-dict-loops-again.md](string-and-dict-loops-again.md)). Those were
native code on Roblox 0.740 to 0.742 and another machine.

An object whose packed region holds a tag was left out of 5.20, and one with
any region was left out of the shared reservation of 5.5. No row of the
catalog compiles to different code with either change, so neither could be
read from the catalog.

## Method

**Builds.** The reference is `a74c5de`. The change is `2402c7e`, which makes
both changes and takes the loop for a list too. The restricted build is
`236c7c5`, which keeps the scratch buffer for a list that would take the
loop. The change was built from a commit that differs from `2402c7e` in
comments and documents alone, which is the commit its trials name.

**Shapes.** Ten temporary rows, each once inside `Packed<T>` and once outside
it, with a surge and an fbs codec, and a serio codec on the flag rows, since
serio raised on the tagged unions. A toggle is `{ mode: "off" }` or
`{ mode: "on"; level: u8; rate: f32 }`.

| Row           | Shape                                                                      |
| ------------- | -------------------------------------------------------------------------- |
| `tag one`     | one object: a string and three toggles                                     |
| `tag deep`    | one object: strings, a toggle, and a nested object with a string and one   |
| `tag list`    | 32 objects of a `u16`, a string and a toggle                               |
| `tag small`   | 64 objects of a `u16` and a toggle                                         |
| `tag wide`    | 32 objects of a vector, a `u32`, a toggle, and strings of 200 and 40 bytes |
| `tag text`    | 32 objects of an `f64` and a union of a string and a `u16`                 |
| `tag same`    | 64 objects of a `u16` and a union whose two variants each hold a `u8`      |
| `flag nest`   | one object: three nested objects of `boolean`s and small numbers           |
| `flag list`   | 64 objects of two `boolean`s, a `u8` and a `u16`                           |
| `variant ...` | 32 unions of three variants, each with a `boolean`                         |

**Runs.** The speed tier's own protocol, one Studio process a build at a time,
in the order reference, change, change, reference, through the machine's job
queue with nothing else queued beside it. The CPU load was not sampled.
Native code ran in a copy of Studio whose client settings file sets
`FFlagLuauCodegen`, and each process's log shows both the flags Roblox serves
and that file being read. The interpreted set ran in the installed Studio.

**Reading.** A process gives a cell the median of its nine trials, and a build
gives it the median of its processes. A cell moved when every process of one
build is outside the range of the other's and the ratio is larger than the
largest shift of unchanged code in its set.

**Controls.** Every cell whose code is the same in both builds: fbs, serio,
surge outside `Packed<T>`, and `variant flags`.

**The same work.** Both builds wrote the same bytes for each row. They also
wrote the same bytes for 800 random shapes inside `Packed<T>` of four values
each, with checks and without, and each value read back equal.

Four runs ended with exit code 1 after every cell had been
timed and checked, because a plugin installed in Studio logged an error. They
are kept.

## Results

Encode inside `Packed<T>`, the change over the reference. **Bold** cells
moved. The native columns are two sets, each of four processes a build. The
interpreted one is of three.

| Row         | Native, first | Native, second | Interpreted |
| ----------- | ------------- | -------------- | ----------- |
| `tag one`   | 1.080         | **1.067**      | 1.000       |
| `tag deep`  |               | **1.072**      | 1.004       |
| `tag list`  | **0.837**     | **0.840**      | **0.821**   |
| `tag small` |               | **0.868**      | **0.883**   |
| `tag wide`  |               | 0.934          | **0.907**   |
| `tag text`  |               | **0.832**      | **0.861**   |
| `flag nest` | 0.983         |                |             |
| `flag list` | **1.079**     | **1.073**      | **1.032**   |

Unchanged code moved by at most 1.025× in the first set, 1.016× in the second
and 1.028× in the interpreted one. No decode cell moved: the first set timed
them, between 0.996× and 1.037×.

The lists were faster packed than unpacked in the reference where they hold a
string, and are slower in the change. Native, second set, packed over
unpacked:

| Row         | Reference | Change |
| ----------- | --------- | ------ |
| `tag list`  | 1.114     | 0.930  |
| `tag small` | 0.973     | 0.844  |
| `tag wide`  | 1.057     | 0.987  |
| `tag text`  | 1.067     | 0.885  |
| `tag one`   | 0.870     | 0.925  |
| `tag deep`  | 0.914     | 0.971  |
| `flag list` | 1.006     | 1.067  |

In the restricted build, the codecs of `tag list`, `small`, `wide` and
`text` compile to the reference's Luau, byte for byte, and those of
`tag one` and `tag deep` to the change's. `tag same` takes no
loop: its size is its count times its element's, so the restricted build
sizes it. A third native set of eight processes a build timed those that
differ from the reference, encode only:

| Row        | Ratio     | Reference, each process, millions a second      | Restricted, each process, millions a second     |
| ---------- | --------- | ----------------------------------------------- | ----------------------------------------------- |
| `tag one`  | 1.061     | 4.826 4.871 4.925 4.987 4.889 5.115 4.894 4.908 | 5.277 5.237 4.883 5.003 5.288 5.270 5.160 4.839 |
| `tag deep` | 1.059     | 4.041 4.334 4.424 4.298 4.248 4.302 4.262 3.838 | 4.507 4.556 4.152 4.263 4.666 4.669 4.588 4.089 |
| `tag same` | **1.033** | 0.841 0.853 0.854 0.853 0.847 0.842 0.849 0.770 | 0.888 0.871 0.862 0.858 0.875 0.876 0.878 0.883 |

Unchanged code moved by at most 1.029× there. The set was four processes a
build, and unchanged code moved by up to 1.060× in them, so four more were
run and all eight are read. The two single objects gained what they did in
the second set, but their ranges overlap, so by the rule they did not move in
this set.

## Discussion

A sized write of one object saves a capacity check at each reservation and
the final copy, and pays for the size's tests. For a list, the tests are a
second visit to every element. That visit costs more than it saves
on `tag list`, `tag small` and `tag text` in both modes. It costs least on
`tag wide`, whose long strings make the copy itself larger: that row moved
interpreted, and not in native code.

The same loop over the same elements outside `Packed<T>`, where the tag is a
byte, is what 5.20 takes today. The three lists that hold a string encoded
faster in the scratch buffer packed than unpacked through that loop. This does
not show what the scratch buffer would give an unpacked list, whose write
differs in more than its size. It does show that the earlier result, that a
loop is worth it on an array of tagged unions, was read on another engine
version, machine and shape.

The rows are synthetic, on one machine. No list longer than 64 elements was
timed, and no cursor codec, whose write is not sized.

## Conclusion

An object with a tag bit is sized ahead of its write, except as an element of
an array whose size would take a loop. An object whose region holds only
`boolean`s joins its neighbors' reservation.

## Data

All in [data/tag-bits-sized-ahead/](data/tag-bits-sized-ahead/):

- `trials.tsv`: every trial of the four sets, in calls a second. `reference`
  is `a74c5de`. `change` is `2402c7e` in `native-both-halves`,
  `native-encode` and `interpreted-encode`, and `236c7c5` in
  `native-restricted`.
- `node analyze.cjs` prints the ratios and each process's median.
- `rows.cjs`: the script that wrote the rows into a checkout. Its fixture
  names are the ones above.
