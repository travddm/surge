/**
 * What a `Field` costs and how it is laid out, read off the IR alone.
 * Nothing here emits or touches emitter state, so both sides answer the
 * same question the same way.
 */
import { FIXED_DATATYPES } from "../datatypes";
import type { ComponentWidths, CountSpec, Field, FieldKey, LengthWidth, NumWidth, ObjectFieldEntry } from "../field";
import { widthRange } from "../field";
import {
	ALLOC_RUN_LOCALS,
	DEFAULT_COMPONENTS,
	DEFAULT_VECTOR2_COMPONENTS,
	PACKED_POSITION_BYTES,
	ROTATION_WIDTHS,
	WIDTH_BYTES,
} from "./constants";

export function tagKeyOf(field: Extract<Field, { kind: "taggedUnion" }>): FieldKey {
	return { name: field.tagKey, numericKey: field.tagKeyNumeric };
}

export interface PackedBit {
	readonly entry: ObjectFieldEntry;
	/** `present`: whether an optional has a value. `value`: a boolean. `tag`: which of a tagged union's two variants. */
	readonly role: "present" | "value" | "tag";
}

/**
 * The fixed width of the count a counted kind writes ahead of its contents,
 * or `undefined` for the variable-length count of an unbranded one (Wire
 * format 6.9 in docs/specs/wire-format.md). Not for the exact form, which
 * writes no count: callers test {@link exactCount} first.
 */
export function countWidth(length: CountSpec | undefined): LengthWidth | undefined {
	return typeof length === "number" ? undefined : length;
}

/**
 * The element or byte count of the exact form, where no count is written
 * at all and both sides use this number, or `undefined` for the counted
 * form. The value has to have exactly this many: a longer one is
 * truncated, and what a shorter one writes depends on its element type
 * (Wire format 6.3, 6.6 and 6.7 in docs/specs/wire-format.md in the surge
 * repo). The type states the length, and only `writeChecks` checks it
 * (Runtime API 3.10 in docs/specs/runtime-api.md).
 */
export function exactCount(length: CountSpec | undefined): number | undefined {
	return typeof length === "number" ? length : undefined;
}

/**
 * The fewest bytes a count of its own costs: none in the exact form, which
 * writes no count, its width's at a fixed width, and one for a
 * variable-length count.
 */
function countBytes(length: CountSpec | undefined): number {
	if (exactCount(length) !== undefined) {
		return 0;
	}
	const width = countWidth(length);
	return width === undefined ? 1 : WIDTH_BYTES[width];
}

/** The widths a `vector3`'s or a `cframe` position's components are stored at, with absence resolved. */
export function componentsOf(widths?: ComponentWidths): ComponentWidths {
	return widths ?? DEFAULT_COMPONENTS;
}

/** The widths a `vector2`'s or a `vector3`'s components are stored at, in `X`, `Y`, `Z` order, with absence resolved. */
export function vectorComponents(field: Extract<Field, { kind: "vector2" | "vector3" }>): readonly NumWidth[] {
	return field.kind === "vector2" ? (field.components ?? DEFAULT_VECTOR2_COMPONENTS) : componentsOf(field.components);
}

export function componentBytes(widths: readonly NumWidth[]): number {
	return widths.reduce((total, width) => total + WIDTH_BYTES[width], 0);
}

/** The widths a `cframe`'s rotation is stored at, in the order its form writes them, with absence resolved. */
export function rotationWidths(field: Extract<Field, { kind: "cframe" }>): readonly NumWidth[] {
	return ROTATION_WIDTHS[field.rotation ?? "Matrix"];
}

/** The bytes a `cframe` outside `Packed<T>` writes: its position, then its rotation. */
export function cframeBytes(field: Extract<Field, { kind: "cframe" }>): number {
	return componentBytes(componentsOf(field.position)) + componentBytes(rotationWidths(field));
}

/** The most bytes a `cframe` inside `Packed<T>` writes: its header, its position and its rotation. */
export function packedCFrameMaxBytes(field: Extract<Field, { kind: "cframe" }>): number {
	return 1 + PACKED_POSITION_BYTES + componentBytes(rotationWidths(field));
}

/** The bytes a `bitSet` writes: one bit per member, rounded up to whole bytes. */
export function bitSetBytes(field: Extract<Field, { kind: "bitSet" }>): number {
	return Math.ceil(field.members.length / 8);
}

