/**
 * The size of what `serialize` writes, for a shape it can size from its value
 * before writing it (Transformer 5.20 in docs/specs/transformer.md). Such a
 * shape's `serialize` creates its result at this size and
 * writes into it, with no scratch buffer, no capacity check and no copy.
 *
 * The size is an expression over the value, and, for an array of unions, a
 * loop over its elements that adds each one's bytes to a local ahead of that
 * expression. A union's size is its variants' sizes, chosen by the tests its
 * write makes, and a tagged union's tag is read once for those tests, as the
 * write reads it. The locals the write binds outside a loop or a branch, the
 * size binds ahead of the result instead, and reads the value through them;
 * the write then reads the same locals (`SizeBinding` in context.ts). What
 * the size reads inside a loop or a branch, the write reads again.
 */
import type ts from "typescript";

import type { CountSpec, Field, ObjectFieldEntry } from "../field";
import { LOCALS_PER_BLOCK, TERMS_PER_SUM, WIDTH_BYTES } from "./constants";
import type { EmitContext, SizeBinding } from "./context";
import {
	countWidth,
	exactCount,
	fixedBytes,
	holdsBlob,
	holdsTagBit,
	isAllPackedBits,
	packedBits,
	regionBytes,
	tagKeyOf,
} from "./layout";
import { fieldToTypeNode, objectShapeTypeNode } from "./types";
import { guardFor, isLocal, literalCheck, severalEnums } from "./write";

/** A constant number of bytes, plus terms read from the value, plus loops that add to the total. */
interface Size {
	readonly constant: number;
	readonly terms: ReadonlyArray<ts.Expression>;
	/**
	 * Statements that run before the terms are added to the {@link Total}: the
	 * loops that add to it, and, inside a loop or a branch, the locals its terms
	 * read. Outside one, `exactSize` reads the terms ahead of these statements,
	 * so a term there reads only what the size's `Bindings` bind.
	 */
	readonly loops: ReadonlyArray<ts.Statement>;
}

const EMPTY: Size = { constant: 0, terms: [], loops: [] };

/** The local that the loops of one size add to, declared once a loop needs it. */
interface Total {
	id: ts.Identifier | undefined;
}

/**
 * The locals one size binds ahead of the result, and the statements that bind
 * them. Each stays live to the end of `serialize`, where the write's own
 * binding could have ended with a block (Transformer 5.8), so a size binds at
 * most `LOCALS_PER_BLOCK` and reads the value's path for the rest.
 */
interface Bindings {
	readonly statements: ts.Statement[];
	readonly byPath: Map<string, SizeBinding>;
	locals: number;
}

/**
 * A loop's body, and a branch inside one. A size there binds nothing ahead of
 * the result, as in any loop or branch, but reads a variable-length count's
 * length into a local of the loop's own (`countOnce`).
 */
interface LoopBody {
	readonly loopBody: true;
}
const LOOP_BODY: LoopBody = { loopBody: true };

/** Where a size is read: ahead of the result, in a loop's body, or in a branch outside any loop. */
type Scope = Bindings | LoopBody | undefined;

/** The scope of a branch inside `scope`: still a loop's body inside one, and otherwise no bindings. */
function branchOf(scope: Scope): LoopBody | undefined {
	return scope !== undefined && "loopBody" in scope ? LOOP_BODY : undefined;
}

/**
 * The size `serialize` creates its result at, the statements that must run
 * before it is read, and the locals those statements bind for the write.
 */
export interface ExactSize {
	readonly statements: ReadonlyArray<ts.Statement>;
	readonly size: ts.Expression;
	readonly bindings: ReadonlyMap<string, SizeBinding>;
}

