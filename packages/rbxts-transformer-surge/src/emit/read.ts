/** The read side, mirroring `write.ts` function for function. */
import type ts from "typescript";

import { FIXED_DATATYPES } from "../datatypes";
import type { CountSpec, Field, FieldKey, LengthWidth, NumWidth, ObjectFieldEntry, SetMember } from "../field";
import {
	LOCALS_PER_BLOCK,
	MATRIX_COLUMNS,
	PACKED_POSITION_BYTES,
	QUANTIZED_ROTATION_SCALE,
	READ_BUFFER,
	READ_CURSOR,
	READ_LENGTH,
	WIDTH_BYTES,
	ZERO_SIZE_COUNT_CAP,
} from "./constants";
import type { EmitContext, JoinedRead, ScopedItem, Slot } from "./context";
import {
	allocRuns,
	bitSetBytes,
	cframeBytes,
	componentBytes,
	componentsOf,
	countWidth,
	elementBytes,
	exactCount,
	fixedBytes,
	isAllPackedBits,
	joinedRunBytes,
	minBytes,
	packedBits,
	regionBytes,
	rotationWidths,
	tagKeyOf,
	vectorComponents,
} from "./layout";
import { fieldToTypeNode, objectShapeTypeNode } from "./types";
import { isLocal } from "./write";

/**
 * Reads a value of `field`, and under `readChecks` raises, before anything
 * after it is read, unless the guards it names admit it. A field the packed
 * region of an object holds is not read here, so `readObjectInline` runs its
 * guards itself.
 */
export function readField(ctx: EmitContext, field: Field, out: ts.Statement[]): ts.Expression {
	return guardRead(ctx, field, readKind(ctx, field, out), out);
}

/**
 * `value`, a value of `field` just read, once the guards `field` names admit
 * it, read into a local first unless it is one (Transformer 5.32 in
 * docs/specs/transformer.md). `runLocals` in layout.ts counts the local.
 */
function guardRead(ctx: EmitContext, field: Field, value: ts.Expression, out: ts.Statement[]): ts.Expression {
	if (field.guards === undefined || !ctx.readChecks) {
		return value;
	}
	if (isLocal(ctx, value)) {
		ctx.checkGuards(field, value, "read", out);
		return value;
	}
	const read = ctx.fresh("guarded");
	out.push(ctx.constStatement(read, value));
	ctx.checkGuards(field, read, "read", out);
	return read;
}

function readKind(ctx: EmitContext, field: Field, out: ts.Statement[]): ts.Expression {
	switch (field.kind) {
		case "num":
			return readNum(ctx, field, out);
		case "bool":
			return readBool(ctx, out);
		case "str":
			return readStr(ctx, field, out);
		case "vector2":
		case "vector3":
			return readVector(ctx, field, out);
		case "datatype":
			return readDatatype(ctx, field.name, out);
		case "buffer":
			return readBuffer(ctx, field, out);
		case "color3":
			return readColor3(ctx, out);
		case "cframe":
			return field.packed ? readPackedCFrame(ctx, field, out) : readCFrame(ctx, field, out);
		case "colorSequence":
			return readSequence(ctx, "ColorSequence", out);
		case "numberSequence":
			return readSequence(ctx, "NumberSequence", out);
		case "enum":
			return readEnum(ctx, field, out);
		case "object":
			return readObject(ctx, field, out);
		case "recursiveRef":
			return readRecursiveRef(ctx, field, out);
		case "array":
			return readArray(ctx, field, out);
		case "tuple":
			return readTuple(ctx, field, out);
		case "dict":
			return readDict(ctx, field, out);
		case "bitSet":
			return readBitSet(ctx, field, out);
		case "optional":
			return readOptional(ctx, field, out, undefined);
		case "literalConst":
			return typeof field.value === "object"
				? ctx.literalValueExpr(field.value)
				: ownTypeLiteral(ctx, field.value);
		case "literal":
			return readLiteral(ctx, field, out);
		case "taggedUnion":
			return readTaggedUnion(ctx, field, out);
		case "guardedUnion":
			return readGuardedUnion(ctx, field, out);
		case "blob":
			return readBlob(ctx, out);
	}
}

function readNum(ctx: EmitContext, field: Extract<Field, { kind: "num" }>, out: ts.Statement[]): ts.Expression {
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", WIDTH_BYTES[field.width]);
	out.push(...statements);
	return ctx.readNumberAt(field.width, buf, pos);
}

function readBool(ctx: EmitContext, out: ts.Statement[]): ts.Expression {
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", 1);
	out.push(...statements);
	return ctx.factory.createBinaryExpression(
		ctx.bufferCall("readu8", [buf, pos]),
		ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
		ctx.num(0),
	);
}

function readStr(
	ctx: EmitContext,
	field: Extract<Field, { kind: "str" }>,
	out: ts.Statement[],
	run?: JoinedRead,
): ts.Expression {
	const exact = exactCount(field.length);
	if (exact !== undefined) {
		const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", exact);
		out.push(...statements);
		return ctx.bufferCall("readstring", [buf, pos, ctx.num(exact)]);
	}
	const { len, bytes } = ctx.readCountedBytes(countWidth(field.length), out, run);
	return ctx.bufferCall("readstring", [bytes.buf, ctx.at(bytes, 0), len]);
}

function readBuffer(
	ctx: EmitContext,
	field: Extract<Field, { kind: "buffer" }>,
	out: ts.Statement[],
	run?: JoinedRead,
): ts.Expression {
	const f = ctx.factory;
	const exact = exactCount(field.length);
	if (exact !== undefined) {
		const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", exact);
		out.push(...statements);
		const exactResult = ctx.fresh("bytes");
		out.push(ctx.constStatement(exactResult, ctx.bufferCall("create", [ctx.num(exact)])));
		out.push(
			f.createExpressionStatement(ctx.bufferCall("copy", [exactResult, ctx.num(0), buf, pos, ctx.num(exact)])),
		);
		return exactResult;
	}
	const { len, bytes } = ctx.readCountedBytes(countWidth(field.length), out, run);
	// A copy: the input buffer holds the whole payload, and the caller owns the result.
	const result = ctx.fresh("bytes");
	out.push(ctx.constStatement(result, ctx.bufferCall("create", [len])));
	out.push(
		f.createExpressionStatement(ctx.bufferCall("copy", [result, ctx.num(0), bytes.buf, ctx.at(bytes, 0), len])),
	);
	return result;
}

/**
 * Reads `field`, a `str` or a `buffer` with a count, and the run of `bytes`
 * fixed-size bytes beside it, `before` its count or `after` its bytes, with
 * one move of the read cursor (Transformer 5.19). `readRun` reads the run's
 * fields from its start, after the string, so that under `readChecks` the
 * bounds the string's read checks cover the run's bytes before any is read.
 */