/**
 * A lower bound on the bytes `field` reads, used to reject a count no
 * payload of this length could hold. It must never overstate: a bound above
 * what a valid value actually costs would reject that value. Anything whose
 * cost depends on the payload contributes what it cannot avoid writing --
 * a container its count, an optional nothing, a blob nothing -- and a
 * recursive reference contributes nothing at all.
 */
export function minBytes(field: Field): number {
	switch (field.kind) {
		case "num":
			return WIDTH_BYTES[field.width];
		case "bool":
			return field.packed ? 0 : 1;
		case "vector2":
		case "vector3":
			return componentBytes(vectorComponents(field));
		case "color3":
			return 3;
		case "cframe":
			// The packed form's smallest value is its header alone.
			return field.packed ? 1 : cframeBytes(field);
		case "bitSet":
			return bitSetBytes(field);
		case "datatype":
			return FIXED_DATATYPES[field.name].components.reduce(
				(total, component) => total + WIDTH_BYTES[component.width],
				0,
			);
		case "enum":
			return field.members.length <= 256 ? 1 : 2;
		case "literal":
			return field.values.length <= 256 ? 1 : 2;
		case "colorSequence":
		case "numberSequence":
			// The keypoint count, with no keypoints behind it.
			return 1;
		case "str":
		case "buffer":
		case "array":
		case "dict":
			return countBytes(field.length);
		case "tuple":
			return (
				field.fixed.reduce((total, element) => total + minBytes(element), 0) +
				(field.rest === undefined ? 0 : countBytes(field.length))
			);
		case "object":
			// The packed region is left out rather than counted: it is bytes a
			// valid value does read, so leaving it out only lowers the bound.
			// An object whose fields are all packed therefore bounds at zero and
			// falls to the cap, and the bytes its elements read reject the same
			// payloads after it. Counting the region would be tighter and is not worth the
			// risk of counting it differently from the emitter.
			return field.fields.reduce((total, entry) => total + minBytes(entry.field), 0);
		case "taggedUnion":
			// The tag is an index of the same width a `literal` uses, except
			// where the enclosing object's packed region holds it as one bit --
			// which only a direct property of such an object does, so a packed
			// two-variant union elsewhere still reads a byte this leaves out.
			return (
				(field.packed === true && field.variants.length === 2 ? 0 : field.variants.length <= 256 ? 1 : 2) +
				Math.min(
					...field.variants.map((variant) =>
						variant.fields.reduce((total, entry) => total + minBytes(entry.field), 0),
					),
				)
			);
		case "guardedUnion":
			return 1 + Math.min(...field.variants.map((variant) => minBytes(variant)));
		// An `optional` may be absent, a `blob` travels outside the buffer, a
		// `literalConst` is the type itself, and a `recursiveRef` cannot be
		// bounded without walking itself.
		case "optional":
			return field.packed ? 0 : 1;
		case "blob":
		case "literalConst":
		case "recursiveRef":
			return 0;
	}
}

/**
 * The bytes a field always reserves, in one piece, from one
 * `alloc`/`readAlloc` at the start of its emission -- or `undefined`
 * when it reserves nothing of the kind: a size known only at run time
 * (`str`, `buffer`), a reservation around a branch or a loop
 * (`optional`, `array`, `dict`, the sequences, both unions), one made
 * inside a runtime function (a packed `cframe`) or a generated helper
 * (an `object` with a `helperName`, `recursiveRef`), or a side-table
 * entry (`blob`). An inline `object` is the sum of its packed region and
 * its other properties, where those are all fixed-size and the region holds
 * only `boolean`s, optional or not: a presence or a tag there is ahead of a
 * value that varies in size. Inside a run, the region and then each property
 * takes its bytes from the run in turn.
 *
 * Only the fields this admits may share a reservation with their
 * neighbours, because `alloc` order is byte order: anything that
 * reserves for itself in the middle of a run would write its bytes after
 * the run's, and the read side reads them where it put them.
 */