/** The bytes `field` writes from `value`, or `undefined` when the value cannot be sized ahead of the write. */
export function exactSize(ctx: EmitContext, field: Field, value: ts.Expression): ExactSize | undefined {
	const total: Total = { id: undefined };
	const bindings: Bindings = { statements: [], byPath: new Map(), locals: 0 };
	const size = ctx.tentatively(() => measure(ctx, field, value, total, bindings));
	if (size === undefined) {
		return undefined;
	}
	if (total.id === undefined) {
		return { statements: bindings.statements, size: sum(ctx, size), bindings: bindings.byPath };
	}
	const f = ctx.factory;
	const declaration = f.createVariableStatement(
		undefined,
		f.createVariableDeclarationList(
			[f.createVariableDeclaration(total.id, undefined, undefined, sum(ctx, size))],
			ctx.ts_.NodeFlags.Let,
		),
	);
	return {
		statements: [...bindings.statements, declaration, ...size.loops],
		size: total.id,
		bindings: bindings.byPath,
	};
}

/**
 * The bytes every value of `field` writes, where that does not depend on the
 * value, and `undefined` otherwise: the exact size when it reads nothing of
 * the value. A cursor codec's `size` (Runtime API 3). The
 * names and locals the measure takes are given back either way.
 */
export function constantSize(ctx: EmitContext, field: Field): number | undefined {
	let result: number | undefined;
	ctx.tentatively(() => {
		const size = measure(ctx, field, ctx.factory.createIdentifier("value"), { id: undefined }, undefined);
		result = size === undefined || readsValue(size) ? undefined : size.constant;
		return undefined;
	});
	return result;
}

/**
 * At most how many blobs `field` appends from `value`, for the list
 * `serialize` returns to be created at that length; or `undefined` where only
 * a loop could say. It reads the value through the locals the size bound. An
 * optional whose count is a constant counts as present, so the list may be
 * created longer than it ends: a `nil` is not stored either way.
 */
export function blobCount(ctx: EmitContext, field: Field, value: ts.Expression): ts.Expression | undefined {
	const count = countBlobs(ctx, field, value);
	return count === undefined || (!readsValue(count) && count.constant === 0) ? undefined : sum(ctx, count);
}

function countBlobs(ctx: EmitContext, field: Field, value: ts.Expression): Size | undefined {
	if (!holdsBlob(field)) {
		return EMPTY;
	}
	const f = ctx.factory;
	switch (field.kind) {
		case "blob":
			return constant(1);
		case "optional": {
			const opt = ctx.boundBySize(value)?.value ?? value;
			return countPresent(ctx, opt, countBlobs(ctx, field.inner, f.createNonNullExpression(opt)));
		}
		case "object": {
			const obj = ctx.boundBySize(value)?.value ?? value;
			let size = EMPTY;
			for (const entry of field.fields) {
				const one = countBlobs(ctx, entry.field, ctx.propertyAccess(obj, entry));
				if (one === undefined) {
					return undefined;
				}
				size = add(size, one);
			}
			return size;
		}
		case "array": {
			// Each element's count must not depend on the element, so the
			// placeholder it is read through is never emitted.
			const each = countBlobs(ctx, field.element, f.createIdentifier("_"));
			if (each === undefined || readsValue(each)) {
				return undefined;
			}
			const exact = exactCount(field.length);
			if (exact !== undefined) {
				return constant(exact * each.constant);
			}
			const bound = ctx.boundBySize(value);
			const count = bound?.len ?? ctx.sizeOf(bound?.value ?? value);
			return {
				constant: 0,
				terms: [
					each.constant === 1
						? count
						: f.createBinaryExpression(count, ctx.ts_.SyntaxKind.AsteriskToken, ctx.num(each.constant)),
				],
				loops: [],
			};
		}
		default:
			return undefined;
	}
}

/** The blobs of an optional's value: `count`, behind a test that `value` is there where `count` reads it. */
function countPresent(ctx: EmitContext, value: ts.Expression, count: Size | undefined): Size | undefined {
	if (count === undefined || !readsValue(count)) {
		return count;
	}
	const f = ctx.factory;
	const isPresent = f.createBinaryExpression(
		value,
		ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
		f.createIdentifier("undefined"),
	);
	return {
		constant: 0,
		terms: [f.createConditionalExpression(isPresent, undefined, sum(ctx, count), undefined, ctx.num(0))],
		loops: [],
	};
}

/**
 * Binds `value` to a local ahead of the result, and, given `len`, its length
 * to a second one, as the write would bind them. `undefined` where the size
 * binds nothing: `bindings` is absent inside a loop or a branch, where the
 * write binds its own each time it runs.
 */