function readBesideRun(
	ctx: EmitContext,
	field: Extract<Field, { kind: "str" | "buffer" }>,
	side: "before" | "after",
	bytes: number,
	readRun: () => void,
	out: ts.Statement[],
): ts.Expression {
	if (exactCount(field.length) !== undefined) {
		throw new Error("surge: a run joined to a string or buffer that reads no count");
	}
	const start = side === "before" ? ctx.takePosition("readAlloc", out) : ctx.fresh("pos");
	const run: JoinedRead = { side, bytes, start };
	// The string is read here, not through `readField`, so its guards are checked here.
	const value = guardRead(
		ctx,
		field,
		field.kind === "str" ? readStr(ctx, field, out, run) : readBuffer(ctx, field, out, run),
		out,
	);
	ctx.withAllocRun("readAlloc", bytes, readRun, start);
	return value;
}

function readVector(
	ctx: EmitContext,
	field: Extract<Field, { kind: "vector2" | "vector3" }>,
	out: ts.Statement[],
): ts.Expression {
	const widths = vectorComponents(field);
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", componentBytes(widths));
	out.push(...statements);
	return ctx.factory.createNewExpression(
		ctx.factory.createIdentifier(field.kind === "vector2" ? "Vector2" : "Vector3"),
		undefined,
		readComponents(ctx, widths, { buf, pos, offset: 0 }),
	);
}

function readEnum(ctx: EmitContext, field: Extract<Field, { kind: "enum" }>, out: ts.Statement[]): ts.Expression {
	const bytes = field.members.length <= 256 ? 1 : 2;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", bytes);
	out.push(...statements);
	const idx = ctx.fresh("idx");
	out.push(ctx.constStatement(idx, ctx.bufferCall(bytes === 1 ? "readu8" : "readu16", [buf, pos])));
	if (ctx.readChecks) {
		// Past the items, the lookup would return `undefined` where the type
		// says an `EnumItem`, so the index is bounded like a count.
		out.push(
			ctx.throwIf(
				ctx.factory.createBinaryExpression(
					idx,
					ctx.ts_.SyntaxKind.GreaterThanEqualsToken,
					ctx.num(field.members.length),
				),
				"deserialize read an enum index past its items",
			),
		);
	}
	return enumFromIndexExpr(ctx, field.enumName, field.members, idx);
}

function readRecursiveRef(
	ctx: EmitContext,
	field: Extract<Field, { kind: "recursiveRef" }>,
	out: ts.Statement[],
): ts.Expression {
	ctx.ensureHelper(field.helperName);
	return ctx.bindSideEffect(ctx.callLocal(`${field.helperName}_read`, []), out);
}

/**
 * Declares `const <base> = new Array<element>(size)`, which roblox-ts compiles
 * to `table.create(size)`, and returns its identifier, for a read that stores
 * each element at its index.
 */
function arrayLocal(
	ctx: EmitContext,
	base: string,
	element: ts.TypeNode,
	size: ts.Expression | undefined,
	out: ts.Statement[],
): ts.Identifier {
	const f = ctx.factory;
	const result = ctx.fresh(base);
	out.push(
		ctx.constStatement(
			result,
			f.createNewExpression(f.createIdentifier("Array"), [element], size === undefined ? [] : [size]),
		),
	);
	return result;
}

/**
 * Appends `result[index] = <element>` to `body`, with `index` counted from 0
 * as TypeScript counts it. A store rather than a `push`, which roblox-ts
 * compiles to `table.insert`: an absent element keeps its index instead of
 * letting the next element take it, and a table `arrayLocal` created at its
 * final size is filled without growing.
 */
function storeElement(
	ctx: EmitContext,
	result: ts.Identifier,
	index: ts.Expression,
	element: ts.Expression,
	body: ts.Statement[],
): void {
	const f = ctx.factory;
	body.push(f.createExpressionStatement(f.createAssignment(f.createElementAccessExpression(result, index), element)));
}

/**
 * The index, counted from 0, of the element a `countedLoop` reads at `i`,
 * after `before` elements stored ahead of the loop. roblox-ts adds 1 to an
 * array index and folds it into a literal it is added to or subtracted from,
 * so `i - 1` compiles to `result[i]`, and `i + 1` to `result[i + 2]`.
 */
function loopIndex(ctx: EmitContext, i: ts.Identifier, before: number): ts.Expression {
	const shift = before - 1;
	if (shift === 0) {
		return i;
	}
	return ctx.factory.createBinaryExpression(
		i,
		shift < 0 ? ctx.ts_.SyntaxKind.MinusToken : ctx.ts_.SyntaxKind.PlusToken,
		ctx.num(Math.abs(shift)),
	);
}

/**
 * The count a variable-length read loops over: the literal the type
 * carries in the exact form, which writes no count, and otherwise a
 * local holding the count read back, bounded against what the rest of
 * the input could hold when `readChecks` is on.
 */
function readCount(
	ctx: EmitContext,
	length: CountSpec | undefined,
	element: Field,
	out: ts.Statement[],
): ts.Expression {
	const exact = exactCount(length);
	if (exact !== undefined) {
		return ctx.num(exact);
	}
	const count = readCountValue(ctx, countWidth(length), out);
	checkCount(ctx, count, element, out);
	return count;
}

/**
 * Reserves and reads a count ahead of a loop: at its width, or a
 * variable-length count's first byte, then the rest of a long form, which
 * moves the read cursor on past it.
 */
function readCountValue(ctx: EmitContext, width: LengthWidth | undefined, out: ts.Statement[]): ts.Identifier {
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", width === undefined ? 1 : WIDTH_BYTES[width]);
	out.push(...statements);
	const count = ctx.fresh("count");
	if (width !== undefined) {
		out.push(ctx.constStatement(count, ctx.readNumberAt(width, buf, pos)));
		return count;
	}
	out.push(
		ctx.letLocal(count, ctx.bufferCall("readu8", [buf, pos])),
		ctx.readLongCountInto(pos, count, ctx.factory.createIdentifier(READ_CURSOR)),
	);
	return count;
}

/**
 * Rejects a count the rest of the payload cannot hold. An element with a
 * minimum size gives a bound in bytes; one that costs nothing (a constant, a
 * blob) has no such bound, so the count itself is capped -- that case is the
 * denial of service, where a short payload declares billions of elements, and
 * the read creates a table of that size and loops over every one.
 */
function checkCount(ctx: EmitContext, count: ts.Expression, element: Field, out: ts.Statement[]): void {
	checkCountOfBytes(ctx, count, minBytes(element), out);
}