export function fixedBytes(field: Field): number | undefined {
	switch (field.kind) {
		case "num":
			return WIDTH_BYTES[field.width];
		case "bool":
			return 1;
		case "vector2":
		case "vector3":
			return componentBytes(vectorComponents(field));
		case "color3":
			return 3;
		case "cframe":
			return field.packed ? undefined : cframeBytes(field);
		case "bitSet":
			return bitSetBytes(field);
		case "datatype":
			return FIXED_DATATYPES[field.name].components.reduce(
				(total, component) => total + WIDTH_BYTES[component.width],
				0,
			);
		case "enum":
			return field.members.length <= 256 ? 1 : 2;
		case "literal":
			return field.values.length <= 256 ? 1 : 2;
		case "literalConst":
			return 0;
		case "object": {
			if (field.helperName !== undefined) {
				return undefined;
			}
			const bits = packedBits(field.fields);
			if (bits.some((bit) => !isAllPackedBits(bit.entry.field))) {
				return undefined;
			}
			let total = regionBytes(bits);
			for (const entry of field.fields) {
				if (isAllPackedBits(entry.field)) {
					continue;
				}
				const bytes = fixedBytes(entry.field);
				if (bytes === undefined) {
					return undefined;
				}
				total += bytes;
			}
			return total;
		}
		case "tuple": {
			if (field.rest !== undefined) {
				return undefined;
			}
			let total = 0;
			for (const element of field.fixed) {
				const bytes = fixedBytes(element);
				if (bytes === undefined) {
					return undefined;
				}
				total += bytes;
			}
			return total;
		}
		// The kinds the comment above rules out.
		case "str":
		case "buffer":
		case "colorSequence":
		case "numberSequence":
		case "array":
		case "dict":
		case "optional":
		case "taggedUnion":
		case "guardedUnion":
		case "blob":
		case "recursiveRef":
			return undefined;
		default: {
			// A kind added to `Field` with no case above makes this assignment
			// a type error.
			const unhandled: never = field;
			throw new Error(`surge: internal error -- no fixed size rule for ${JSON.stringify(unhandled)}`);
		}
	}
}

/**
 * How many locals `field` declares in an alloc run, in the Luau roblox-ts
 * compiles it to, on whichever side declares more, under the call site's
 * `writeChecks`: the position it takes from the run, and what its write or
 * read binds besides. A nested object declares what the properties it holds
 * at any depth declare, and what its packed region does (`regionLocals`). A
 * field with guards counts one more, the value the read binds to call them
 * on, whatever the flags: the read side's are not passed here, and a run that
 * ends early writes the same bytes.
 */
export function runLocals(field: Field, writeChecks: boolean): number {
	return kindLocals(field, writeChecks) + (field.guards === undefined ? 0 : 1);
}

function kindLocals(field: Field, writeChecks: boolean): number {
	switch (field.kind) {
		case "object":
			return field.fields.reduce(
				(total, entry) =>
					total +
					(isAllPackedBits(entry.field) ? bitGuardLocals(entry.field) : runLocals(entry.field, writeChecks)),
				regionLocals(field.fields),
			);
		case "tuple":
			// What its elements declare: inside a run, a tuple binds nothing and
			// is read into one table constructor.
			return field.fixed.reduce((total, element) => total + runLocals(element, writeChecks), 0);
		case "cframe":
			// The twelve numbers a `Matrix` write takes from `GetComponents`,
			// which `writeChecks` checks as they are.
			if (field.rotation === undefined) {
				return 13;
			}
			// `position`, `axis`, `angle` and `rv` on the write side, and under
			// `writeChecks` each position component of an integer width.
			return 5 + (writeChecks ? checkedComponents(field.position) : 0);
		case "bitSet":
			// The read's set, and one local for each byte it reads.
			return 2 + bitSetBytes(field);
		case "enum":
		case "literal":
			// The read's index, and the item name roblox-ts hoists out of an
			// enum's write.
			return 2;
		case "num":
			// The value `writeChecks` binds to check against its range or its
			// integer width (Transformer 5.14).
			return writeChecks && (field.range !== undefined || widthRange(field.width) !== undefined) ? 2 : 1;
		case "vector2":
		case "vector3":
			// The value the write reads its components from, read once, and under
			// `writeChecks` each component of an integer width.
			return 2 + (writeChecks ? checkedComponents(field.components) : 0);
		case "color3":
			// The value the write reads its components from, read once.
			return 2;
		case "datatype":
			return FIXED_DATATYPES[field.name].components.length > 1 ? 2 : 1;
		// Every other kind counts one local.
		case "bool":
		case "str":
		case "buffer":
		case "colorSequence":
		case "numberSequence":
		case "array":
		case "dict":
		case "optional":
		case "literalConst":
		case "taggedUnion":
		case "guardedUnion":
		case "blob":
		case "recursiveRef":
			return 1;
	}
}