function bind(
	ctx: EmitContext,
	bindings: Scope,
	base: string,
	value: ts.Expression,
	len?: (local: ts.Identifier) => ts.Expression,
): SizeBinding | undefined {
	const key = ctx.pathKey(value);
	const locals = len === undefined ? 1 : 2;
	if (
		bindings === undefined ||
		"loopBody" in bindings ||
		key === undefined ||
		bindings.locals + locals > LOCALS_PER_BLOCK
	) {
		return undefined;
	}
	const local = ctx.fresh(base);
	bindings.statements.push(ctx.constStatement(local, value));
	let length: ts.Identifier | undefined;
	if (len !== undefined) {
		length = ctx.fresh("len");
		bindings.statements.push(ctx.constStatement(length, len(local)));
	}
	bindings.locals += locals;
	const binding: SizeBinding = { value: local, len: length };
	bindings.byPath.set(key, binding);
	return binding;
}

function measure(
	ctx: EmitContext,
	field: Field,
	value: ts.Expression,
	total: Total,
	bindings: Scope,
): Size | undefined {
	const fixed = fixedBytes(field);
	if (fixed !== undefined) {
		return constant(fixed);
	}
	switch (field.kind) {
		case "str":
			return counted(ctx, bindings, field.length, value, "s", (s) => ctx.sizeOf(s));
		case "buffer":
			return counted(ctx, bindings, field.length, value, "src", (src) => ctx.bufferCall("len", [src]));
		case "blob":
			return EMPTY;
		case "object":
			return field.helperName === undefined
				? measureObject(ctx, field.fields, value, total, bindings)
				: undefined;
		case "optional": {
			// A flag byte, and the value's own bytes when it is there.
			const present = whenPresent(ctx, field.inner, value, total, bindings);
			return present === undefined ? undefined : add(constant(1), present);
		}
		case "array":
			return measureArray(ctx, field, value, total, bindings);
		case "tuple": {
			const tup = bind(ctx, bindings, "tup", value)?.value ?? value;
			let size = EMPTY;
			for (const [i, element] of field.fixed.entries()) {
				const one = measure(
					ctx,
					element,
					ctx.factory.createElementAccessExpression(tup, ctx.num(i)),
					total,
					bindings,
				);
				if (one === undefined) {
					return undefined;
				}
				size = add(size, one);
			}
			if (field.rest === undefined) {
				return size;
			}
			const bytes = constantBytes(ctx, field.rest, total);
			if (bytes === undefined) {
				return undefined;
			}
			const count = ctx.factory.createBinaryExpression(
				ctx.sizeOf(tup),
				ctx.ts_.SyntaxKind.MinusToken,
				ctx.num(field.fixed.length),
			);
			return add(size, elements(ctx, bindings, field.length, count, bytes));
		}
		case "taggedUnion":
			return measureTaggedUnion(ctx, field, value, total, bindings, indexBytes(field.variants.length));
		case "guardedUnion":
			return measureUnion(
				ctx,
				field.variants.map((variant) => ({
					check: () => guardFor(ctx, variant, value, severalEnums(field.variants)),
					size: measure(
						ctx,
						variant,
						ctx.castTo(value, fieldToTypeNode(ctx, variant)),
						total,
						branchOf(bindings),
					),
				})),
				total,
				indexBytes(field.variants.length),
			);
		default:
			return undefined;
	}
}

/** The bytes a union of `count` variants writes its index in. */
function indexBytes(count: number): number {
	return count <= 256 ? 1 : 2;
}

/**
 * A tagged union's size, its variants chosen by its tag. `index` is the
 * bytes of its index, which are none where the enclosing object's packed
 * region holds the tag as one bit.
 */
function measureTaggedUnion(
	ctx: EmitContext,
	field: Extract<Field, { kind: "taggedUnion" }>,
	value: ts.Expression,
	total: Total,
	bindings: Scope,
	index: number,
): Size | undefined {
	const sizes = field.variants.map((variant) =>
		measureObject(
			ctx,
			variant.fields,
			ctx.castTo(value, objectShapeTypeNode(ctx, variant.fields)),
			total,
			branchOf(bindings),
		),
	);
	const tag = readTag(ctx, bindings, ctx.propertyAccess(value, tagKeyOf(field)), sizes);
	const union = measureUnion(
		ctx,
		field.variants.map((variant, i) => ({
			check: () => literalCheck(ctx, tag.value, variant.tagValue),
			size: sizes[i],
		})),
		total,
		index,
	);
	return union === undefined ? undefined : add(tag.size, union);
}

