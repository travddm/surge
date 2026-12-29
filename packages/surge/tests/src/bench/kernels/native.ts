//!native
//!optimize 2
/**
 * The arithmetic kernel of `interpreted.ts`, in a module that asks for native
 * code (bench/code-kind.ts compares the two). A file directive covers a whole
 * module, so the two need a module each, and their bodies must stay the same.
 *
 * The four sums do not depend on each other. In a loop with one sum, each
 * operation waits for the one before it in either kind of code, which hides
 * most of what native code saves and puts the ratio close to the limit.
 */
export function nativeKernel(iterations: number): number {
	let a = 0;
	let b = 0;
	let c = 0;
	let d = 0;
	for (const index of $range(1, iterations)) {
		a += index * 0.5;
		b -= index * 0.25;
		c += index * 0.125;
		d -= index * 0.75;
	}
	return a + b + c + d;
}