/** {@link checkCount} for a `dict`, whose entry is a key and, unless it is a set, a value. */
function checkEntryCount(
	ctx: EmitContext,
	count: ts.Expression,
	field: Extract<Field, { kind: "dict" }>,
	out: ts.Statement[],
): void {
	const value = field.value;
	checkCountOfBytes(ctx, count, minBytes(field.key) + (value === undefined ? 0 : minBytes(value)), out);
}

function checkCountOfBytes(ctx: EmitContext, count: ts.Expression, min: number, out: ts.Statement[]): void {
	if (!ctx.readChecks) {
		return;
	}
	const f = ctx.factory;
	if (min === 0) {
		out.push(
			ctx.throwIf(
				f.createBinaryExpression(count, ctx.ts_.SyntaxKind.GreaterThanToken, ctx.num(ZERO_SIZE_COUNT_CAP)),
				"deserialize found a count past the limit for an element that reads no bytes",
			),
		);
		return;
	}
	const needed = min === 1 ? count : f.createBinaryExpression(count, ctx.ts_.SyntaxKind.AsteriskToken, ctx.num(min));
	out.push(
		ctx.throwIf(
			f.createBinaryExpression(
				needed,
				ctx.ts_.SyntaxKind.GreaterThanToken,
				f.createBinaryExpression(
					f.createIdentifier(READ_LENGTH),
					ctx.ts_.SyntaxKind.MinusToken,
					f.createIdentifier(READ_CURSOR),
				),
			),
			"deserialize found a count larger than the input buffer can hold",
		),
	);
}

function readArray(ctx: EmitContext, field: Extract<Field, { kind: "array" }>, out: ts.Statement[]): ts.Expression {
	const count = readCount(ctx, field.length, field.element, out);
	const result = arrayLocal(ctx, "result", fieldToTypeNode(ctx, field.element), count, out);
	const i = ctx.fresh("i");
	const index = loopIndex(ctx, i, 0);
	const body: ts.Statement[] = [];
	const bytes = elementBytes(field.element, ctx.writeChecks);
	if (bytes === undefined) {
		storeElement(ctx, result, index, readField(ctx, field.element, body), body);
	} else {
		// One reservation for every element, as the write side makes. The
		// element's reads may wait for the store, so the position moves on
		// only after it.
		const start = ctx.reserveElements("readAlloc", bytes, exactCount(field.length) ?? count, out);
		let element!: ts.Expression;
		ctx.withAllocRun(
			"readAlloc",
			bytes,
			() => {
				element = readField(ctx, field.element, body);
			},
			start,
		);
		storeElement(ctx, result, index, element, body);
		body.push(ctx.nextElement(start, bytes));
	}
	out.push(ctx.countedLoop(i, count, body));
	return result;
}

function readTuple(ctx: EmitContext, field: Extract<Field, { kind: "tuple" }>, out: ts.Statement[]): ts.Expression {
	// `fixedBytes` admitted this tuple into the enclosing run, so each element
	// reads the run's next bytes, into one table constructor.
	if (ctx.inAllocRun()) {
		return ctx.castTo(
			ctx.factory.createArrayLiteralExpression(field.fixed.map((element) => readField(ctx, element, out))),
			fieldToTypeNode(ctx, field),
		);
	}
	// Sized for the fixed elements alone: the rest's count follows them in
	// the bytes, and the table has to exist before they are stored.
	const fixedCount = field.fixed.length;
	const result = arrayLocal(
		ctx,
		"tup",
		ctx.factory.createKeywordTypeNode(ctx.ts_.SyntaxKind.UnknownKeyword),
		fixedCount === 0 ? undefined : ctx.num(fixedCount),
		out,
	);
	// Consecutive fixed-size elements share a reservation, as an object's
	// properties do (Transformer 5.5).
	const elements = field.fixed.map((elementField, k) => ({ elementField, k }));
	const groups = allocRuns(
		elements,
		(element) => fixedBytes(element.elementField) !== undefined,
		(element) => element.elementField,
		ctx.writeChecks,
	);
	ctx.pushScoped(
		groups.map((group) =>
			ctx.measure((itemOut) => {
				const read = () => {
					for (const { elementField, k } of group) {
						storeElement(ctx, result, ctx.num(k), readField(ctx, elementField, itemOut), itemOut);
					}
				};
				if (group.length > 1) {
					ctx.withAllocRun(
						"readAlloc",
						group.reduce((sum, element) => sum + fixedBytes(element.elementField)!, 0),
						read,
					);
				} else {
					read();
				}
			}),
		),
		out,
	);
	if (field.rest) {
		const count = readCount(ctx, field.length, field.rest, out);
		const i = ctx.fresh("i");
		const body: ts.Statement[] = [];
		storeElement(ctx, result, loopIndex(ctx, i, fixedCount), readField(ctx, field.rest, body), body);
		out.push(ctx.countedLoop(i, count, body));
	}
	// An array of `unknown` is not assignable to a tuple type.
	return ctx.castTo(result, fieldToTypeNode(ctx, field));
}

function readLiteral(ctx: EmitContext, field: Extract<Field, { kind: "literal" }>, out: ts.Statement[]): ts.Expression {
	const bytes = field.values.length <= 256 ? 1 : 2;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", bytes);
	out.push(...statements);
	const idx = ctx.fresh("idx");
	out.push(ctx.constStatement(idx, ctx.bufferCall(bytes === 1 ? "readu8" : "readu16", [buf, pos])));
	return literalFromIndexExpr(ctx, field.values, idx);
}

/**
 * The literal `value`, asserted to be of its own type. TypeScript widens a
 * bare `"left"` to `string` as soon as a local holds it, alone or inside an
 * object literal, and the local then fits neither a guard's parameter nor the
 * property it is read for. Each branch of a conditional is asserted, not the
 * whole: roblox-ts keeps the parentheses that would need.
 */
function ownTypeLiteral(ctx: EmitContext, value: string | number | boolean | undefined): ts.Expression {
	if (value === undefined) {
		return ctx.factory.createIdentifier("undefined");
	}
	return ctx.factory.createAsExpression(
		ctx.literalValueExpr(value),
		fieldToTypeNode(ctx, { kind: "literalConst", value }),
	);
}

function readBlob(ctx: EmitContext, out: ts.Statement[]): ts.Expression {
	return ctx.nextBlob(out);
}

/** Reads what `writeComponents` in write.ts wrote at `slot`, one component per width, mirroring its offsets. */
function readComponents(ctx: EmitContext, widths: readonly NumWidth[], slot: Slot): ts.Expression[] {
	let offset = 0;
	return widths.map((width) => {
		const read = ctx.readNumberAt(width, slot.buf, ctx.at(slot, offset));
		offset += WIDTH_BYTES[width];
		return read;
	});
}