/**
 * How many locals the packed region of an object of `fields` declares in a
 * run: its position, and besides it, on the read side each byte that
 * `readPackedBytes` binds, and on the write side the object's value alone.
 * The read stops binding bytes at `LOCALS_PER_BLOCK`, which this need not
 * say: a region that long is past what a run holds either way.
 */
function regionLocals(fields: ReadonlyArray<ObjectFieldEntry>): number {
	const bytes = regionBytes(packedBits(fields));
	return bytes === 0 ? 0 : 1 + bytes;
}

/** The local the read binds a property's value to where the packed region holds all of it and it has guards. */
function bitGuardLocals(field: Field): number {
	return field.guards !== undefined || (field.kind === "optional" && field.inner.guards !== undefined) ? 1 : 0;
}

/**
 * Whether `field` writes a blob anywhere in it. A recursion helper's fields
 * are not followed: a shape that has one keeps the blob channel's state in
 * its closure whatever it holds (Transformer 5.9 in docs/specs/transformer.md
 *).
 */
export function holdsBlob(field: Field): boolean {
	switch (field.kind) {
		case "blob":
			return true;
		case "object":
			return field.fields.some((entry) => holdsBlob(entry.field));
		case "array":
			return holdsBlob(field.element);
		case "tuple":
			return field.fixed.some(holdsBlob) || (field.rest !== undefined && holdsBlob(field.rest));
		case "dict":
			return holdsBlob(field.key) || (field.value !== undefined && holdsBlob(field.value));
		case "optional":
			return holdsBlob(field.inner);
		case "taggedUnion":
			return field.variants.some((variant) => variant.fields.some((entry) => holdsBlob(entry.field)));
		case "guardedUnion":
			return field.variants.some(holdsBlob);
		// A kind that holds no other field, and a `recursiveRef`, which is not
		// followed.
		case "num":
		case "bool":
		case "str":
		case "vector2":
		case "buffer":
		case "datatype":
		case "vector3":
		case "cframe":
		case "color3":
		case "colorSequence":
		case "numberSequence":
		case "enum":
		case "bitSet":
		case "literalConst":
		case "literal":
		case "recursiveRef":
			return false;
	}
}

/**
 * Whether an object in `field`, at any depth, holds a tagged union's tag as a
 * bit of its packed region. A recursion helper's fields and a `recursiveRef`
 * are not followed: nothing sizes a shape that holds one.
 */
export function holdsTagBit(field: Field): boolean {
	switch (field.kind) {
		case "object":
			return field.helperName === undefined && holdsTagBitIn(field.fields);
		case "array":
			return holdsTagBit(field.element);
		case "tuple":
			return field.fixed.some(holdsTagBit) || (field.rest !== undefined && holdsTagBit(field.rest));
		case "optional":
			return holdsTagBit(field.inner);
		case "taggedUnion":
			return field.variants.some((variant) => holdsTagBitIn(variant.fields));
		case "guardedUnion":
			return field.variants.some(holdsTagBit);
		// A dictionary and a `recursiveRef`, which nothing sizes either, and the
		// kinds that hold no other field.
		case "dict":
		case "num":
		case "bool":
		case "str":
		case "vector2":
		case "buffer":
		case "datatype":
		case "vector3":
		case "cframe":
		case "color3":
		case "colorSequence":
		case "numberSequence":
		case "enum":
		case "bitSet":
		case "literalConst":
		case "literal":
		case "blob":
		case "recursiveRef":
			return false;
	}
}

function holdsTagBitIn(fields: ReadonlyArray<ObjectFieldEntry>): boolean {
	return packedBits(fields).some((bit) => bit.role === "tag") || fields.some((entry) => holdsTagBit(entry.field));
}

/** How many components of `widths` are of an integer width, which `writeChecks` binds to check. */
function checkedComponents(widths: readonly NumWidth[] | undefined): number {
	return widths === undefined ? 0 : widths.filter((width) => widthRange(width) !== undefined).length;
}

/**
 * The bytes each element of an array reserves when one reservation covers
 * all of them, or `undefined`: an element without a constant size, one of
 * zero bytes, or one that declares more locals than a run holds. Each
 * element is a run, so the bound on a run applies to it, and an element past
 * the bound reserves on its own, where its fields can be emitted in blocks.
 */