/**
 * The `index` bytes of a union's index, and the bytes of the variant the write
 * picks: the write's own tests, in its order, each choosing its variant's
 * size, and the last variant's size when none passes. The tests are a tag's
 * comparisons or a guarded union's guards, which the write evaluates again.
 */
function measureUnion(
	ctx: EmitContext,
	variants: ReadonlyArray<{ readonly check: () => ts.Expression; readonly size: Size | undefined }>,
	total: Total,
	index: number,
): Size | undefined {
	const f = ctx.factory;
	const sizes: Size[] = [];
	for (const variant of variants) {
		if (variant.size === undefined) {
			return undefined;
		}
		sizes.push(variant.size);
	}
	if (oneConstant(sizes)) {
		return add(constant(index), constant(sizes[0].constant));
	}
	const last = sizes.length - 1;
	if (sizes.every((size) => size.loops.length === 0)) {
		let chosen = sum(ctx, sizes[last]);
		for (let i = last - 1; i >= 0; i--) {
			chosen = f.createConditionalExpression(
				variants[i].check(),
				undefined,
				sum(ctx, sizes[i]),
				undefined,
				chosen,
			);
		}
		return add(constant(index), { constant: 0, terms: [f.createParenthesizedExpression(chosen)], loops: [] });
	}
	let chain: ts.Statement = f.createBlock(addTo(ctx, total, sizes[last]), true);
	for (let i = last - 1; i >= 0; i--) {
		chain = f.createIfStatement(variants[i].check(), f.createBlock(addTo(ctx, total, sizes[i]), true), chain);
	}
	return add(constant(index), { constant: 0, terms: [], loops: [chain] });
}

/** Whether every one of `sizes` is the same constant, so a union of them tests nothing. */
function oneConstant(sizes: ReadonlyArray<Size>): boolean {
	return sizes.every((size) => !readsValue(size) && size.constant === sizes[0].constant);
}

/**
 * The tag a tagged union's size compares, read once into a local when the
 * size compares it more than once, as its write reads it (Transformer 5.25).
 * Outside a loop or a branch, the local is one of the size's `bindings`, which
 * the write reads instead of its own. Inside one, it is declared ahead of the
 * comparisons, and the write reads the tag again.
 */
function readTag(
	ctx: EmitContext,
	bindings: Scope,
	tag: ts.Expression,
	sizes: ReadonlyArray<Size | undefined>,
): { readonly value: ts.Expression; readonly size: Size } {
	// The size compares the tag for each variant but the last, and not at all
	// when the variants are one constant size.
	const known = sizes.filter((size) => size !== undefined);
	if (sizes.length < 3 || known.length < sizes.length || oneConstant(known)) {
		return { value: tag, size: EMPTY };
	}
	if (bindings !== undefined && !("loopBody" in bindings)) {
		return { value: bind(ctx, bindings, "tag", tag)?.value ?? tag, size: EMPTY };
	}
	const local = ctx.fresh("tag");
	return { value: local, size: { constant: 0, terms: [], loops: [ctx.constStatement(local, tag)] } };
}

/**
 * An array's count, and its elements: their count times their size when
 * that size is the same for each, and otherwise, for an element that is a
 * union, an object or an array, a loop over them, as the write's own. A loop measured
 * slower than the scratch buffer for an array of strings (docs/research/
 * exact-sizing-with-loops.md), so an array of any other
 * element that varies in size is not sized, and neither is the exact form,
 * whose write reads by index up to its length rather than iterating. Nor is
 * an array that takes a loop and holds a tag bit in its elements at any
 * depth: its loop measured slower than the scratch buffer too.
 */