function readColor3(ctx: EmitContext, out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", 3);
	out.push(...statements);
	const channel = (i: number) =>
		f.createBinaryExpression(
			ctx.bufferCall("readu8", [
				buf,
				i === 0 ? pos : f.createBinaryExpression(pos, ctx.ts_.SyntaxKind.PlusToken, ctx.num(i)),
			]),
			ctx.ts_.SyntaxKind.SlashToken,
			ctx.num(255),
		);
	return f.createNewExpression(f.createIdentifier("Color3"), undefined, [channel(0), channel(1), channel(2)]);
}

function readCFrame(ctx: EmitContext, field: Extract<Field, { kind: "cframe" }>, out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const widths = componentsOf(field.position);
	const positionBytes = componentBytes(widths);
	// One reservation for both halves, mirroring `writeCFrame`.
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", cframeBytes(field));
	out.push(...statements);
	const [px, py, pz] = readComponents(ctx, widths, { buf, pos, offset: 0 });
	const rotation = readComponents(ctx, rotationWidths(field), { buf, pos, offset: positionBytes });
	const type = f.createIdentifier("CFrame");
	if (field.rotation === undefined) {
		// The constructor takes the rows, and the bytes hold the columns.
		const rows = MATRIX_COLUMNS.map((index) => rotation[index]);
		return f.createNewExpression(type, undefined, [px, py, pz, ...rows]);
	}
	let [rx, ry, rz] = rotation;
	if (field.rotation === "Quantized") {
		[rx, ry, rz] = [rx, ry, rz].map((component) =>
			f.createBinaryExpression(
				component,
				ctx.ts_.SyntaxKind.AsteriskToken,
				ctx.num(1 / QUANTIZED_ROTATION_SCALE),
			),
		);
	}
	// The axis-angle becomes a unit quaternion, so that one constructor builds
	// the result (Transformer 5.27). sin(angle / 2) / angle tends to 1/2 as the
	// angle tends to 0, which is what a rotation of no angle takes.
	const syntax = ctx.ts_.SyntaxKind;
	const math = (name: string, args: ts.Expression[]) =>
		f.createCallExpression(f.createPropertyAccessExpression(f.createIdentifier("math"), name), undefined, args);
	const rv = ctx.fresh("rv");
	out.push(ctx.constStatement(rv, f.createNewExpression(f.createIdentifier("Vector3"), undefined, [rx, ry, rz])));
	const component = (name: string) => f.createPropertyAccessExpression(rv, name);
	const square = (name: string) => f.createBinaryExpression(component(name), syntax.AsteriskToken, component(name));
	const angle = ctx.fresh("angle");
	out.push(
		ctx.constStatement(
			angle,
			math("sqrt", [
				f.createBinaryExpression(
					f.createBinaryExpression(square("X"), syntax.PlusToken, square("Y")),
					syntax.PlusToken,
					square("Z"),
				),
			]),
		),
	);
	const half = () => f.createBinaryExpression(angle, syntax.AsteriskToken, ctx.num(0.5));
	const scale = ctx.fresh("scale");
	out.push(
		ctx.constStatement(
			scale,
			f.createConditionalExpression(
				f.createBinaryExpression(angle, syntax.GreaterThanToken, f.createNumericLiteral("1e-6")),
				undefined,
				f.createBinaryExpression(math("sin", [half()]), syntax.SlashToken, angle),
				undefined,
				ctx.num(0.5),
			),
		),
	);
	const scaled = (name: string) => f.createBinaryExpression(component(name), syntax.AsteriskToken, scale);
	return f.createNewExpression(type, undefined, [
		px,
		py,
		pz,
		scaled("X"),
		scaled("Y"),
		scaled("Z"),
		math("cos", [half()]),
	]);
}

/**
 * Reads a packed `CFrame`, whose size is in its own header, so the read
 * cursor can only be advanced by what the call reports back.
 */
function readPackedCFrame(
	ctx: EmitContext,
	field: Extract<Field, { kind: "cframe" }>,
	out: ts.Statement[],
): ts.Expression {
	const f = ctx.factory;
	ctx.usesReadBytes = true;
	if (ctx.readChecks) {
		out.push(...packedCFrameChecks(ctx, field));
	}
	const value = ctx.fresh("val");
	const used = ctx.fresh("size");
	out.push(
		f.createVariableStatement(
			undefined,
			f.createVariableDeclarationList(
				[
					f.createVariableDeclaration(
						f.createArrayBindingPattern([
							f.createBindingElement(undefined, undefined, value),
							f.createBindingElement(undefined, undefined, used),
						]),
						undefined,
						undefined,
						ctx.call(`readPacked${field.rotation ?? "Matrix"}`, [
							f.createIdentifier(READ_BUFFER),
							f.createIdentifier(READ_CURSOR),
						]),
					),
				],
				ctx.ts_.NodeFlags.Const,
			),
		),
	);
	out.push(
		ctx.assign(
			READ_CURSOR,
			f.createBinaryExpression(f.createIdentifier(READ_CURSOR), ctx.ts_.SyntaxKind.PlusToken, used),
		),
	);
	return value;
}

// The header of Wire format 8.6: bits 0-4 the rotation code, 0 to 23 for an
// axis-aligned rotation and 31 for any other; bits 5-6 the position code, 0
// when the position follows. The rotation follows it where the header does not
// give it, in the field's form.
const PACKED_GENERAL_ROTATION = 31;
const PACKED_LAST_ALIGNED_ROTATION = 23;

/**
 * The bound on a packed `CFrame` under `readChecks`. Its size is in its own
 * header, so the header byte is bounded first, and then the bytes it says
 * follow, before the runtime reads any of them. A rotation code that names no
 * rotation is rejected here too: the runtime would otherwise raise an error
 * that does not carry the prefix.
 */