export function elementBytes(element: Field, writeChecks: boolean): number | undefined {
	const bytes = fixedBytes(element);
	return bytes === undefined || bytes === 0 || runLocals(element, writeChecks) > ALLOC_RUN_LOCALS ? undefined : bytes;
}

/**
 * Splits `entries` into the groups one reservation can cover: a maximal
 * run of neighbours `shareable` accepts, or a single entry it does not.
 * A run of one is returned as a group of one, so the caller emits it the
 * way it always did. A run declares at most `ALLOC_RUN_LOCALS` locals,
 * counted by `runLocals` through `fieldOf`, so that it always fits in a block.
 */
export function allocRuns<T>(
	entries: ReadonlyArray<T>,
	shareable: (entry: T) => boolean,
	fieldOf: (entry: T) => Field,
	writeChecks: boolean,
): Array<Array<T>> {
	const groups: Array<Array<T>> = [];
	let lastLocals = 0;
	for (const entry of entries) {
		const last = groups[groups.length - 1];
		const locals = runLocals(fieldOf(entry), writeChecks);
		if (last !== undefined && lastLocals + locals <= ALLOC_RUN_LOCALS && shareable(entry) && shareable(last[0])) {
			last.push(entry);
			lastLocals += locals;
		} else {
			groups.push([entry]);
			lastLocals = locals;
		}
	}
	return groups;
}

/**
 * The locals a `str` or a `buffer` declares beside a run it joins: its value
 * and its length, its reservation's position in each form of its count, and
 * the run's start.
 */
const JOINED_STRING_LOCALS = 5;

/**
 * The bytes of `run`, fixed-size fields next to `str`, that `str`'s
 * reservation joins (Transformer 5.19), or `undefined` where it joins none:
 * `str` is not a `str` or a `buffer` that writes a count, the run holds no
 * bytes, or the two declare more locals than a run holds, so that they fit
 * in one block. `leadBytes` is a union variant's index at the head of the
 * run. The caller has checked that each of `run` can share a reservation.
 */
export function joinedRunBytes(
	str: Field,
	run: ReadonlyArray<Field>,
	writeChecks: boolean,
	leadBytes = 0,
): number | undefined {
	if ((str.kind !== "str" && str.kind !== "buffer") || exactCount(str.length) !== undefined) {
		return undefined;
	}
	let bytes = leadBytes;
	let locals = JOINED_STRING_LOCALS + (leadBytes > 0 ? 1 : 0);
	for (const field of run) {
		const each = fixedBytes(field);
		if (each === undefined) {
			return undefined;
		}
		bytes += each;
		locals += runLocals(field, writeChecks);
	}
	return bytes === 0 || locals > ALLOC_RUN_LOCALS ? undefined : bytes;
}

/**
 * The bits of an object's packed region, in wire order. Both sides build
 * the region from this one list, so the bit order cannot differ between
 * them. A packed `boolean` is one value bit. A packed `optional` is one
 * presence bit, and an optional packed `boolean` is a presence bit and a
 * value bit with no bytes of its own. A packed tagged union with two
 * variants is one tag bit, set for the second variant.
 */
export function packedBits(fields: ReadonlyArray<ObjectFieldEntry>): PackedBit[] {
	const bits: PackedBit[] = [];
	for (const entry of fields) {
		const field = entry.field;
		if (field.kind === "bool" && field.packed) {
			bits.push({ entry, role: "value" });
		} else if (field.kind === "optional" && field.packed) {
			bits.push({ entry, role: "present" });
			if (field.inner.kind === "bool" && field.inner.packed) {
				bits.push({ entry, role: "value" });
			}
		} else if (field.kind === "taggedUnion" && field.packed && field.variants.length === 2) {
			bits.push({ entry, role: "tag" });
		}
	}
	return bits;
}

/** The bytes of a packed region that holds `bits`: none where it holds no bit. */
export function regionBytes(bits: ReadonlyArray<PackedBit>): number {
	return Math.ceil(bits.length / 8);
}

/** Whether the packed region holds all of this field, so it writes nothing in the field sequence. */
export function isAllPackedBits(field: Field): boolean {
	if (field.kind === "bool") {
		return field.packed;
	}
	return field.kind === "optional" && field.packed && field.inner.kind === "bool" && field.inner.packed;
}
