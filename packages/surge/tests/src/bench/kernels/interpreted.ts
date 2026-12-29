//!optimize 2
/**
 * The arithmetic kernel of `native.ts`, in a module that does not ask for
 * native code (bench/code-kind.ts compares the two). Their bodies must stay
 * the same.
 */
export function interpretedKernel(iterations: number): number {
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