function packedCFrameChecks(ctx: EmitContext, field: Extract<Field, { kind: "cframe" }>): ts.Statement[] {
	const f = ctx.factory;
	const syntax = ctx.ts_.SyntaxKind;
	const cursor = f.createIdentifier(READ_CURSOR);
	const length = f.createIdentifier(READ_LENGTH);
	const pastEnd = (size: ts.Expression) =>
		ctx.throwIf(
			f.createBinaryExpression(
				f.createBinaryExpression(cursor, syntax.PlusToken, size),
				syntax.GreaterThanToken,
				length,
			),
			"deserialize read past the end of the input buffer",
		);
	const header = ctx.fresh("header");
	const rotation = ctx.fresh("rotation");
	const size = ctx.fresh("size");
	const extra = (condition: ts.Expression, bytes: number) =>
		f.createParenthesizedExpression(
			f.createConditionalExpression(condition, undefined, ctx.num(bytes), undefined, ctx.num(0)),
		);
	return [
		pastEnd(ctx.num(1)),
		ctx.constStatement(header, ctx.bufferCall("readu8", [f.createIdentifier(READ_BUFFER), cursor])),
		ctx.constStatement(rotation, f.createBinaryExpression(header, syntax.PercentToken, ctx.num(32))),
		ctx.throwIf(
			f.createBinaryExpression(
				f.createBinaryExpression(rotation, syntax.GreaterThanToken, ctx.num(PACKED_LAST_ALIGNED_ROTATION)),
				syntax.AmpersandAmpersandToken,
				f.createBinaryExpression(
					rotation,
					syntax.ExclamationEqualsEqualsToken,
					ctx.num(PACKED_GENERAL_ROTATION),
				),
			),
			"deserialize read a packed CFrame rotation code that names no rotation",
		),
		ctx.constStatement(
			size,
			f.createBinaryExpression(
				f.createBinaryExpression(
					ctx.num(1),
					syntax.PlusToken,
					extra(
						f.createBinaryExpression(
							rotation,
							syntax.EqualsEqualsEqualsToken,
							ctx.num(PACKED_GENERAL_ROTATION),
						),
						componentBytes(rotationWidths(field)),
					),
				),
				syntax.PlusToken,
				extra(f.createBinaryExpression(header, syntax.LessThanToken, ctx.num(32)), PACKED_POSITION_BYTES),
			),
		),
		pastEnd(size),
	];
}

function readSequence(ctx: EmitContext, kind: "ColorSequence" | "NumberSequence", out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", 1);
	out.push(...statements);
	const count = ctx.fresh("count");
	out.push(ctx.constStatement(count, ctx.bufferCall("readu8", [buf, pos])));
	const keypoints = arrayLocal(ctx, "keypoints", f.createTypeReferenceNode(`${kind}Keypoint`), count, out);
	const i = ctx.fresh("i");
	const body: ts.Statement[] = [];
	const { buf: tbuf, pos: tpos, statements: tstmt } = ctx.destructureAlloc("readAlloc", 4);
	body.push(...tstmt);
	const time = ctx.fresh("time");
	body.push(ctx.constStatement(time, ctx.bufferCall("readf32", [tbuf, tpos])));
	const keypointArgs: ts.Expression[] = [time];
	if (kind === "ColorSequence") {
		keypointArgs.push(readColor3(ctx, body));
	} else {
		const { buf: vbuf, pos: vpos, statements: vstmt } = ctx.destructureAlloc("readAlloc", 8);
		body.push(...vstmt);
		keypointArgs.push(ctx.bufferCall("readf32", [vbuf, vpos]));
		keypointArgs.push(ctx.bufferCall("readf32", [vbuf, ctx.offsetFrom(vpos, 4)]));
	}
	const keypoint = f.createNewExpression(f.createIdentifier(`${kind}Keypoint`), undefined, keypointArgs);
	storeElement(ctx, keypoints, loopIndex(ctx, i, 0), keypoint, body);
	out.push(ctx.countedLoop(i, count, body));
	return f.createNewExpression(f.createIdentifier(kind), undefined, [keypoints]);
}

/**
 * Reads each byte of a bit set once and adds the member each set bit stands
 * for. Bits past the last member are not read.
 */
function readBitSet(ctx: EmitContext, field: Extract<Field, { kind: "bitSet" }>, out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const syntax = ctx.ts_.SyntaxKind;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", bitSetBytes(field));
	out.push(...statements);
	const typeNode = fieldToTypeNode(ctx, field) as ts.TypeReferenceNode;
	const result = ctx.fresh("result");
	out.push(ctx.constStatement(result, f.createNewExpression(f.createIdentifier("Set"), typeNode.typeArguments, [])));
	for (let byteIndex = 0; byteIndex * 8 < field.members.length; byteIndex++) {
		const bits = ctx.fresh("bits");
		out.push(ctx.constStatement(bits, ctx.bufferCall("readu8", [buf, ctx.offsetFrom(pos, byteIndex)])));
		field.members.slice(byteIndex * 8, byteIndex * 8 + 8).forEach((member, bitIndex) => {
			out.push(
				f.createIfStatement(
					f.createBinaryExpression(
						f.createParenthesizedExpression(
							f.createBinaryExpression(bits, syntax.AmpersandToken, ctx.num(1 << bitIndex)),
						),
						syntax.ExclamationEqualsEqualsToken,
						ctx.num(0),
					),
					addMember(ctx, field, member, result),
				),
			);
		});
	}
	return result;
}

/**
 * Adds a present member to the read `Set`, after the element's guards. A
 * member with no check to run keeps the bare statement, so its code does not change.
 */
function addMember(
	ctx: EmitContext,
	field: Extract<Field, { kind: "bitSet" }>,
	member: SetMember,
	result: ts.Identifier,
): ts.Statement {
	const f = ctx.factory;
	const add = f.createExpressionStatement(
		f.createCallExpression(f.createPropertyAccessExpression(result, "add"), undefined, [
			ctx.literalValueExpr(member),
		]),
	);
	const checks: ts.Statement[] = [];
	if (field.memberGuards !== undefined) {
		ctx.checkGuards({ guards: field.memberGuards }, ctx.literalValueExpr(member), "read", checks);
	}
	return checks.length === 0 ? add : f.createBlock([...checks, add], true);
}

function readDatatype(ctx: EmitContext, name: string, out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const { components, factoryMethod } = FIXED_DATATYPES[name];
	const size = components.reduce((total, component) => total + WIDTH_BYTES[component.width], 0);
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", size);
	out.push(...statements);
	let offset = 0;
	const args = components.map((component) => {
		const read = ctx.bufferCall(`read${component.width}`, [buf, ctx.offsetFrom(pos, offset)]);
		offset += WIDTH_BYTES[component.width];
		return read;
	});
	return factoryMethod === undefined
		? f.createNewExpression(f.createIdentifier(name), undefined, args)
		: f.createCallExpression(
				f.createPropertyAccessExpression(f.createIdentifier(name), factoryMethod),
				undefined,
				args,
			);
}

function enumFromIndexExpr(
	ctx: EmitContext,
	enumName: string,
	members: ReadonlyArray<string>,
	idx: ts.Expression,
): ts.Expression {
	const { itemsName } = ctx.ensureEnumTable(enumName, members);
	return ctx.factory.createElementAccessExpression(ctx.factory.createIdentifier(itemsName), idx);
}