function measureArray(
	ctx: EmitContext,
	field: Extract<Field, { kind: "array" }>,
	value: ts.Expression,
	total: Total,
	bindings: Scope,
): Size | undefined {
	if (exactCount(field.length) !== undefined) {
		const bytes = constantBytes(ctx, field.element, total);
		return bytes === undefined ? undefined : elements(ctx, bindings, field.length, ctx.sizeOf(value), bytes);
	}
	// A variable-length count reads the array's length more than once, so the
	// length is bound with the array, and the write reads both.
	const bound = bind(
		ctx,
		bindings,
		"arr",
		value,
		countWidth(field.length) === undefined ? (local) => ctx.sizeOf(local) : undefined,
	);
	const arr = bound?.value ?? value;
	const count = bound?.len ?? ctx.sizeOf(arr);
	const bytes = fixedBytes(field.element);
	if (bytes !== undefined) {
		return elements(ctx, bindings, field.length, count, bytes);
	}
	const item = ctx.fresh("item");
	const element = measure(ctx, field.element, item, total, LOOP_BODY);
	if (element === undefined) {
		return undefined;
	}
	if (!readsValue(element)) {
		return elements(ctx, bindings, field.length, count, element.constant);
	}
	if (
		(field.element.kind !== "taggedUnion" &&
			field.element.kind !== "guardedUnion" &&
			field.element.kind !== "object" &&
			field.element.kind !== "array") ||
		holdsTagBit(field.element)
	) {
		return undefined;
	}
	// The bytes every element writes, such as a union's index, are added once
	// for all of them, ahead of the loop, which adds only what varies.
	return add(elements(ctx, bindings, field.length, count, element.constant), {
		constant: 0,
		terms: [],
		loops: [loopOver(ctx, total, item, arr, { ...element, constant: 0 })],
	});
}

/**
 * An object's packed region, then each property that writes bytes of its own.
 * A packed optional's presence and a packed tagged union's tag are bits of the
 * region, so neither adds a byte of its own. The object is read through the
 * local its write binds (Transformer 5.23), under the write's own condition.
 */
function measureObject(
	ctx: EmitContext,
	fields: ReadonlyArray<ObjectFieldEntry>,
	value: ts.Expression,
	total: Total,
	bindings: Scope,
): Size | undefined {
	if (!isLocal(ctx, value) && fields.length > 1) {
		value = bind(ctx, bindings, "obj", value)?.value ?? value;
	}
	const bits = packedBits(fields);
	let size = constant(regionBytes(bits));
	for (const entry of fields) {
		if (isAllPackedBits(entry.field)) {
			continue;
		}
		const property = ctx.propertyAccess(value, entry);
		const roles = bits.filter((bit) => bit.entry === entry).map((bit) => bit.role);
		let one: Size | undefined;
		if (roles.includes("tag") && entry.field.kind === "taggedUnion") {
			one = measureTaggedUnion(ctx, entry.field, property, total, bindings, 0);
		} else if (roles.includes("present") && entry.field.kind === "optional") {
			one = whenPresent(ctx, entry.field.inner, property, total, bindings);
		} else {
			one = measure(ctx, entry.field, property, total, bindings);
		}
		if (one === undefined) {
			return undefined;
		}
		size = add(size, one);
	}
	return size;
}

/**
 * An optional's value: `value !== undefined ? <inner's bytes> : 0`, or,
 * where its bytes take a loop, that loop inside `if (value !== undefined)`.
 */
function whenPresent(
	ctx: EmitContext,
	inner: Field,
	value: ts.Expression,
	total: Total,
	scope: Scope,
): Size | undefined {
	const f = ctx.factory;
	const counted = presentCounted(ctx, inner, value, scope);
	if (counted !== undefined) {
		return counted;
	}
	const size = measure(ctx, inner, f.createNonNullExpression(value), total, branchOf(scope));
	if (size === undefined) {
		return undefined;
	}
	if (size.constant === 0 && !readsValue(size)) {
		return EMPTY;
	}
	// A value of fixed size is bound ahead of the result, where the size,
	// a packed presence bit and the write would each read its path.
	const tested = readsValue(size) ? value : (bind(ctx, scope, "opt", value)?.value ?? value);
	const isPresent = f.createBinaryExpression(
		tested,
		ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
		f.createIdentifier("undefined"),
	);
	if (size.loops.length > 0) {
		return {
			constant: 0,
			terms: [],
			loops: [f.createIfStatement(isPresent, f.createBlock(addTo(ctx, total, size), true))],
		};
	}
	return {
		constant: 0,
		terms: [f.createConditionalExpression(isPresent, undefined, sum(ctx, size), undefined, ctx.num(0))],
		loops: [],
	};
}

