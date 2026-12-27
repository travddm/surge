# Scoped speed run

Written by `mise run bench:speed:only`; do not edit by hand.

Scoped to 5 rows by the patterns cframe, with every column, timing
encode and decode, in one run.

The run:

- Date: 2026-12-27
- Roblox: 0.751.0.7511605
- Machine: Intel(R) Core(TM) Ultra 9 290HX Plus, 24 threads, win32 10.0.26300
- Runs: 1, back to back
- Commit: ff981e5
- roblox-ts: 3.0.0
- @rbxts/flamework-binary-serializer: 0.7.0
- @rbxts/serio: 1.2.7
- @flamework-experimental/core: 2.0.0-alpha.8
- Blink: 0.18.8

## Encode throughput

| Fixture                             | surge        | surge (cursor) | fbs        | serio       | flamework2 | blink      | baseline   |
| ----------------------------------- | ------------ | -------------- | ---------- | ----------- | ---------- | ---------- | ---------- |
| CFrame array                        | 403.3k ±3%   | 633.3k ±1%     | 222.5k ±2% | 20.9k ±2%   | 367.7k ±2% | 279.2k ±5% | 378.3k ±5% |
| CFrame array (packed, axis-aligned) | 459.5k ±0.6% | 508.4k ±1%     | 45.7k ±1%  | 6.9k ±0.5%  | —          | —          | —          |
| CFrame array (packed, arbitrary)    | 266.8k ±0.6% | 368.0k ±1%     | 44.5k ±3%  | 6.9k ±0.4%  | —          | —          | —          |
| CFrame array (axis-angle)           | 480.2k ±1%   | 650.1k ±3%     | 222.1k ±1% | 20.9k ±2%   | —          | —          | —          |
| CFrame array (quantized)            | 508.7k ±2%   | 615.5k ±2%     | 220.5k ±2% | 20.9k ±0.7% | —          | —          | —          |

## Encode time per value

| Fixture                             | surge   | surge (cursor) | fbs     | serio   | flamework2 | blink   | baseline |
| ----------------------------------- | ------- | -------------- | ------- | ------- | ---------- | ------- | -------- |
| CFrame array                        | 2.48 µs | 1.58 µs        | 4.49 µs | 47.8 µs | 2.72 µs    | 3.58 µs | 2.64 µs  |
| CFrame array (packed, axis-aligned) | 2.18 µs | 1.97 µs        | 21.9 µs | 144 µs  | —          | —       | —        |
| CFrame array (packed, arbitrary)    | 3.75 µs | 2.72 µs        | 22.5 µs | 146 µs  | —          | —       | —        |
| CFrame array (axis-angle)           | 2.08 µs | 1.54 µs        | 4.50 µs | 47.9 µs | —          | —       | —        |
| CFrame array (quantized)            | 1.97 µs | 1.62 µs        | 4.54 µs | 47.9 µs | —          | —       | —        |

## Encode against surge

| Fixture                             | surge (cursor) | fbs   | serio | flamework2 | blink | baseline |
| ----------------------------------- | -------------- | ----- | ----- | ---------- | ----- | -------- |
| CFrame array                        | 1.57×          | 0.55× | 0.05× | 0.91×      | 0.69× | 0.94×    |
| CFrame array (packed, axis-aligned) | 1.11×          | 0.10× | 0.02× | —          | —     | —        |
| CFrame array (packed, arbitrary)    | 1.38×          | 0.17× | 0.03× | —          | —     | —        |
| CFrame array (axis-angle)           | 1.35×          | 0.46× | 0.04× | —          | —     | —        |
| CFrame array (quantized)            | 1.21×          | 0.43× | 0.04× | —          | —     | —        |

## Decode throughput

| Fixture                             | surge        | surge (cursor) | surge (readChecks) | fbs        | serio       | flamework2 | blink      | baseline   |
| ----------------------------------- | ------------ | -------------- | ------------------ | ---------- | ----------- | ---------- | ---------- | ---------- |
| CFrame array                        | 368.3k ±9%   | 367.8k ±4%     | 365.2k ±7%         | 157.2k ±6% | 38.5k ±0.5% | 363.4k ±3% | 136.1k ±2% | 365.4k ±4% |
| CFrame array (packed, axis-aligned) | 390.7k ±12%† | 403.6k ±3%     | 373.0k ±4%         | 141.7k ±3% | 33.8k ±0.7% | —          | —          | —          |
| CFrame array (packed, arbitrary)    | 295.4k ±1%   | 298.1k ±4%     | 276.9k ±4%         | 143.4k ±5% | 33.3k ±2%   | —          | —          | —          |
| CFrame array (axis-angle)           | 296.6k ±4%   | 289.7k ±10%    | 302.1k ±4%         | 157.4k ±3% | 38.5k ±2%   | —          | —          | —          |
| CFrame array (quantized)            | 289.9k ±4%   | 281.4k ±4%     | 283.2k ±3%         | 153.7k ±4% | 38.5k ±3%   | —          | —          | —          |

## Decode time per value

| Fixture                             | surge    | surge (cursor) | surge (readChecks) | fbs     | serio   | flamework2 | blink   | baseline |
| ----------------------------------- | -------- | -------------- | ------------------ | ------- | ------- | ---------- | ------- | -------- |
| CFrame array                        | 2.72 µs  | 2.72 µs        | 2.74 µs            | 6.36 µs | 26.0 µs | 2.75 µs    | 7.35 µs | 2.74 µs  |
| CFrame array (packed, axis-aligned) | 2.56 µs† | 2.48 µs        | 2.68 µs            | 7.06 µs | 29.5 µs | —          | —       | —        |
| CFrame array (packed, arbitrary)    | 3.39 µs  | 3.35 µs        | 3.61 µs            | 6.98 µs | 30.0 µs | —          | —       | —        |
| CFrame array (axis-angle)           | 3.37 µs  | 3.45 µs        | 3.31 µs            | 6.35 µs | 26.0 µs | —          | —       | —        |
| CFrame array (quantized)            | 3.45 µs  | 3.55 µs        | 3.53 µs            | 6.51 µs | 26.0 µs | —          | —       | —        |

## Decode against surge

| Fixture                             | surge (cursor) | surge (readChecks) | fbs    | serio  | flamework2 | blink | baseline |
| ----------------------------------- | -------------- | ------------------ | ------ | ------ | ---------- | ----- | -------- |
| CFrame array                        | 1.00×          | 0.99×              | 0.43×  | 0.10×  | 0.99×      | 0.37× | 0.99×    |
| CFrame array (packed, axis-aligned) | 1.03×†         | 0.95×†             | 0.36×† | 0.09×† | —          | —     | —        |
| CFrame array (packed, arbitrary)    | 1.01×          | 0.94×              | 0.49×  | 0.11×  | —          | —     | —        |
| CFrame array (axis-angle)           | 0.98×          | 1.02×              | 0.53×  | 0.13×  | —          | —     | —        |
| CFrame array (quantized)            | 0.97×          | 0.98×              | 0.53×  | 0.13×  | —          | —     | —        |