function literalFromIndexExpr(
	ctx: EmitContext,
	values: ReadonlyArray<string | number | boolean | undefined>,
	idx: ts.Expression,
): ts.Expression {
	const f = ctx.factory;
	let expr = ownTypeLiteral(ctx, values[values.length - 1]);
	for (let i = values.length - 2; i >= 0; i--) {
		expr = f.createConditionalExpression(
			f.createBinaryExpression(idx, ctx.ts_.SyntaxKind.EqualsEqualsEqualsToken, ctx.num(i)),
			undefined,
			ownTypeLiteral(ctx, values[i]),
			undefined,
			expr,
		);
	}
	return expr;
}

function readDict(ctx: EmitContext, field: Extract<Field, { kind: "dict" }>, out: ts.Statement[]): ts.Expression {
	const f = ctx.factory;
	const isSet = field.value === undefined;
	const count = readCountValue(ctx, countWidth(field.length), out);
	checkEntryCount(ctx, count, field, out);
	const result = ctx.fresh("result");
	// Reconstructed as a `Map` or `Set` whatever `field.source` is, because
	// neither constrains its key: a `Record` rejects a datatype, enum or object
	// key, and a `Record` of a literal union rejects the empty table it would
	// start from. roblox-ts compiles `new Map()` to `{}` and a `set` or `add`
	// statement to one assignment, so the Luau is the same plain table. A
	// `Record` is cast to at the end, once the entries are in.
	const keyType = fieldToTypeNode(ctx, field.key);
	out.push(
		ctx.constStatement(
			result,
			f.createNewExpression(
				f.createIdentifier(isSet ? "Set" : "Map"),
				isSet ? [keyType] : [keyType, fieldToTypeNode(ctx, field.value!)],
				[],
			),
		),
	);
	const i = ctx.fresh("_i");
	const body: ts.Statement[] = [];
	const entryValue = field.value;
	// A `str` or a `buffer` key reads a fixed-size value after it with the
	// same move of the cursor, and a `str` or a `buffer` value a fixed-size
	// key before it.
	const runAfter = entryValue && joinedRunBytes(field.key, [entryValue], ctx.writeChecks);
	const runBefore =
		entryValue && runAfter === undefined ? joinedRunBytes(entryValue, [field.key], ctx.writeChecks) : undefined;
	let entry: ts.Expression[];
	if (entryValue !== undefined && runAfter !== undefined) {
		let valueExpr!: ts.Expression;
		const keyExpr = readBesideRun(
			ctx,
			field.key as Extract<Field, { kind: "str" | "buffer" }>,
			"after",
			runAfter,
			() => {
				valueExpr = readField(ctx, entryValue, body);
			},
			body,
		);
		entry = [keyExpr, valueExpr];
	} else if (entryValue !== undefined && runBefore !== undefined) {
		let keyExpr!: ts.Expression;
		const valueExpr = readBesideRun(
			ctx,
			entryValue as Extract<Field, { kind: "str" | "buffer" }>,
			"before",
			runBefore,
			() => {
				keyExpr = readField(ctx, field.key, body);
			},
			body,
		);
		entry = [keyExpr, valueExpr];
	} else {
		const keyExpr = readField(ctx, field.key, body);
		entry = entryValue === undefined ? [keyExpr] : [keyExpr, readField(ctx, entryValue, body)];
	}
	body.push(
		f.createExpressionStatement(
			f.createCallExpression(f.createPropertyAccessExpression(result, isSet ? "add" : "set"), undefined, entry),
		),
	);
	out.push(ctx.countedLoop(i, count, body));
	if (field.source !== "record") {
		return result;
	}
	return f.createAsExpression(
		f.createAsExpression(result, f.createKeywordTypeNode(ctx.ts_.SyntaxKind.UnknownKeyword)),
		fieldToTypeNode(ctx, field),
	);
}

function readObject(ctx: EmitContext, field: Extract<Field, { kind: "object" }>, out: ts.Statement[]): ts.Expression {
	if (field.helperName) {
		ctx.ensureHelper(field.helperName);
		return ctx.bindSideEffect(ctx.callLocal(`${field.helperName}_read`, []), out);
	}
	return readObjectInline(ctx, field.fields, out);
}

function readOptional(
	ctx: EmitContext,
	field: Extract<Field, { kind: "optional" }>,
	out: ts.Statement[],
	// The presence bit of the enclosing object's packed region, or `undefined` to read a flag byte.
	packedPresent: ts.Expression | undefined,
): ts.Expression {
	const f = ctx.factory;
	let present = packedPresent;
	if (present === undefined) {
		const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", 1);
		out.push(...statements);
		const flag = ctx.fresh("present");
		out.push(
			ctx.constStatement(
				flag,
				f.createBinaryExpression(
					ctx.bufferCall("readu8", [buf, pos]),
					ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
					ctx.num(0),
				),
			),
		);
		present = flag;
	}
	const result = ctx.fresh("opt");
	out.push(
		f.createVariableStatement(
			undefined,
			f.createVariableDeclarationList([f.createVariableDeclaration(result)], ctx.ts_.NodeFlags.Let),
		),
	);
	const innerStatements: ts.Statement[] = [];
	const innerExpr = readField(ctx, field.inner, innerStatements);
	innerStatements.push(
		f.createExpressionStatement(f.createBinaryExpression(result, ctx.ts_.SyntaxKind.EqualsToken, innerExpr)),
	);
	out.push(f.createIfStatement(present, f.createBlock(innerStatements, true)));
	return result;
}

/**
 * An object read as one table constructor. A tagged union variant's tag comes
 * first, matching the variant order in `fieldToTypeNode`.
 */
function objectLiteral(
	ctx: EmitContext,
	props: ReadonlyArray<{ readonly entry: ObjectFieldEntry; readonly expr: ts.Expression }>,
	tag: { readonly key: FieldKey; readonly value: string | number | boolean } | undefined,
): ts.Expression {
	const f = ctx.factory;
	const properties: ts.ObjectLiteralElementLike[] = tag
		? [f.createPropertyAssignment(ctx.propertyName(tag.key), ctx.literalValueExpr(tag.value))]
		: [];
	for (const { entry, expr } of props) {
		properties.push(f.createPropertyAssignment(ctx.propertyName(entry), expr));
	}
	return f.createObjectLiteralExpression(properties, true);
}

/**
 * The bytes of a packed region, for its bits to be tested against: each read
 * once into a local, as hand-written code would. The locals stay live to the
 * end of the object's read, since an item in any block may need a bit, so a
 * region binds at most `LOCALS_PER_BLOCK` of them and reads any byte past
 * that in place, once for each of its bits.
 */