/**
 * An optional `str` or `buffer` with a variable-length count, ahead of the
 * result: its value, and its length or 0 where it is absent, bound once,
 * where the size would read the value's path and its length three times each.
 * The write reads both too: the optional's write binds no value of its own,
 * and the inner write finds the length by the value's local.
 */
function presentCounted(ctx: EmitContext, inner: Field, value: ts.Expression, scope: Scope): Size | undefined {
	if (
		(inner.kind !== "str" && inner.kind !== "buffer") ||
		countWidth(inner.length) !== undefined ||
		exactCount(inner.length) !== undefined ||
		scope === undefined ||
		"loopBody" in scope
	) {
		return undefined;
	}
	const f = ctx.factory;
	const isPresent = (local: ts.Expression) =>
		f.createBinaryExpression(
			local,
			ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
			f.createIdentifier("undefined"),
		);
	const lengthOf = (local: ts.Expression) =>
		inner.kind === "str" ? ctx.sizeOf(local) : ctx.bufferCall("len", [local]);
	const bound = bind(ctx, scope, "opt", value, (local) =>
		f.createConditionalExpression(isPresent(local), undefined, lengthOf(local), undefined, ctx.num(0)),
	);
	if (bound?.len === undefined) {
		return undefined;
	}
	scope.byPath.set(bound.value.text, bound);
	const bytes = add(countSize(ctx, inner.length, bound.len), { constant: 0, terms: [bound.len], loops: [] });
	return {
		constant: 0,
		terms: [
			f.createConditionalExpression(isPresent(bound.value), undefined, sum(ctx, bytes), undefined, ctx.num(0)),
		],
		loops: [],
	};
}

/** `for (const <binding> of <iterable>) { <total> += <each> }`, where `each` is one element's size. */
function loopOver(
	ctx: EmitContext,
	total: Total,
	binding: ts.BindingName,
	iterable: ts.Expression,
	each: Size,
): ts.Statement {
	const f = ctx.factory;
	return f.createForOfStatement(
		undefined,
		f.createVariableDeclarationList([f.createVariableDeclaration(binding)], ctx.ts_.NodeFlags.Const),
		iterable,
		f.createBlock(addTo(ctx, total, each), true),
	);
}

/** `size`'s loops, then `<total> += <the rest of size>`. */
function addTo(ctx: EmitContext, total: Total, size: Size): ts.Statement[] {
	total.id ??= ctx.fresh("size");
	const statements = [...size.loops];
	if (size.constant !== 0 || size.terms.length > 0) {
		statements.push(
			ctx.factory.createExpressionStatement(
				ctx.factory.createBinaryExpression(total.id, ctx.ts_.SyntaxKind.PlusEqualsToken, sum(ctx, size)),
			),
		);
	}
	return statements;
}

/**
 * The bytes `field` writes for every value: its fixed bytes, or a size that
 * reads nothing from the value. An object that holds a blob has the second
 * and not the first, because `fixedBytes` admits no blob into a run.
 */
function constantBytes(ctx: EmitContext, field: Field, total: Total): number | undefined {
	const bytes = fixedBytes(field);
	if (bytes !== undefined) {
		return bytes;
	}
	const size = measure(ctx, field, ctx.fresh("item"), total, undefined);
	return size === undefined || readsValue(size) ? undefined : size.constant;
}

/** Whether `size` reads anything from the value, rather than being a constant. */
function readsValue(size: Size): boolean {
	return size.terms.length > 0 || size.loops.length > 0;
}

function constant(bytes: number): Size {
	return { constant: bytes, terms: [], loops: [] };
}

/**
 * A `str`'s or a `buffer`'s bytes: its count's and its length, which `len`
 * takes from its value, or its exact length alone.
 */
