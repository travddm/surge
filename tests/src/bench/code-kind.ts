//!optimize 2
import { interpretedKernel } from "./kernels/interpreted";
import { nativeKernel } from "./kernels/native";

/** Whether the engine runs a `--!native` module as native code or interprets it like any other. */
export type CodeKind = "native" | "interpreted";

/** What {@link measureCodeKind} found. */
export interface CodeMeasurement {
	readonly kind: CodeKind;
	/** How many times as fast the kernel ran in the module with `--!native`. */
	readonly ratio: number;
	/** The engine's `LuauCodegen` flag, or `unknown` where this process may not read it. */
	readonly flag: string;
}

/**
 * The ratio from which the modules count as native. Interpreted, both kernels
 * are the same bytecode and the ratio is 1; a loop of nothing but arithmetic
 * is where native code gains the most, so the two cases are far apart.
 */
const NATIVE_RATIO = 1.5;
/** Timed calls of each kernel. The fastest counts, so that a pause in one does not. */
const PASSES = 9;
/** Loop iterations per call: milliseconds of work, far above the clock's resolution. */
const ITERATIONS = 500_000;

/** The one method this reads of the engine's global settings, which @rbxts/types does not declare. */
declare function settings(): { GetFFlag(name: string): boolean };

function seconds(kernel: (iterations: number) => number): number {
	const start = os.clock();
	kernel(ITERATIONS);
	return os.clock() - start;
}

/**
 * Times one arithmetic kernel in a module with `--!native` and in one
 * without. The timing decides and the flag does not: `--!native` is a
 * request, which Studio ignores without a warning where native code is off,
 * and the flag says what was configured rather than what ran.
 */
export function measureCodeKind(): CodeMeasurement {
	let native = math.huge;
	let interpreted = math.huge;
	for (const _ of $range(1, PASSES)) {
		native = math.min(native, seconds(nativeKernel));
		interpreted = math.min(interpreted, seconds(interpretedKernel));
	}

	const ratio = interpreted / native;
	const [read, flag] = pcall(() => settings().GetFFlag("LuauCodegen"));
	return {
		kind: ratio >= NATIVE_RATIO ? "native" : "interpreted",
		ratio,
		flag: read ? tostring(flag) : "unknown",
	};
}