function readPackedBytes(
	ctx: EmitContext,
	buf: ts.Expression,
	pos: ts.Expression,
	count: number,
	out: ts.Statement[],
): ts.Expression[] {
	const bytes: ts.Expression[] = [];
	for (let k = 0; k < count; k++) {
		const read = ctx.bufferCall("readu8", [buf, ctx.offsetFrom(pos, k)]);
		if (k >= LOCALS_PER_BLOCK) {
			bytes.push(read);
			continue;
		}
		const local = ctx.fresh("bits");
		out.push(ctx.constStatement(local, read));
		bytes.push(local);
	}
	return bytes;
}

/** What the bits of a packed region say of one property, each an expression that tests its bit. */
interface BitExprs {
	present?: ts.Expression;
	value?: ts.Expression;
	tag?: ts.Expression;
}

/** Reads the packed region of an object of `fields`, and returns what it holds of each property that has a bit there. */
function readPackedRegion(
	ctx: EmitContext,
	fields: ReadonlyArray<ObjectFieldEntry>,
	out: ts.Statement[],
): ReadonlyMap<ObjectFieldEntry, BitExprs> {
	const f = ctx.factory;
	const bitExprs = new Map<ObjectFieldEntry, BitExprs>();
	const bits = packedBits(fields);
	if (bits.length === 0) {
		return bitExprs;
	}
	const count = regionBytes(bits);
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", count);
	out.push(...statements);
	const bytes = readPackedBytes(ctx, buf, pos, count, out);
	bits.forEach(({ entry, role }, i) => {
		const exprs = bitExprs.get(entry) ?? {};
		exprs[role] = f.createCallExpression(
			f.createPropertyAccessExpression(f.createIdentifier("bit32"), "btest"),
			undefined,
			[bytes[Math.floor(i / 8)], ctx.num(2 ** (i % 8))],
		);
		bitExprs.set(entry, exprs);
	});
	return bitExprs;
}

/** The `boolean`, optional or not, that a packed region holds all of, or `undefined` where a value follows the bits. */
function readBitsAlone(ctx: EmitContext, bits: BitExprs | undefined): ts.Expression | undefined {
	return bits?.present !== undefined && bits.value !== undefined
		? ctx.factory.createConditionalExpression(
				bits.present,
				undefined,
				bits.value,
				undefined,
				ctx.factory.createIdentifier("undefined"),
			)
		: bits?.value;
}

export function readObjectInline(
	ctx: EmitContext,
	fields: ReadonlyArray<ObjectFieldEntry>,
	out: ts.Statement[],
	// A tagged union variant's discriminant, which belongs in the literal
	// this builds rather than being spread in afterwards: roblox-ts lowers
	// `{ ...obj, tag: "x" }` to `table.clone` plus `setmetatable(_, nil)`
	// plus one assignment, so a spread costs a table copy per read.
	tag?: { readonly key: FieldKey; readonly value: string | number | boolean },
): ts.Expression {
	const f = ctx.factory;
	// The packed region is read first and outside the scoped items: every
	// item that follows, in any block, can need one of its bits.
	const bitExprs = readPackedRegion(ctx, fields, out);
	// `fixedBytes` admitted this object into the enclosing run, so its packed
	// region holds only `boolean`s, and each other property reads the run's
	// next bytes. The reads are at positions the run declared, so they may
	// wait for the literal.
	if (ctx.inAllocRun()) {
		return objectLiteral(
			ctx,
			fields.map((entry) => {
				const bit = readBitsAlone(ctx, bitExprs.get(entry));
				return {
					entry,
					expr:
						bit === undefined
							? readField(ctx, entry.field, out)
							: guardPackedRead(ctx, entry.field, bit, out),
				};
			}),
			tag,
		);
	}
	// Each item's expressions refer to the locals its statements declare.
	const items: Array<ScopedItem & { readonly props: Array<{ entry: ObjectFieldEntry; expr: ts.Expression }> }> = [];
	// An entry the packed region answers reads no bytes of its own, so it
	// cannot share a reservation; the others may, on the same terms as
	// the write side.
	const shareable = (entry: ObjectFieldEntry) => !bitExprs.has(entry) && fixedBytes(entry.field) !== undefined;
	const groups = allocRuns(fields, shareable, (entry) => entry.field, ctx.writeChecks);
	for (let g = 0; g < groups.length; g++) {
		const group = groups[g];
		const next = groups[g + 1];
		// A `str` or a `buffer` next to a run reads it with the same move of
		// the cursor.
		const runBefore =
			next?.length === 1 && group.every(shareable)
				? joinedRunBytes(
						next[0].field,
						group.map((entry) => entry.field),
						ctx.writeChecks,
					)
				: undefined;
		const runAfter =
			runBefore === undefined && group.length === 1 && next?.every(shareable)
				? joinedRunBytes(
						group[0].field,
						next.map((entry) => entry.field),
						ctx.writeChecks,
					)
				: undefined;
		const joinedBytes = runBefore ?? runAfter;
		if (joinedBytes !== undefined) {
			const [str, run] = runBefore !== undefined ? [next[0], group] : [group[0], next];
			const runProps: Array<{ entry: ObjectFieldEntry; expr: ts.Expression }> = [];
			let strExpr!: ts.Expression;
			const item = ctx.measure((itemOut) => {
				strExpr = readBesideRun(
					ctx,
					str.field as Extract<Field, { kind: "str" | "buffer" }>,
					runBefore !== undefined ? "before" : "after",
					joinedBytes,
					() => {
						for (const entry of run) {
							runProps.push({ entry, expr: readField(ctx, entry.field, itemOut) });
						}
					},
					itemOut,
				);
			});
			const strProp = { entry: str, expr: strExpr };
			items.push({ ...item, props: runBefore !== undefined ? [...runProps, strProp] : [strProp, ...runProps] });
			g += 1;
			continue;
		}
		if (group.length > 1) {
			const total = group.reduce((sum, entry) => sum + fixedBytes(entry.field)!, 0);
			const props: Array<{ entry: ObjectFieldEntry; expr: ts.Expression }> = [];
			const item = ctx.measure((itemOut) => {
				ctx.withAllocRun("readAlloc", total, () => {
					for (const entry of group) {
						props.push({ entry, expr: readField(ctx, entry.field, itemOut) });
					}
				});
			});
			items.push({ ...item, props });
			continue;
		}
		const entry = group[0];
		const field = entry.field;
		const entryBits = bitExprs.get(entry);
		let expr!: ts.Expression;
		const item = ctx.measure((itemOut) => {
			if (entryBits?.tag && field.kind === "taggedUnion") {
				expr = readTaggedUnion(ctx, field, itemOut, entryBits.tag);
			} else if (entryBits?.present && !entryBits.value && field.kind === "optional") {
				expr = readOptional(ctx, field, itemOut, entryBits.present);
			} else {
				expr = readBitsAlone(ctx, entryBits) ?? readField(ctx, field, itemOut);
			}
			if (entryBits !== undefined) {
				expr = guardPackedRead(ctx, field, expr, itemOut);
			}
		});
		items.push({ ...item, props: [{ entry, expr }] });
	}
	if (!ctx.needsBlocks()) {
		ctx.pushScoped(items, out);
		return objectLiteral(
			ctx,
			items.flatMap((item) => item.props),
			tag,
		);
	}
	// A block's locals end with the block, so an object literal after the
	// blocks can't refer to them: each block assigns its own fields into
	// `result` instead.
	const result = ctx.fresh("result");
	out.push(
		ctx.constStatement(
			result,
			ctx.castTo(f.createObjectLiteralExpression([]), objectShapeTypeNode(ctx, fields, tag)),
		),
	);
	if (tag) {
		out.push(
			f.createExpressionStatement(
				f.createBinaryExpression(
					ctx.propertyAccess(result, tag.key),
					ctx.ts_.SyntaxKind.EqualsToken,
					ctx.literalValueExpr(tag.value),
				),
			),
		);
	}
	for (const item of items) {
		for (const { entry, expr } of item.props) {
			item.statements.push(
				f.createExpressionStatement(
					f.createBinaryExpression(ctx.propertyAccess(result, entry), ctx.ts_.SyntaxKind.EqualsToken, expr),
				),
			);
		}
	}
	ctx.pushScoped(items, out);
	return result;
}

