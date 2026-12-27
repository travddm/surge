// The helpers generated code calls (Runtime API 5.1 in docs/specs/runtime-api.md),
// kept out of the package's own exports so that a consumer sees only the API
// meant for it. The transformer imports them from `@rbxts/surge/abi`, the
// subpath that `typesVersions` in package.json maps to this module's `out/abi`.
//
// No //!optimize 2 here, for the reason index.ts gives: this module only
// re-exports.
export { finishWrite, grow } from "./alloc";
export {
	readPackedAxisAngle,
	readPackedMatrix,
	readPackedQuantized,
	writePackedAxisAngle,
	writePackedMatrix,
	writePackedQuantized,
} from "./cframe";
export {
	growLongBuffer,
	growLongCount,
	growLongString,
	readLongCount,
	writeLongBuffer,
	writeLongCount,
	writeLongString,
} from "./count";
export { rotationVector } from "./rotation-vector";
// The type the transformer annotates each closure local of a guard with.
export type { Guards } from "./serializer";