function counted(
	ctx: EmitContext,
	bindings: Scope,
	length: CountSpec | undefined,
	value: ts.Expression,
	base: string,
	len: (value: ts.Expression) => ts.Expression,
): Size {
	const exact = exactCount(length);
	if (exact !== undefined) {
		return constant(exact);
	}
	const bound = bind(ctx, bindings, base, value, len);
	const once = countOnce(ctx, bindings, length, bound?.len ?? len(value));
	return add(once.size, add(countSize(ctx, length, once.value), { constant: 0, terms: [once.value], loops: [] }));
}

/**
 * `count`, where a variable-length count's bytes read it more than once. In
 * a loop's body, it is read into a local declared ahead of the terms that
 * read it, as a tag is (`readTag`). Ahead of the result, the size's
 * `bindings` bind it, or past them it is read for each term, and so it is in
 * a branch outside any loop, which keeps its size one expression.
 */
function countOnce(
	ctx: EmitContext,
	bindings: Scope,
	length: CountSpec | undefined,
	count: ts.Expression,
): { readonly value: ts.Expression; readonly size: Size } {
	if (
		countWidth(length) !== undefined ||
		bindings === undefined ||
		!("loopBody" in bindings) ||
		ctx.ts_.isIdentifier(count)
	) {
		return { value: count, size: EMPTY };
	}
	const local = ctx.fresh("len");
	return { value: local, size: { constant: 0, terms: [], loops: [ctx.constStatement(local, count)] } };
}

/** The bytes the count of `count` takes: its width's, or a variable-length count's, which depend on it. */
function countSize(ctx: EmitContext, length: CountSpec | undefined, count: ts.Expression): Size {
	const width = countWidth(length);
	return width === undefined
		? { constant: 0, terms: [ctx.variableCountBytes(count)], loops: [] }
		: constant(WIDTH_BYTES[width]);
}

/** `count` elements of `bytes` each, after the count itself unless the count is exact. */
function elements(
	ctx: EmitContext,
	bindings: Scope,
	length: CountSpec | undefined,
	count: ts.Expression,
	bytes: number,
): Size {
	const exact = exactCount(length);
	if (exact !== undefined) {
		return constant(exact * bytes);
	}
	const once = countOnce(ctx, bindings, length, count);
	const head = add(once.size, countSize(ctx, length, once.value));
	if (bytes === 0) {
		return head;
	}
	const term =
		bytes === 1
			? once.value
			: ctx.factory.createBinaryExpression(once.value, ctx.ts_.SyntaxKind.AsteriskToken, ctx.num(bytes));
	return add(head, { constant: 0, terms: [term], loops: [] });
}

function add(left: Size, right: Size): Size {
	return {
		constant: left.constant + right.constant,
		terms: [...left.terms, ...right.terms],
		loops: [...left.loops, ...right.loops],
	};
}

/**
 * The terms in the order the value holds them, then the constant, folded into
 * one number. Up to `TERMS_PER_SUM` of them are one chain. Past that, each run
 * of that many is a chain, and the chains are added in pairs, so the nesting
 * Luau compiles grows with the logarithm of the count.
 */
function sum(ctx: EmitContext, size: Size): ts.Expression {
	const terms = size.constant === 0 ? [...size.terms] : [...size.terms, ctx.num(size.constant)];
	if (terms.length === 0) {
		return ctx.num(0);
	}
	const chains: ts.Expression[] = [];
	for (let start = 0; start < terms.length; start += TERMS_PER_SUM) {
		chains.push(terms.slice(start, start + TERMS_PER_SUM).reduce((left, term) => plus(ctx, left, term)));
	}
	while (chains.length > 1) {
		const paired: ts.Expression[] = [];
		for (let i = 0; i < chains.length; i += 2) {
			paired.push(i + 1 < chains.length ? plus(ctx, chains[i], chains[i + 1]) : chains[i]);
		}
		chains.splice(0, chains.length, ...paired);
	}
	return chains[0];
}

function plus(ctx: EmitContext, left: ts.Expression, right: ts.Expression): ts.Expression {
	return ctx.factory.createBinaryExpression(left, ctx.ts_.SyntaxKind.PlusToken, right);
}