/**
 * {@link guardRead} for a property the packed region answers, which reaches
 * no `readField` of its own: its own guards, and those of the packed
 * `boolean` an optional holds, checked where it is present.
 */
function guardPackedRead(ctx: EmitContext, field: Field, value: ts.Expression, out: ts.Statement[]): ts.Expression {
	if (!ctx.readChecks || field.kind !== "optional" || field.inner.guards === undefined || !isAllPackedBits(field)) {
		return guardRead(ctx, field, value, out);
	}
	const f = ctx.factory;
	const read = ctx.fresh("guarded");
	out.push(ctx.constStatement(read, value));
	const inner: ts.Statement[] = [];
	ctx.checkGuards(field.inner, read, "read", inner);
	out.push(
		f.createIfStatement(
			f.createBinaryExpression(
				read,
				ctx.ts_.SyntaxKind.ExclamationEqualsEqualsToken,
				f.createIdentifier("undefined"),
			),
			f.createBlock(inner, true),
		),
	);
	return guardRead(ctx, field, read, out);
}

function readTaggedUnion(
	ctx: EmitContext,
	field: Extract<Field, { kind: "taggedUnion" }>,
	out: ts.Statement[],
	// The tag bit of the enclosing object's packed region, or `undefined` to read an index.
	packedTag?: ts.Expression,
): ts.Expression {
	const f = ctx.factory;
	let idx: ts.Identifier;
	if (packedTag) {
		idx = ctx.fresh("idx");
		out.push(
			ctx.constStatement(
				idx,
				f.createConditionalExpression(packedTag, undefined, ctx.num(1), undefined, ctx.num(0)),
			),
		);
	} else {
		const idxBytes = field.variants.length <= 256 ? 1 : 2;
		const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", idxBytes);
		out.push(...statements);
		idx = ctx.fresh("idx");
		out.push(ctx.constStatement(idx, ctx.bufferCall(idxBytes === 1 ? "readu8" : "readu16", [buf, pos])));
	}
	const result = ctx.fresh("result");
	out.push(
		f.createVariableStatement(
			undefined,
			f.createVariableDeclarationList(
				[f.createVariableDeclaration(result, undefined, fieldToTypeNode(ctx, field))],
				ctx.ts_.NodeFlags.Let,
			),
		),
	);

	const branchFor = (i: number): ts.Statement[] => {
		const variant = field.variants[i];
		const branch: ts.Statement[] = [];
		const objExpr = readObjectInline(ctx, variant.fields, branch, {
			key: tagKeyOf(field),
			value: variant.tagValue,
		});
		branch.push(
			f.createExpressionStatement(f.createBinaryExpression(result, ctx.ts_.SyntaxKind.EqualsToken, objExpr)),
		);
		ctx.checkGuards(variant, result, "read", branch, true);
		return branch;
	};
	// Built with variant 0 as an unconditional `else` (not `else if (idx
	// === 0)`), so TypeScript's definite-assignment analysis sees `result`
	// as assigned on every path -- it has no way to know our own index
	// values are exhaustive otherwise.
	let chain: ts.Statement = f.createBlock(branchFor(0), true);
	for (let i = 1; i < field.variants.length; i++) {
		const cond = f.createBinaryExpression(idx, ctx.ts_.SyntaxKind.EqualsEqualsEqualsToken, ctx.num(i));
		chain = f.createIfStatement(cond, f.createBlock(branchFor(i), true), chain);
	}
	out.push(chain);
	return result;
}

function readGuardedUnion(
	ctx: EmitContext,
	field: Extract<Field, { kind: "guardedUnion" }>,
	out: ts.Statement[],
): ts.Expression {
	const f = ctx.factory;
	const idxBytes = field.variants.length <= 256 ? 1 : 2;
	const { buf, pos, statements } = ctx.destructureAlloc("readAlloc", idxBytes);
	out.push(...statements);
	const idx = ctx.fresh("idx");
	out.push(ctx.constStatement(idx, ctx.bufferCall(idxBytes === 1 ? "readu8" : "readu16", [buf, pos])));
	const result = ctx.fresh("result");
	out.push(
		f.createVariableStatement(
			undefined,
			f.createVariableDeclarationList(
				[f.createVariableDeclaration(result, undefined, fieldToTypeNode(ctx, field))],
				ctx.ts_.NodeFlags.Let,
			),
		),
	);

	const branchFor = (i: number): ts.Statement[] => {
		const branch: ts.Statement[] = [];
		const expr = readField(ctx, field.variants[i], branch);
		branch.push(
			f.createExpressionStatement(f.createBinaryExpression(result, ctx.ts_.SyntaxKind.EqualsToken, expr)),
		);
		return branch;
	};
	let chain: ts.Statement = f.createBlock(branchFor(0), true);
	for (let i = 1; i < field.variants.length; i++) {
		const cond = f.createBinaryExpression(idx, ctx.ts_.SyntaxKind.EqualsEqualsEqualsToken, ctx.num(i));
		chain = f.createIfStatement(cond, f.createBlock(branchFor(i), true), chain);
	}
	out.push(chain);
	return result;
}
