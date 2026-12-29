import type ts from "typescript";

import type { ConstValue, Field, FieldGuards, FieldKey, LengthWidth, NumWidth } from "../field";
import {
	CAPACITY,
	CURSOR,
	ENUM_LISTED_ITEMS,
	ENUM_UNROLLED_ITEMS,
	ERROR_PREFIX,
	INITIAL_CAPACITY,
	KEPT_CAPACITY,
	KEPT_SCRATCH,
	LOCALS_BUDGET,
	LOCALS_PER_BLOCK,
	LONG_COUNT_MARKER,
	READ_BLOBS,
	READ_BLOB_INDEX,
	READ_BUFFER,
	READ_CURSOR,
	READ_LENGTH,
	SCRATCH,
	U16_COUNT_MAX,
	WIDTH_BYTES,
	WRITE_BLOBS,
	WRITE_BLOB_COUNT,
	importAlias,
} from "./constants";
import { holdsBlob } from "./layout";

/**
 * A reserved region of the buffer: the cursor state's buffer, the position a
 * reservation took, and a byte offset into what it reserved. The offset is what
 * lets one reservation cover more than one value -- a `CFrame` reserves 48
 * bytes once and writes its position at 0 and its rotation matrix at 12.
 */
export interface Slot {
	readonly buf: ts.Identifier;
	readonly pos: ts.Identifier;
	readonly offset: number;
}

/**
 * A run of `bytes` fixed-size bytes that a `str` or a `buffer` with a count
 * reads with one move of the read cursor (Transformer 5.19): `before` its
 * count, from `start`, a position the caller took from the cursor, or
 * `after` its bytes, from `start`, a local `readCountedBytes` declares where
 * they end.
 */
export interface JoinedRead {
	readonly side: "before" | "after";
	readonly bytes: number;
	readonly start: ts.Identifier;
}

/**
 * A local that the size of a `serialize` written exactly binds ahead of the
 * result (Transformer 5.20 in docs/specs/transformer.md),
 * and that the write reads instead of binding its own: the value of an
 * object, an array or a tuple, or of a `str` or a `buffer` with its length.
 */
export interface SizeBinding {
	readonly value: ts.Identifier;
	readonly len?: ts.Identifier;
}

/**
 * One reservation shared by several consecutive fields. `buf` and `pos` are set
 * by the first field that asks for bytes, which is where the cursor advances;
 * `used` tracks how much of `total` the fields have taken.
 */
interface AllocRun {
	readonly fnName: "alloc" | "readAlloc";
	readonly total: number;
	used: number;
	buf?: ts.Identifier;
	pos?: ts.Identifier;
}

/** One independently emitted run of statements, with the number of locals it declares in the enclosing scope. */
export interface ScopedItem {
	readonly statements: ts.Statement[];
	readonly locals: number;
}

/**
 * The state one emitted pair of functions shares, and the statement- and
 * expression-level plumbing every field kind is built out of. `write.ts`,
 * `read.ts`, and `types.ts` take one of these rather than holding state of
 * their own, so the cursor, the local budget, and the open alloc run have
 * exactly one owner. Internal to `src/emit/`: `Emitter` is what leaves it.
 */
/** Which of a serializer's two functions a call site's factory returns. */
export interface EmitSides {
	readonly write: boolean;
	readonly read: boolean;
}

export const BOTH_SIDES: EmitSides = { write: true, read: true };

/** What a call site asks the emitter for, from its factory and its options. */
export interface EmitOptions {
	/**
	 * Emit the read-side bounds checks of the `readChecks` factory option
	 * (Transformer 5.10 in docs/specs/transformer.md).
	 * Off, the read path is what it always was: no branch per read, and a
	 * malformed payload is a raw Luau error or worse. Per call site, so one
	 * place can hold a checked serializer for a remote boundary and an
	 * unchecked one for its own storage.
	 */
	readonly readChecks?: boolean;
	/**
	 * Emit the write-side checks of the `writeChecks` factory option
	 * (Transformer 5.14 in docs/specs/transformer.md): a
	 * value whose length or count does not fit its type raises instead of
	 * being padded, truncated or wrapped.
	 */
	readonly writeChecks?: boolean;
	/**
	 * The sides the call site's factory returns. A recursion helper is
	 * emitted for these sides only: the closure declares only their state,
	 * so a helper for the other side would name state that does not exist.
	 */
	readonly sides?: EmitSides;
	/**
	 * Emit for a cursor codec (`createCursorCodec`): `serialize` and
	 * `deserialize` take the caller's cursor and set their state from it, in
	 * place of a scratch buffer of their own and an input read from its start.
	 */
	readonly cursor?: boolean;
	/**
	 * The closure local that holds each guard of the factory's `guards`
	 * option, by key, where a side runs them (Transformer 5.32 in
	 * docs/specs/transformer.md).
	 */
	readonly guards?: ReadonlyMap<string, ts.Identifier>;
}

export abstract class EmitContext {
	protected tempCounter = 0;
	// Locals declared so far in the function being emitted. Locals declared
	// inside a loop or branch body are never subtracted, so this overcounts;
	// the only effect is that `pushScoped` starts using blocks earlier.
	protected liveLocals = 0;
	public readonly usedImports = new Set<string>();
	/**
	 * Whether either side reserved any bytes at all. A shape whose fields are
	 * all blobs reserves none, and declaring cursor state it never reads would
	 * fail a consumer's `noUnusedLocals` -- the same reason an unread `_input`
	 * carries an underscore.
	 */
	public usesWriteBytes = false;
	public usesReadBytes = false;
	/** Whether `serialize` wrote, and `deserialize` read, a blob (Transformer 5.9). */
	public usesWriteBlobs = false;
	public usesReadBlobs = false;
	/**
	 * The size `serialize` creates its result at, for a shape `exactSize`
	 * could size (Transformer 5.20 in docs/specs/transformer.md in the surge
	 * repo), or `undefined` for one that writes into the scratch buffer.
	 */
	private writeSize: ts.Expression | undefined;
	private writeSizeStatements: ReadonlyArray<ts.Statement> = [];
	/** The locals that size bound, by the {@link pathKey} of the value each holds. */
	private sizeBindings: ReadonlyMap<string, SizeBinding> = new Map();

	/** At most how many blobs `serialize` appends, which its list is created at (`blobCount` in size.ts). */
	public writeBlobsLength: ts.Expression | undefined;
	/** Whether `deserialize` declares the read state itself (see {@link readLocally}). */
	private readsLocally = false;
	/** Whether a `serialize` on the scratch path declares its state itself (see {@link writeLocally}). */
	private writesLocally = false;
	protected readonly generatedHelpers = new Set<string>();
	protected readonly helperDecls: ts.Statement[] = [];
	private readonly enumTables = new Map<string, { itemsName: string; indexName: string }>();
	private enumTableCounter = 0;
	/**
	 * The reservation a run of consecutive fixed-size fields shares, while
	 * one is open. `alloc` order is byte order, so a run may only cover
	 * fields that reserve a constant number of bytes with nothing between
	 * them that reserves for itself: `fixedBytes` decides which those are,
	 * and `withAllocRun` sizes the run before opening it.
	 */
	private run: AllocRun | undefined;

	public constructor(
		public readonly ts_: typeof ts,
		public readonly factory: ts.NodeFactory,
		protected readonly helperFields: ReadonlyMap<string, Field>,
		options: EmitOptions = {},
	) {
		this.readChecks = options.readChecks ?? false;
		this.writeChecks = options.writeChecks ?? false;
		this.sides = options.sides ?? BOTH_SIDES;
		this.cursor = options.cursor ?? false;
		this.guards = options.guards ?? new Map();
	}

	/** See {@link EmitOptions}. */
	public readonly readChecks: boolean;
	public readonly writeChecks: boolean;
	public readonly sides: EmitSides;
	public readonly cursor: boolean;
	private readonly guards: ReadonlyMap<string, ts.Identifier>;

	/**
	 * Raises, for `side`, unless each guard `field` names admits `value`, in
	 * the order the field lists them (Transformer 5.32). Emits nothing where
	 * the side's flag is off, or the field names no guard.
	 */
	public checkGuards(
		field: FieldGuards & { readonly kind?: string },
		value: ts.Expression,
		side: "write" | "read",
		out: ts.Statement[],
		// Where the value's static type is not the guard's, as a whole tagged
		// union's is, it is cast to the guard's parameter. A `blob`'s always is,
		// and so is a union's, which reads as `unknown` where a member is opaque.
		cast = field.kind === "blob" || field.kind === "guardedUnion",
	): void {
		if (field.guards === undefined || !(side === "write" ? this.writeChecks : this.readChecks)) {
			return;
		}
		for (const key of field.guards) {
			const guard = this.guards.get(key);
			if (guard === undefined) {
				throw new Error(`surge: internal error -- no local for the guard "${key}"`);
			}
			out.push(
				this.throwIf(
					this.factory.createLogicalNot(
						this.factory.createCallExpression(guard, undefined, [
							cast
								? this.castTo(
										value,
										this.factory.createIndexedAccessTypeNode(
											this.factory.createTypeReferenceNode("Parameters", [
												this.factory.createTypeQueryNode(guard),
											]),
											this.factory.createLiteralTypeNode(this.factory.createNumericLiteral(0)),
										),
									)
								: value,
						]),
					),
					side === "write"
						? `serialize given a value its "${key}" guard rejects`
						: `deserialize read a value its "${key}" guard rejects`,
				),
			);
		}
	}

	/**
	 * Runs `attempt`, and gives back the names and locals it took when it
	 * returns `undefined`, so an attempt that fails changes nothing emitted
	 * after it.
	 */
	public tentatively<T>(attempt: () => T | undefined): T | undefined {
		const tempCounter = this.tempCounter;
		const liveLocals = this.liveLocals;
		const result = attempt();
		if (result === undefined) {
			this.tempCounter = tempCounter;
			this.liveLocals = liveLocals;
		}
		return result;
	}

	public fresh(base: string): ts.Identifier {
		this.tempCounter += 1;
		this.liveLocals += 1;
		return this.factory.createIdentifier(`${base}${this.tempCounter}`);
	}

	/** Calls a real `@rbxts/surge` export, tracked so the file-level import statement includes it. */
	public call(name: string, args: ts.Expression[]): ts.CallExpression {
		this.usedImports.add(name);
		return this.factory.createCallExpression(this.factory.createIdentifier(importAlias(name)), undefined, args);
	}

	/** Calls a locally-generated helper function (never an import from @rbxts/surge). */
	public callLocal(name: string, args: ts.Expression[]): ts.CallExpression {
		return this.factory.createCallExpression(this.factory.createIdentifier(name), undefined, args);
	}

	/**
	 * Calls a recursion helper's write function, which takes the write cursor
	 * and returns it past what the helper wrote. Inside the helper the cursor
	 * is a parameter rather than the closure's, so its reservations move a
	 * local.
	 */
	public callWriteHelper(helperName: string, value: ts.Expression): ts.Statement {
		this.usesWriteBytes = true;
		return this.assign(
			CURSOR,
			this.callLocal(`${helperName}_write`, [value, this.factory.createIdentifier(CURSOR)]),
		);
	}

	/** `value.name`, or `value["my-key"]`/`value[0]` when the name isn't a valid identifier. */
	public propertyAccess(value: ts.Expression, key: FieldKey): ts.Expression {
		const name = this.propertyName(key);
		return this.ts_.isIdentifier(name)
			? this.factory.createPropertyAccessExpression(value, name)
			: this.factory.createElementAccessExpression(value, name);
	}

	public propertyName(key: FieldKey): ts.Identifier | ts.StringLiteral | ts.NumericLiteral {
		if (key.numericKey) {
			return this.factory.createNumericLiteral(key.name);
		}
		return this.isIdentifierName(key.name)
			? this.factory.createIdentifier(key.name)
			: this.factory.createStringLiteral(key.name);
	}

	private isIdentifierName(name: string): boolean {
		const target = this.ts_.ScriptTarget.ESNext;
		const chars = [...name];
		return (
			chars.length > 0 &&
			chars.every((char, i) =>
				i === 0
					? this.ts_.isIdentifierStart(char.codePointAt(0)!, target)
					: this.ts_.isIdentifierPart(char.codePointAt(0)!, target),
			)
		);
	}

	/** Must be called before emitting the body of each generated function: the local budget is per function. */
	public beginFunction(): void {
		this.liveLocals = 0;
	}

	/**
	 * Has the `serialize` about to be emitted create its result at `size`
	 * and write into it (Transformer 5.20 in docs/specs/transformer.md): its
	 * buffer and its cursor are locals of `serialize`,
	 * which count toward its budget, and no reservation checks the capacity.
	 * `statements`, which bind the locals in `bindings` and run the loops that
	 * add up what `size` reads, run first. Called after {@link beginFunction}
	 * and before the body is emitted.
	 */
	public writeExactly(
		size: ts.Expression,
		statements: ReadonlyArray<ts.Statement>,
		bindings: ReadonlyMap<string, SizeBinding>,
	): void {
		this.writeSize = size;
		this.writeSizeStatements = statements;
		this.sizeBindings = bindings;
		this.liveLocals += 2;
	}

	/** The local the size bound for `value`, which the write reads instead of binding its own. */
	public boundBySize(value: ts.Expression): SizeBinding | undefined {
		const key = this.pathKey(value);
		return key === undefined ? undefined : this.sizeBindings.get(key);
	}

	/**
	 * `value` as text, when it is a path of property reads and literal indexes
	 * from a local, and `undefined` otherwise. The size and the write build
	 * the same path to the same value, so it keys what one binds for the other.
	 */
	public pathKey(value: ts.Expression): string | undefined {
		const ts_ = this.ts_;
		if (ts_.isIdentifier(value)) {
			return value.text;
		}
		let step: string;
		if (ts_.isPropertyAccessExpression(value) && ts_.isIdentifier(value.name)) {
			step = `.${value.name.text}`;
		} else if (ts_.isElementAccessExpression(value) && ts_.isNumericLiteral(value.argumentExpression)) {
			step = `[${value.argumentExpression.text}]`;
		} else if (ts_.isElementAccessExpression(value) && ts_.isStringLiteral(value.argumentExpression)) {
			step = `[${JSON.stringify(value.argumentExpression.text)}]`;
		} else {
			return undefined;
		}
		const object = this.pathKey(value.expression);
		return object === undefined ? undefined : object + step;
	}

	/**
	 * The scratch buffer, its capacity and the write cursor, for the head of
	 * the closure the serializer is emitted into. One buffer per serializer,
	 * not one per place: two serializers can then be in flight at once, which a
	 * single module-scoped buffer never allowed. A `serialize` that writes
	 * exactly declares its own instead, and one that writes locally has the
	 * closure keep only the buffer and its capacity between calls.
	 */
	public writeStateDecls(): ts.Statement[] {
		if (!this.usesWriteBytes || this.writeSize !== undefined) {
			return [];
		}
		if (this.writesLocally) {
			return [
				this.letStatement(KEPT_SCRATCH, this.bufferCall("create", [this.num(INITIAL_CAPACITY)])),
				this.letStatement(KEPT_CAPACITY, this.num(INITIAL_CAPACITY)),
			];
		}
		if (this.cursor) {
			// Set from the cursor each call: in `write` itself unless a recursion
			// helper reads it (`beginCursorWriteStatements`).
			return this.helperFields.size === 0
				? []
				: [
						this.letStatement(SCRATCH, this.bufferCall("create", [this.num(0)])),
						this.letStatement(CAPACITY, this.num(0)),
						this.letStatement(CURSOR, this.num(0)),
					];
		}
		return [
			this.letStatement(SCRATCH, this.bufferCall("create", [this.num(INITIAL_CAPACITY)])),
			this.letStatement(CAPACITY, this.num(INITIAL_CAPACITY)),
			this.letStatement(CURSOR, this.num(0)),
		];
	}

	/**
	 * Has the `serialize` about to be emitted hold the scratch buffer, its
	 * capacity and the write cursor in locals of its own, which count toward
	 * its budget, where it does not write exactly and no recursion helper
	 * reads them: a helper reserves through the closure's buffer and capacity,
	 * and may grow them while its caller holds the old ones (Transformer 5.3
	 * in docs/specs/transformer.md). Called after
	 * {@link writeExactly} would be and before the body is emitted.
	 */
	public writeLocally(): void {
		if (this.writeSize !== undefined || this.helperFields.size > 0) {
			return;
		}
		this.writesLocally = true;
		this.liveLocals += 3;
	}

	/**
	 * Has the `deserialize` about to be emitted hold the input buffer and the
	 * read cursor in locals of its own, which count toward its budget, where
	 * no recursion helper reads them: a helper's read function takes no
	 * arguments and reads the closure's (Transformer 5.3 in
	 * docs/specs/transformer.md). Called after
	 * {@link beginFunction} and before the body is emitted.
	 */
	public readLocally(): void {
		if (this.helperFields.size > 0) {
			return;
		}
		this.readsLocally = true;
		this.liveLocals += this.readChecks ? 3 : 2;
	}

	/**
	 * The input buffer and the read cursor, as {@link writeStateDecls}. A
	 * `deserialize` that reads locally declares its own instead.
	 */
	public readStateDecls(): ts.Statement[] {
		if (!this.usesReadBytes || this.readsLocally) {
			return [];
		}
		const decls = [
			this.letStatement(READ_BUFFER, this.bufferCall("create", [this.num(0)])),
			this.letStatement(READ_CURSOR, this.num(0)),
		];
		// One `buffer.len` per `deserialize()` rather than one per check.
		if (this.readChecks) {
			decls.push(this.letStatement(READ_LENGTH, this.num(0)));
		}
		return decls;
	}

	/**
	 * Opens a `serialize()`: everything written last call is forgotten by
	 * moving one number, or, writing locally, by starting a local cursor at
	 * the head of the buffer the closure kept, or, writing exactly, the result
	 * is created at its size and the cursor starts at its head. A shape that
	 * reserves nothing creates no result, and binds only the size's locals that
	 * `body`, the statements after these, reads.
	 */
	public beginWriteStatements(body: ReadonlyArray<ts.Statement>): ts.Statement[] {
		if (!this.usesWriteBytes) {
			return this.sizeLocalsReadBy(body);
		}
		const f = this.factory;
		if (this.writeSize !== undefined) {
			return [
				...this.writeSizeStatements,
				this.constStatement(f.createIdentifier(SCRATCH), this.bufferCall("create", [this.writeSize])),
				this.letStatement(CURSOR, this.num(0)),
			];
		}
		if (this.writesLocally) {
			return [
				this.letStatement(SCRATCH, f.createIdentifier(KEPT_SCRATCH)),
				this.letStatement(CAPACITY, f.createIdentifier(KEPT_CAPACITY)),
				this.letStatement(CURSOR, this.num(0)),
			];
		}
		return [this.assign(CURSOR, this.num(0))];
	}

	/**
	 * The size's statements whose local `body` reads, itself or through a later
	 * one of them. A tuple of constants is bound and never read, and a local
	 * left unread would fail a consumer's `noUnusedLocals`. The write reads a
	 * bound local as the very node the size declared, so nodes are compared.
	 */
	private sizeLocalsReadBy(body: ReadonlyArray<ts.Statement>): ts.Statement[] {
		const reads = (node: ts.Node, local: ts.Node): boolean =>
			node === local || (this.ts_.forEachChild(node, (child) => reads(child, local) || undefined) ?? false);
		const kept: ts.Statement[] = [];
		for (const statement of [...this.writeSizeStatements].reverse()) {
			const local = this.ts_.isVariableStatement(statement) && statement.declarationList.declarations[0].name;
			if (!local || [...kept, ...body].some((later) => reads(later, local))) {
				kept.unshift(statement);
			}
		}
		return kept;
	}

	/**
	 * Closes a `serialize()` that writes locally, before its return: the
	 * closure keeps the buffer, grown or not, and its capacity, so the next
	 * call starts from them. A call that raises after a grow skips this, and
	 * the closure keeps the smaller buffer, which a later call grows again.
	 */
	public endWriteStatements(): ts.Statement[] {
		if (!this.usesWriteBytes || !this.writesLocally) {
			return [];
		}
		const f = this.factory;
		return [
			this.assign(KEPT_SCRATCH, f.createIdentifier(SCRATCH)),
			this.assign(KEPT_CAPACITY, f.createIdentifier(CAPACITY)),
		];
	}

	/**
	 * Opens a `deserialize()`, taking the buffer the caller passed, read from
	 * `start`: its head, or a cursor codec's offset.
	 */
	public beginReadStatements(input: ts.Expression, start: ts.Expression = this.num(0)): ts.Statement[] {
		if (!this.usesReadBytes) {
			return [];
		}
		if (this.readsLocally) {
			const buffer = this.factory.createIdentifier(READ_BUFFER);
			const locals = [this.constStatement(buffer, input), this.letStatement(READ_CURSOR, start)];
			if (this.readChecks) {
				locals.push(
					this.constStatement(this.factory.createIdentifier(READ_LENGTH), this.bufferCall("len", [buffer])),
				);
			}
			return locals;
		}
		const statements = [this.assign(READ_BUFFER, input), this.assign(READ_CURSOR, start)];
		if (this.readChecks) {
			statements.push(
				this.assign(READ_LENGTH, this.bufferCall("len", [this.factory.createIdentifier(READ_BUFFER)])),
			);
		}
		return statements;
	}

	/**
	 * Counts the locals of the blob channel's state toward the budget of the
	 * function about to be emitted, where that function holds them: a shape
	 * that holds a blob and reaches no recursion helper, whose function would
	 * read the closure's instead (Transformer 5.9 in docs/specs/transformer.md
	 *). The write side holds its list and its count, and the
	 * read side its list and its index. Called after {@link beginFunction} and
	 * before the body is emitted.
	 */
	public countBlobLocals(field: Field): void {
		if (this.helperFields.size === 0 && holdsBlob(field)) {
			// The list and its count on the write side, the list and its index
			// on the read side.
			this.liveLocals += 2;
		}
	}

	/**
	 * Stores `value` at the next index of the blob list `serialize` returns,
	 * and counts it, inline. A `nil` is neither stored nor counted, so a
	 * missing blob leaves no hole in the list (Wire format 6.7), as
	 * `table.insert` did, without finding the list's length for each blob.
	 * `present` skips the test where the caller has made it already.
	 */
	public pushBlob(value: ts.Expression, out: ts.Statement[], present = false): void {
		this.usesWriteBlobs = true;
		const f = this.factory;
		const syntax = this.ts_.SyntaxKind;
		const statements: ts.Statement[] = [];
		let blob = value;
		if (!this.ts_.isIdentifier(value)) {
			blob = this.fresh("blob");
			statements.push(this.constStatement(blob as ts.Identifier, value));
		}
		const count = f.createIdentifier(WRITE_BLOB_COUNT);
		const store = [
			f.createExpressionStatement(
				f.createBinaryExpression(
					f.createElementAccessExpression(f.createIdentifier(WRITE_BLOBS), count),
					syntax.EqualsToken,
					this.castTo(blob, f.createTypeReferenceNode("defined")),
				),
			),
			f.createExpressionStatement(f.createBinaryExpression(count, syntax.PlusEqualsToken, this.num(1))),
		];
		if (present) {
			out.push(...statements, ...store);
			return;
		}
		statements.push(
			f.createIfStatement(
				f.createBinaryExpression(blob, syntax.ExclamationEqualsEqualsToken, f.createIdentifier("undefined")),
				f.createBlock(store, true),
			),
		);
		// A block of its own, so the local holding the blob ends with it.
		out.push(statements.length === 1 ? statements[0] : f.createBlock(statements, true));
	}

	/**
	 * Reads the next blob of the list `deserialize` was given into a local,
	 * inline, and returns the local. Both errors are raised with or without
	 * checks (Runtime API 4.5 and 4.6 in docs/specs/runtime-api.md in the surge
	 * repo).
	 */
	public nextBlob(out: ts.Statement[]): ts.Expression {
		this.usesReadBlobs = true;
		const f = this.factory;
		const syntax = this.ts_.SyntaxKind;
		const blobs = f.createIdentifier(READ_BLOBS);
		const index = f.createIdentifier(READ_BLOB_INDEX);
		const present = f.createNonNullExpression(blobs);
		const value = this.fresh("blob");
		out.push(
			this.throwIf(
				f.createBinaryExpression(blobs, syntax.EqualsEqualsEqualsToken, f.createIdentifier("undefined")),
				"deserialize() encountered a blob field but its input has no blobs array",
			),
			this.throwIf(
				f.createBinaryExpression(index, syntax.GreaterThanEqualsToken, this.sizeOf(present)),
				"deserialize read past the end of the blobs array",
			),
			this.constStatement(
				value,
				this.castTo(f.createElementAccessExpression(present, index), f.createTypeReferenceNode("defined")),
			),
			f.createExpressionStatement(f.createBinaryExpression(index, syntax.PlusEqualsToken, this.num(1))),
		);
		return value;
	}

	/**
	 * Opens the blob list a `serialize()` returns: a new one each call,
	 * because the caller keeps the one it was given.
	 */
	public beginWriteBlobsStatements(): ts.Statement[] {
		if (!this.usesWriteBlobs) {
			return [];
		}
		const f = this.factory;
		const empty = f.createArrayLiteralExpression([]);
		if (this.helperFields.size === 0) {
			// `new Array(length)` compiles to `table.create(length)`.
			const list =
				this.writeBlobsLength === undefined
					? empty
					: f.createNewExpression(
							f.createIdentifier("Array"),
							[f.createTypeReferenceNode("defined")],
							[this.writeBlobsLength],
						);
			return [
				this.typedStatement(WRITE_BLOBS, this.blobListType(false), list, this.ts_.NodeFlags.Const),
				this.letStatement(WRITE_BLOB_COUNT, this.num(0)),
			];
		}
		return [this.assign(WRITE_BLOBS, empty), this.assign(WRITE_BLOB_COUNT, this.num(0))];
	}

	/** The blob list a `serialize()` returns. */
	public writeBlobsExpression(): ts.Expression {
		return this.factory.createIdentifier(WRITE_BLOBS);
	}

	/** Opens a `deserialize()`'s blob list: `blobs`, read from its first blob on. */
	public beginReadBlobsStatements(blobs: ts.Expression, start: ts.Expression = this.num(0)): ts.Statement[] {
		if (!this.usesReadBlobs) {
			return [];
		}
		if (this.helperFields.size === 0) {
			return [
				this.typedStatement(READ_BLOBS, this.blobListType(true), blobs, this.ts_.NodeFlags.Const),
				this.letStatement(READ_BLOB_INDEX, start),
			];
		}
		return [this.assign(READ_BLOBS, blobs), this.assign(READ_BLOB_INDEX, start)];
	}

	/**
	 * Has the `serialize` of a cursor codec about to be emitted hold the scratch
	 * path's state, the buffer, its capacity and the write cursor, in locals of
	 * its own, set from the caller's cursor, where no recursion helper reads
	 * them. Called after {@link beginFunction} and before the body is emitted.
	 */
	public writeIntoCursor(): void {
		if (this.helperFields.size === 0) {
			this.liveLocals += 3;
		}
	}

	/**
	 * Opens a cursor codec's `serialize`: the buffer and the write cursor are the
	 * cursor's, and the capacity the buffer's length, so the body's
	 * reservations grow the caller's buffer as they grow a scratch buffer.
	 */
	public beginCursorWriteStatements(cursor: ts.Expression): ts.Statement[] {
		if (!this.usesWriteBytes) {
			return [];
		}
		const f = this.factory;
		const scratch = f.createIdentifier(SCRATCH);
		const buffer = f.createPropertyAccessExpression(cursor, "buffer");
		const offset = f.createPropertyAccessExpression(cursor, "offset");
		if (this.helperFields.size === 0) {
			return [
				this.letStatement(SCRATCH, buffer),
				this.letStatement(CAPACITY, this.bufferCall("len", [scratch])),
				this.letStatement(CURSOR, offset),
			];
		}
		return [
			this.assign(SCRATCH, buffer),
			this.assign(CAPACITY, this.bufferCall("len", [scratch])),
			this.assign(CURSOR, offset),
		];
	}

	/** Closes a cursor codec's `serialize`: the cursor takes the buffer, grown or not, and the offset past the value. */
	public endCursorWriteStatements(cursor: ts.Expression): ts.Statement[] {
		if (!this.usesWriteBytes) {
			return [];
		}
		const f = this.factory;
		const store = (name: string, value: string) =>
			f.createExpressionStatement(
				f.createBinaryExpression(
					f.createPropertyAccessExpression(cursor, name),
					this.ts_.SyntaxKind.EqualsToken,
					f.createIdentifier(value),
				),
			);
		return [store("buffer", SCRATCH), store("offset", CURSOR)];
	}

	/**
	 * Opens a cursor codec's blob list: the cursor's, appended to after the
	 * blobs already in it.
	 */
	public beginCursorWriteBlobsStatements(cursor: ts.Expression): ts.Statement[] {
		if (!this.usesWriteBlobs) {
			return [];
		}
		const f = this.factory;
		const blobs = f.createPropertyAccessExpression(cursor, "blobs");
		const count = this.sizeOf(f.createIdentifier(WRITE_BLOBS));
		if (this.helperFields.size === 0) {
			return [
				this.typedStatement(WRITE_BLOBS, this.blobListType(false), blobs, this.ts_.NodeFlags.Const),
				this.letStatement(WRITE_BLOB_COUNT, count),
			];
		}
		return [this.assign(WRITE_BLOBS, blobs), this.assign(WRITE_BLOB_COUNT, count)];
	}

	/** Closes a cursor codec's `deserialize`: the cursor takes the offset and the blob index past the value. */
	public endCursorReadStatements(cursor: ts.Expression): ts.Statement[] {
		const f = this.factory;
		const store = (name: string, value: string) =>
			f.createExpressionStatement(
				f.createBinaryExpression(
					f.createPropertyAccessExpression(cursor, name),
					this.ts_.SyntaxKind.EqualsToken,
					f.createIdentifier(value),
				),
			);
		const statements: ts.Statement[] = [];
		if (this.usesReadBytes) {
			statements.push(store("offset", READ_CURSOR));
		}
		if (this.usesReadBlobs) {
			statements.push(store("blobIndex", READ_BLOB_INDEX));
		}
		return statements;
	}

	/**
	 * The blob channel's state, for the head of the closure, where a shape
	 * that reaches a recursion helper holds it so that the helper reads it.
	 */
	public blobStateDecls(): ts.Statement[] {
		if (this.helperFields.size === 0) {
			return [];
		}
		const decls: ts.Statement[] = [];
		const let_ = this.ts_.NodeFlags.Let;
		if (this.usesWriteBlobs) {
			decls.push(
				this.typedStatement(
					WRITE_BLOBS,
					this.blobListType(false),
					this.factory.createArrayLiteralExpression([]),
					let_,
				),
				this.letStatement(WRITE_BLOB_COUNT, this.num(0)),
			);
		}
		if (this.usesReadBlobs) {
			decls.push(
				this.typedStatement(
					READ_BLOBS,
					this.blobListType(true),
					this.factory.createIdentifier("undefined"),
					let_,
				),
				this.letStatement(READ_BLOB_INDEX, this.num(0)),
			);
		}
		return decls;
	}

	/** `Array<defined>`, or with `undefined` for a list a caller may leave out. */
	private blobListType(orUndefined: boolean): ts.TypeNode {
		const f = this.factory;
		const list = f.createTypeReferenceNode("Array", [f.createTypeReferenceNode("defined")]);
		return orUndefined
			? f.createUnionTypeNode([list, f.createKeywordTypeNode(this.ts_.SyntaxKind.UndefinedKeyword)])
			: list;
	}

	private typedStatement(
		name: string,
		type: ts.TypeNode,
		initializer: ts.Expression,
		flags: ts.NodeFlags,
	): ts.Statement {
		const f = this.factory;
		return f.createVariableStatement(
			undefined,
			f.createVariableDeclarationList(
				[f.createVariableDeclaration(f.createIdentifier(name), undefined, type, initializer)],
				flags,
			),
		);
	}

	/**
	 * Closes a `serialize()`. A shape that reserved nothing -- every field a
	 * blob -- has no scratch buffer to copy out of, and an empty result is what
	 * the copy would have produced. One that writes exactly returns the buffer
	 * it wrote into.
	 */
	public finishWriteExpression(): ts.Expression {
		if (!this.usesWriteBytes) {
			return this.bufferCall("create", [this.num(0)]);
		}
		return this.writeSize !== undefined
			? this.factory.createIdentifier(SCRATCH)
			: this.call("finishWrite", [this.factory.createIdentifier(SCRATCH), this.factory.createIdentifier(CURSOR)]);
	}

	public letStatement(name: string, initializer: ts.Expression): ts.Statement {
		return this.factory.createVariableStatement(
			undefined,
			this.factory.createVariableDeclarationList(
				[
					this.factory.createVariableDeclaration(
						this.factory.createIdentifier(name),
						undefined,
						undefined,
						initializer,
					),
				],
				this.ts_.NodeFlags.Let,
			),
		);
	}

	public measure(emit: (out: ts.Statement[]) => void): ScopedItem {
		const before = this.liveLocals;
		const statements: ts.Statement[] = [];
		emit(statements);
		return { statements, locals: this.liveLocals - before };
	}

	/** Whether the items just measured took the current function past `LOCALS_BUDGET`, so `pushScoped` will use blocks. */
	public needsBlocks(): boolean {
		return this.liveLocals > LOCALS_BUDGET;
	}

	/**
	 * Appends independently emitted items to `out`: inline while the function
	 * is within `LOCALS_BUDGET`, otherwise as consecutive blocks. No item may
	 * refer to a local that another item declares.
	 */
	public pushScoped(items: ReadonlyArray<ScopedItem>, out: ts.Statement[]): void {
		if (!this.needsBlocks()) {
			for (const item of items) {
				out.push(...item.statements);
			}
			return;
		}
		let group: ts.Statement[] = [];
		let groupLocals = 0;
		const flush = () => {
			if (group.length > 0) {
				out.push(this.factory.createBlock(group, true));
			}
			group = [];
			groupLocals = 0;
		};
		for (const item of items) {
			if (groupLocals > 0 && groupLocals + item.locals > LOCALS_PER_BLOCK) {
				flush();
			}
			group.push(...item.statements);
			groupLocals += item.locals;
			this.liveLocals -= item.locals;
		}
		flush();
	}

	public num(n: number): ts.Expression {
		// `createNumericLiteral` asserts on a negative number: the minus sign is an operator.
		return n < 0
			? this.factory.createPrefixUnaryExpression(
					this.ts_.SyntaxKind.MinusToken,
					this.factory.createNumericLiteral(-n),
				)
			: this.factory.createNumericLiteral(n);
	}

	public constStatement(name: ts.Identifier, initializer: ts.Expression): ts.Statement {
		return this.factory.createVariableStatement(
			undefined,
			this.factory.createVariableDeclarationList(
				[this.factory.createVariableDeclaration(name, undefined, undefined, initializer)],
				this.ts_.NodeFlags.Const,
			),
		);
	}

	/**
	 * A write loop over `value[from]` up to but not including `value[to]`, for
	 * a body that indexes the value rather than iterating it. A C-style `for`
	 * counts from 0 as TypeScript's `value[i]` does, where a body in
	 * `countedLoop`'s `$range` subtracts 1 from its index. The exact form's
	 * bound is a numeric literal, which roblox-ts can prove is an integer, so
	 * this still lowers to a numeric `for`.
	 */
	public indexedLoop(index: ts.Identifier, from: number, to: ts.Expression, body: ts.Statement[]): ts.Statement {
		const f = this.factory;
		return f.createForStatement(
			f.createVariableDeclarationList(
				[f.createVariableDeclaration(index, undefined, undefined, this.num(from))],
				this.ts_.NodeFlags.Let,
			),
			f.createBinaryExpression(index, this.ts_.SyntaxKind.LessThanToken, to),
			f.createPostfixIncrement(index),
			f.createBlock(body, true),
		);
	}

	/**
	 * A read loop whose `index` runs from 1 to `count`.
	 *
	 * `$range` is roblox-ts's numeric-for macro: `for (const i of $range(1,
	 * count))` lowers to `for i = 1, count do`. A plain
	 * `for (let i = 0; i < count; i++)` does not -- roblox-ts only emits a
	 * numeric `for` when it can prove the bound is an integer
	 * (`transformForStatement.js`'s `isProbablyInteger`), and a
	 * `buffer.readu32` result is just `number`, so it lowers to a `while`
	 * loop with a `_shouldIncrement` flag that every element read pays for.
	 * A body that never reads the index names it with a leading `_`, because
	 * TypeScript reports an unused `for`-`of` variable under `noUnusedLocals`
	 * unless it does: the generated file is type-checked in the consumer's
	 * own project, under the consumer's own options.
	 */
	public countedLoop(index: ts.Identifier, count: ts.Expression, body: ts.Statement[]): ts.Statement {
		const f = this.factory;
		return f.createForOfStatement(
			undefined,
			f.createVariableDeclarationList([f.createVariableDeclaration(index)], this.ts_.NodeFlags.Const),
			f.createCallExpression(f.createIdentifier("$range"), undefined, [this.num(1), count]),
			f.createBlock(body, true),
		);
	}

	/**
	 * Binds a side-effecting read expression (one that advances a cursor when
	 * evaluated, rather than being preceded by the statement that reserves its
	 * bytes) to a `const` in statement order, and returns the identifier in
	 * its place. `readObjectInline` pushes each field's read statements in
	 * field order but evaluates each field's returned expression later,
	 * inside the object literal -- sound only if every such expression is
	 * side-effect free. A bare `object`/`recursiveRef` helper call is not, so
	 * its `readField` case routes through this instead of returning the call
	 * expression directly, and a `blob`'s read binds its own local (the
	 * read-order-side-effects finding in
	 * docs/research/september-2026-review.md).
	 */
	public bindSideEffect(expr: ts.Expression, out: ts.Statement[]): ts.Expression {
		const tmp = this.fresh("val");
		out.push(this.constStatement(tmp, expr));
		return tmp;
	}

	/**
	 * Reserves `size` bytes and returns the buffer and the position to use,
	 * plus the statements that declare them, which the caller pushes.
	 *
	 * While a run is open (see {@link withAllocRun}) the bytes come out of
	 * the run's single reservation instead: the first caller emits the one
	 * reservation for the whole run, and each later caller gets a position
	 * local computed from it -- a register move, not even the four
	 * instructions below.
	 */
	public destructureAlloc(
		fnName: "alloc" | "readAlloc",
		size: number | ts.Expression,
	): { buf: ts.Identifier; pos: ts.Identifier; statements: ts.Statement[] } {
		const run = this.run;
		if (run !== undefined) {
			// `fixedBytes` admits only fields that reserve a constant number
			// of bytes from the matching function, so neither can happen; a
			// standalone reservation in the middle of a run would put its
			// bytes after the run's, which is not where the read side looks.
			if (fnName !== run.fnName || typeof size !== "number") {
				throw new Error("surge: a field inside an alloc run reserved on its own");
			}
			if (run.used + size > run.total) {
				throw new Error(`surge: an alloc run overran ${run.total} bytes`);
			}
			const offset = run.used;
			run.used += size;
			if (offset === 0 && run.pos !== undefined) {
				return { buf: run.buf!, pos: run.pos, statements: [] };
			}
			if (offset === 0) {
				const first = this.rawDestructureAlloc(fnName, run.total);
				run.buf = first.buf;
				run.pos = first.pos;
				return first;
			}
			const pos = this.fresh("pos");
			return {
				buf: run.buf!,
				pos,
				statements: [this.constStatement(pos, this.offsetFrom(run.pos!, offset))],
			};
		}
		return this.rawDestructureAlloc(fnName, size);
	}

	/**
	 * Reads the count a `str` or a `buffer` writes ahead of its bytes, and
	 * reserves the count and the bytes with one move of the read cursor. The
	 * count is read before the cursor moves, so under `readChecks` it is
	 * bounded first, and the bytes after the move. A variable-length count
	 * (`width` `undefined`) reads its first byte, and the rest of a long form
	 * where that byte is a marker. Returns the count and where the bytes start.
	 *
	 * With `run`, the same move of the cursor covers a run of fixed-size bytes
	 * beside them (Transformer 5.19), and so does each bound: one before the
	 * count reads the count from past the run, and one after the bytes starts
	 * where they end.
	 */
	public readCountedBytes(
		width: LengthWidth | undefined,
		out: ts.Statement[],
		run?: JoinedRead,
	): { len: ts.Identifier; bytes: Slot } {
		if (this.run !== undefined) {
			throw new Error("surge: a field inside an alloc run reserved on its own");
		}
		this.usesReadBytes = true;
		const f = this.factory;
		const syntax = this.ts_.SyntaxKind;
		const countBytes = width === undefined ? 1 : WIDTH_BYTES[width];
		let base: ts.Identifier;
		if (run?.side === "before") {
			base = run.start;
		} else {
			base = this.fresh("pos");
			out.push(this.constStatement(base, f.createIdentifier(READ_CURSOR)));
		}
		// The count is `lead` bytes past `base`: past the run read before it.
		const lead = run?.side === "before" ? run.bytes : 0;
		const pos = this.offsetFrom(base, lead);
		const pastEnd = (end: ts.Expression) =>
			this.throwIf(
				f.createBinaryExpression(end, syntax.GreaterThanToken, f.createIdentifier(READ_LENGTH)),
				"deserialize read past the end of the input buffer",
			);
		if (this.readChecks) {
			out.push(pastEnd(this.offsetFrom(base, lead + countBytes)));
		}
		const len = this.fresh("len");
		let bytes: Slot;
		let end: ts.Expression;
		if (width === undefined) {
			const at = this.fresh("at");
			out.push(
				this.letLocal(len, this.bufferCall("readu8", [f.createIdentifier(READ_BUFFER), pos])),
				this.letLocal(at, this.offsetFrom(base, lead + 1)),
				this.readLongCountInto(pos, len, at),
			);
			end = f.createBinaryExpression(at, syntax.PlusToken, len);
			bytes = { buf: f.createIdentifier(READ_BUFFER), pos: at, offset: 0 };
		} else {
			out.push(this.constStatement(len, this.readNumberAt(width, f.createIdentifier(READ_BUFFER), pos)));
			end = f.createBinaryExpression(this.offsetFrom(base, lead + countBytes), syntax.PlusToken, len);
			bytes = { buf: f.createIdentifier(READ_BUFFER), pos: base, offset: lead + countBytes };
		}
		if (run?.side === "after") {
			out.push(
				this.constStatement(run.start, end),
				this.assign(READ_CURSOR, this.offsetFrom(run.start, run.bytes)),
			);
		} else {
			out.push(this.assign(READ_CURSOR, end));
		}
		if (this.readChecks) {
			out.push(pastEnd(f.createIdentifier(READ_CURSOR)));
		}
		return { len, bytes };
	}

	/** `let <name> = <initializer>`, for a local a later statement assigns. */
	public letLocal(name: ts.Identifier, initializer: ts.Expression): ts.Statement {
		return this.factory.createVariableStatement(
			undefined,
			this.factory.createVariableDeclarationList(
				[this.factory.createVariableDeclaration(name, undefined, undefined, initializer)],
				this.ts_.NodeFlags.Let,
			),
		);
	}

	/**
	 * The reservation itself, inline: take the cursor, advance it, and on the
	 * write side compare against the capacity and grow on the branch that is
	 * not taken, unless the `serialize` writes exactly (see
	 * {@link writeExactly}). The cursor and the buffer are locals of the
	 * closure this code is emitted into, or of the function it is emitted
	 * into (see {@link writeLocally} and {@link readLocally}), not module
	 * state in `@rbxts/surge`, which is what makes this four instructions
	 * instead of a call into another module. What removing that call was worth
	 * is in docs/research/generated-code-against-hand-written.md in the surge
	 * repo.
	 *
	 * `buf` is the state identifier itself rather than a fresh local, so every
	 * `buffer.writeXX` reads whichever buffer is current -- which is what makes
	 * a growth between two reservations safe, and what `backpatchU32` used to
	 * need a runtime function for.
	 */
	private rawDestructureAlloc(
		fnName: "alloc" | "readAlloc",
		size: number | ts.Expression,
	): { buf: ts.Identifier; pos: ts.Identifier; statements: ts.Statement[] } {
		const f = this.factory;
		const pos = this.fresh("pos");
		const sizeExpr = typeof size === "number" ? this.num(size) : size;
		if (fnName === "readAlloc") {
			this.usesReadBytes = true;
			const statements = [
				this.constStatement(pos, f.createIdentifier(READ_CURSOR)),
				this.assign(READ_CURSOR, f.createBinaryExpression(pos, this.ts_.SyntaxKind.PlusToken, sizeExpr)),
			];
			if (this.readChecks) {
				statements.push(
					this.throwIf(
						f.createBinaryExpression(
							f.createIdentifier(READ_CURSOR),
							this.ts_.SyntaxKind.GreaterThanToken,
							f.createIdentifier(READ_LENGTH),
						),
						"deserialize read past the end of the input buffer",
					),
				);
			}
			return { buf: f.createIdentifier(READ_BUFFER), pos, statements };
		}
		this.usesWriteBytes = true;
		return {
			buf: f.createIdentifier(SCRATCH),
			pos,
			statements: [this.constStatement(pos, f.createIdentifier(CURSOR)), ...this.reserveFrom(pos, sizeExpr)],
		};
	}

	/**
	 * Moves the write cursor to `size` bytes past `start`, and grows the
	 * buffer where the cursor passes the capacity, keeping the bytes before
	 * `start`, unless the `serialize` writes exactly: its buffer was created
	 * at the size of everything the call writes.
	 */
	public reserveFrom(start: ts.Identifier, size: ts.Expression): ts.Statement[] {
		this.usesWriteBytes = true;
		const f = this.factory;
		const move = this.assign(CURSOR, f.createBinaryExpression(start, this.ts_.SyntaxKind.PlusToken, size));
		if (this.writeSize !== undefined) {
			return [move];
		}
		return [
			move,
			f.createIfStatement(
				f.createBinaryExpression(
					f.createIdentifier(CURSOR),
					this.ts_.SyntaxKind.GreaterThanToken,
					f.createIdentifier(CAPACITY),
				),
				f.createBlock(
					[
						this.assignAll(
							[SCRATCH, CAPACITY],
							this.call("grow", [f.createIdentifier(SCRATCH), start, f.createIdentifier(CURSOR)]),
						),
					],
					true,
				),
			),
		];
	}

	/** The scratch buffer a reservation writes into, read at each write. */
	public scratch(): ts.Identifier {
		return this.factory.createIdentifier(SCRATCH);
	}

	/**
	 * Declares a position local holding the write or read cursor, without
	 * moving the cursor: the start of a reservation that each branch after it
	 * makes with {@link reserveFrom}, or of bytes read from one move of the
	 * cursor.
	 */
	public takePosition(side: "alloc" | "readAlloc", out: ts.Statement[]): ts.Identifier {
		if (side === "alloc") {
			this.usesWriteBytes = true;
		} else {
			this.usesReadBytes = true;
		}
		const pos = this.fresh("pos");
		out.push(this.constStatement(pos, this.factory.createIdentifier(side === "alloc" ? CURSOR : READ_CURSOR)));
		return pos;
	}

	/** Declares a position local `bytes` before the write cursor: where the last `bytes` reserved start. */
	public positionBeforeCursor(bytes: number, out: ts.Statement[]): ts.Identifier {
		const f = this.factory;
		const pos = this.fresh("pos");
		out.push(
			this.constStatement(
				pos,
				f.createBinaryExpression(f.createIdentifier(CURSOR), this.ts_.SyntaxKind.MinusToken, this.num(bytes)),
			),
		);
		return pos;
	}

	/** `name = value;`, for the cursor state. */
	public assign(name: string, value: ts.Expression): ts.Statement {
		return this.factory.createExpressionStatement(
			this.factory.createBinaryExpression(
				this.factory.createIdentifier(name),
				this.ts_.SyntaxKind.EqualsToken,
				value,
			),
		);
	}

	/** `[a, b] = value;`, which roblox-ts lowers to one assignment of a call's `LuaTuple`. */
	private assignAll(names: ReadonlyArray<string>, value: ts.Expression): ts.Statement {
		const f = this.factory;
		return f.createExpressionStatement(
			f.createBinaryExpression(
				f.createArrayLiteralExpression(names.map((name) => f.createIdentifier(name))),
				this.ts_.SyntaxKind.EqualsToken,
				value,
			),
		);
	}

	/**
	 * Writes a variable-length count of 254 or more (Wire format 6.9), and the
	 * bytes of a `str` or a `buffer` after it, with one call into the package
	 * that reserves them and returns the write cursor after them (Transformer
	 * 5.28). Into a buffer sized for the whole value it is `writeLong<kind>`;
	 * into a scratch buffer it is `growLong<kind>`, which grows the buffer
	 * where they do not fit and returns it with its capacity.
	 */
	public writeLongForm(kind: "Count" | "String" | "Buffer", args: ts.Expression[]): ts.Statement {
		const f = this.factory;
		this.usesWriteBytes = true;
		const cursor = f.createIdentifier(CURSOR);
		const scratch = f.createIdentifier(SCRATCH);
		if (this.writeSize !== undefined) {
			return this.assign(CURSOR, this.call(`writeLong${kind}`, [scratch, cursor, ...args]));
		}
		return this.assignAll(
			[SCRATCH, CAPACITY, CURSOR],
			this.call(`growLong${kind}`, [scratch, f.createIdentifier(CAPACITY), cursor, ...args]),
		);
	}

	/**
	 * Casts `expr` to `typeNode`, through `unknown` (never straight to `any`:
	 * roblox-ts refuses to compile a call or property access on an
	 * `any`-typed value -- confirmed by hitting exactly that compiler
	 * error). Needed wherever a union's static type doesn't have the
	 * specific variant's shape/properties (every variant branch of a
	 * tagged/guarded union): TypeScript still typechecks this generated
	 * code, and narrowing a union by an index computed at runtime isn't
	 * something its control-flow analysis can follow.
	 */
	public castTo(expr: ts.Expression, typeNode: ts.TypeNode): ts.Expression {
		const f = this.factory;
		return f.createAsExpression(
			f.createAsExpression(expr, f.createKeywordTypeNode(this.ts_.SyntaxKind.UnknownKeyword)),
			typeNode,
		);
	}

	/** `expr.size()` -- roblox-ts arrays and tuples have no `.length`; `size()` (compiling to `#expr`) is the real API. */
	public sizeOf(expr: ts.Expression): ts.Expression {
		return this.factory.createCallExpression(
			this.factory.createPropertyAccessExpression(expr, "size"),
			undefined,
			[],
		);
	}

	public bufferCall(method: string, args: ts.Expression[]): ts.Expression {
		return this.factory.createCallExpression(
			this.factory.createPropertyAccessExpression(this.factory.createIdentifier("buffer"), method),
			undefined,
			args,
		);
	}

	/**
	 * A rejection, as a raised string so a caller's `pcall` sees the same shape
	 * it sees from the Luau `buffer` errors these replace. The message says what
	 * failed and never quotes a number out of the payload: the bytes are the
	 * hostile input, and a message is not the place to repeat them. It is
	 * raised at level 0, where a `throw` compiles to `error` at level 1, which
	 * puts the chunk and line ahead of the message and hides its prefix.
	 */
	public throwIf(condition: ts.Expression, message: string): ts.Statement {
		const f = this.factory;
		return f.createIfStatement(
			condition,
			f.createBlock(
				[
					f.createExpressionStatement(
						this.callLocal("error", [f.createStringLiteral(`${ERROR_PREFIX}${message}`), this.num(0)]),
					),
				],
				true,
			),
		);
	}

	/**
	 * Luau's `buffer` has no 24-bit calls, so `u24` and `i24` are a `u16` of
	 * the low bits and a `u8` of the high bits. `bit32` reduces a negative
	 * number modulo 2^32, so the same two writes store an `i24` in two's
	 * complement with no branch on the sign.
	 */
	public writeNumberAt(
		width: NumWidth,
		buf: ts.Expression,
		pos: ts.Expression,
		value: ts.Expression,
	): ts.Statement[] {
		const f = this.factory;
		if (width !== "u24" && width !== "i24") {
			return [f.createExpressionStatement(this.bufferCall(`write${width}`, [buf, pos, value]))];
		}
		const low = f.createBinaryExpression(value, this.ts_.SyntaxKind.AmpersandToken, this.num(0xffff));
		const high = f.createBinaryExpression(
			f.createParenthesizedExpression(
				f.createBinaryExpression(
					value,
					this.ts_.SyntaxKind.GreaterThanGreaterThanGreaterThanToken,
					this.num(16),
				),
			),
			this.ts_.SyntaxKind.AmpersandToken,
			this.num(0xff),
		);
		return [
			f.createExpressionStatement(this.bufferCall("writeu16", [buf, pos, low])),
			f.createExpressionStatement(this.bufferCall("writeu8", [buf, this.offsetFrom(pos, 2), high])),
		];
	}

	/**
	 * The bytes a variable-length count of `count` takes (Wire format 6.9 in
	 * docs/specs/wire-format.md): one below `LONG_COUNT_MARKER`, three up to
	 * `U16_COUNT_MAX`, and five above. Parenthesized, as a term of a sum.
	 */
	public variableCountBytes(count: ts.Expression): ts.Expression {
		const f = this.factory;
		const syntax = this.ts_.SyntaxKind;
		return f.createParenthesizedExpression(
			f.createConditionalExpression(
				f.createBinaryExpression(count, syntax.LessThanToken, this.num(LONG_COUNT_MARKER)),
				undefined,
				this.num(1),
				undefined,
				f.createConditionalExpression(
					f.createBinaryExpression(count, syntax.LessThanEqualsToken, this.num(U16_COUNT_MAX)),
					undefined,
					this.num(3),
					undefined,
					this.num(5),
				),
			),
		);
	}

	/**
	 * Reads the rest of a variable-length count whose first byte, at `pos`, is
	 * in `count`: when that byte is a marker, `count` and `end` take the long
	 * form's count and the position after it from `readLongCount`. Under
	 * `readChecks`, the long form is bounded before it is read.
	 */
	public readLongCountInto(pos: ts.Expression, count: ts.Identifier, end: ts.Expression): ts.Statement {
		const f = this.factory;
		const syntax = this.ts_.SyntaxKind;
		const body: ts.Statement[] = [];
		if (this.readChecks) {
			const longBytes = f.createParenthesizedExpression(
				f.createConditionalExpression(
					f.createBinaryExpression(count, syntax.EqualsEqualsEqualsToken, this.num(LONG_COUNT_MARKER)),
					undefined,
					this.num(3),
					undefined,
					this.num(5),
				),
			);
			body.push(
				this.throwIf(
					f.createBinaryExpression(
						f.createBinaryExpression(pos, syntax.PlusToken, longBytes),
						syntax.GreaterThanToken,
						f.createIdentifier(READ_LENGTH),
					),
					"deserialize read past the end of the input buffer",
				),
			);
		}
		body.push(
			f.createExpressionStatement(
				f.createAssignment(
					f.createArrayLiteralExpression([count, end]),
					this.call("readLongCount", [f.createIdentifier(READ_BUFFER), pos, count]),
				),
			),
		);
		return f.createIfStatement(
			f.createBinaryExpression(count, syntax.GreaterThanEqualsToken, this.num(LONG_COUNT_MARKER)),
			f.createBlock(body, true),
		);
	}

	public readNumberAt(width: NumWidth, buf: ts.Expression, pos: ts.Expression): ts.Expression {
		const f = this.factory;
		if (width !== "u24" && width !== "i24") {
			return this.bufferCall(`read${width}`, [buf, pos]);
		}
		const unsigned = f.createBinaryExpression(
			this.bufferCall("readu16", [buf, pos]),
			this.ts_.SyntaxKind.PlusToken,
			f.createBinaryExpression(
				this.bufferCall("readu8", [buf, this.offsetFrom(pos, 2)]),
				this.ts_.SyntaxKind.AsteriskToken,
				this.num(0x10000),
			),
		);
		if (width === "u24") {
			return unsigned;
		}
		// Sign extension: flipping bit 23 and subtracting its weight maps 0x800000..0xFFFFFF to the negatives.
		return f.createBinaryExpression(
			f.createParenthesizedExpression(
				f.createBinaryExpression(
					f.createParenthesizedExpression(unsigned),
					this.ts_.SyntaxKind.CaretToken,
					this.num(0x800000),
				),
			),
			this.ts_.SyntaxKind.MinusToken,
			this.num(0x800000),
		);
	}

	/**
	 * Emits `body` with one reservation of `total` bytes shared by every
	 * field it emits. The caller has already summed `total` from
	 * `fixedBytes`, and the run is checked against it on both sides: a field
	 * that reserves more than the run has left, or leaves bytes unused, is
	 * an emitter bug and throws rather than compiling to a buffer the read
	 * side disagrees with.
	 *
	 * With `start`, the bytes are already reserved and begin at `start`, so
	 * the run reserves nothing itself: this is one element of
	 * {@link reserveElements}.
	 */
	public withAllocRun(fnName: "alloc" | "readAlloc", total: number, body: () => void, start?: ts.Identifier): void {
		// A nested object in a run takes its bytes from the run field by
		// field; a run of its own would reserve apart from the enclosing one.
		if (this.run !== undefined) {
			throw new Error("surge: an alloc run opened inside another");
		}
		const run: AllocRun = { fnName, total, used: 0 };
		if (start !== undefined) {
			run.buf = this.factory.createIdentifier(fnName === "alloc" ? SCRATCH : READ_BUFFER);
			run.pos = start;
		}
		this.run = run;
		try {
			body();
		} finally {
			this.run = undefined;
		}
		if (run.used !== total) {
			throw new Error(`surge: an alloc run reserved ${total} bytes and used ${run.used}`);
		}
	}

	/**
	 * Reserves `count` elements of `elementBytes` each, ahead of the loop over
	 * them, and declares the position of the first as a `let`. Each element is
	 * then a run from that position ({@link withAllocRun} with `start`),
	 * followed by {@link nextElement}, so the loop reserves nothing and checks
	 * no capacity.
	 */
	public reserveElements(
		fnName: "alloc" | "readAlloc",
		elementBytes: number,
		count: number | ts.Expression,
		out: ts.Statement[],
	): ts.Identifier {
		const size =
			typeof count === "number"
				? count * elementBytes
				: elementBytes === 1
					? count
					: this.factory.createBinaryExpression(
							count,
							this.ts_.SyntaxKind.AsteriskToken,
							this.num(elementBytes),
						);
		const { pos, statements } = this.destructureAlloc(fnName, size);
		out.push(...statements);
		const element = this.fresh("element");
		out.push(this.letStatement(element.text, pos));
		return element;
	}

	/** Moves an element position from {@link reserveElements} on to the next element. */
	public nextElement(element: ts.Identifier, elementBytes: number): ts.Statement {
		return this.factory.createExpressionStatement(
			this.factory.createBinaryExpression(element, this.ts_.SyntaxKind.PlusEqualsToken, this.num(elementBytes)),
		);
	}

	/**
	 * Whether a run is open, so that the field being emitted takes its bytes
	 * from it. A nested object then emits its properties in order, with no
	 * run and no block of its own: a position declared inside a block would
	 * be out of scope for the run's later fields.
	 */
	public inAllocRun(): boolean {
		return this.run !== undefined;
	}

	/** The position `offset` bytes into `slot`, as one addition and not two. */
	public at(slot: Slot, offset: number): ts.Expression {
		return this.offsetFrom(slot.pos, slot.offset + offset);
	}

	public offsetFrom(pos: ts.Expression, offset: number): ts.Expression {
		return offset === 0
			? pos
			: this.factory.createBinaryExpression(pos, this.ts_.SyntaxKind.PlusToken, this.num(offset));
	}

	/**
	 * Declares the read side's `EnumItem[]` and the write side's map from
	 * each item to its index for one enum field (an O(1) lookup, not the
	 * linear ternary chain this replaced -- see the enum-encoding finding in
	 * docs/research/september-2026-review.md; the index is Wire format 4.12
	 * in docs/specs/wire-format.md), and returns their names, generating the
	 * declarations only the first time this exact member list is seen.
	 * Keyed by the full member list rather than `enumName`: a field using
	 * only a subset of an enum's members (still classified with that enum's
	 * `enumName`) needs its own table, indexed 0..subset.length-1, not the
	 * full enum's table.
	 *
	 * The map is keyed by the `EnumItem` itself, so a write reads no property
	 * of the item, and is filled from the item list as the module loads, so
	 * the index of each item stays fixed at compile time. An enum of more
	 * than `ENUM_LISTED_ITEMS` items fills both from one string of its items'
	 * names, which is smaller than a list of `Enum.<X>.<Y>`. The key finds the
	 * item because Roblox gives each item one object. Lune does not: there
	 * `Enum.<X>.<Y>` is a new object on each access, and a table keyed by one
	 * misses the next, so the round-trip suite runs under a stand-in `Enum`
	 * that gives each item one object (`tests/scripts/lune-roblox-shim.luau`),
	 * and the speed tier checks each round trip in Roblox. A key of the
	 * item's `Name`, which reads a property of each item, wrote at 0.27x
	 * the throughput (docs/research/enum-index-by-item.md), and one of its
	 * `Value` slower than that (docs/research/enum-and-cframe-rows.md).
	 */
	public ensureEnumTable(enumName: string, members: ReadonlyArray<string>): { itemsName: string; indexName: string } {
		const key = `${enumName}|${members.join("|")}`;
		const cached = this.enumTables.get(key);
		if (cached) {
			return cached;
		}
		this.enumTableCounter += 1;
		const base = `surge_${enumName}_${this.enumTableCounter}`;
		const entry = { itemsName: `${base}_items`, indexName: `${base}_index` };
		this.enumTables.set(key, entry);

		const f = this.factory;
		const enumExpr = f.createPropertyAccessExpression(f.createIdentifier("Enum"), enumName);
		const items = f.createIdentifier(entry.itemsName);
		const index = f.createIdentifier(entry.indexName);
		const method = (target: ts.Expression, name: string, args: ts.Expression[]) =>
			f.createCallExpression(f.createPropertyAccessExpression(target, name), undefined, args);
		const newIndex = this.constStatement(
			index,
			f.createNewExpression(
				f.createIdentifier("Map"),
				[f.createTypeReferenceNode("EnumItem"), f.createKeywordTypeNode(this.ts_.SyntaxKind.NumberKeyword)],
				[],
			),
		);

		if (members.length > ENUM_LISTED_ITEMS) {
			// The items' names, in index order, in one string. `Enum.<X>[name]`
			// is typed through a cast: `@rbxts/types` declares each item, not a
			// lookup by name.
			const enumType = f.createTypeReferenceNode(f.createQualifiedName(f.createIdentifier("Enum"), enumName));
			const byName = f.createParenthesizedExpression(
				f.createAsExpression(
					f.createAsExpression(enumExpr, f.createKeywordTypeNode(this.ts_.SyntaxKind.UnknownKeyword)),
					f.createTypeReferenceNode("Record", [
						f.createKeywordTypeNode(this.ts_.SyntaxKind.StringKeyword),
						enumType,
					]),
				),
			);
			const name = this.fresh("name");
			const item = this.fresh("item");
			this.helperDecls.push(
				this.constStatement(items, f.createNewExpression(f.createIdentifier("Array"), [enumType], [])),
				newIndex,
				f.createForOfStatement(
					undefined,
					f.createVariableDeclarationList(
						[
							f.createVariableDeclaration(
								f.createArrayBindingPattern([f.createBindingElement(undefined, undefined, name)]),
							),
						],
						this.ts_.NodeFlags.Const,
					),
					method(f.createStringLiteral(members.join(" ")), "gmatch", [f.createStringLiteral("%S+")]),
					f.createBlock(
						[
							// Asserted, because the name and the item are typed with
							// `undefined` under a consumer's `noUncheckedIndexedAccess`.
							this.constStatement(
								item,
								f.createNonNullExpression(
									f.createElementAccessExpression(byName, f.createNonNullExpression(name)),
								),
							),
							f.createExpressionStatement(method(index, "set", [item, method(items, "size", [])])),
							f.createExpressionStatement(method(items, "push", [item])),
						],
						true,
					),
				),
			);
			return entry;
		}

		const enumMember = (name: string) => f.createPropertyAccessExpression(enumExpr, name);
		this.helperDecls.push(this.constStatement(items, f.createArrayLiteralExpression(members.map(enumMember))));
		this.helperDecls.push(newIndex);
		const i = this.fresh("i");
		const position = f.createBinaryExpression(i, this.ts_.SyntaxKind.MinusToken, this.num(1));
		const count =
			members.length <= ENUM_UNROLLED_ITEMS
				? this.num(members.length)
				: f.createCallExpression(f.createPropertyAccessExpression(items, "size"), undefined, []);
		// The item is asserted, for the reason the string of names asserts its own.
		this.helperDecls.push(
			this.countedLoop(i, count, [
				f.createExpressionStatement(
					f.createCallExpression(f.createPropertyAccessExpression(index, "set"), undefined, [
						f.createNonNullExpression(f.createElementAccessExpression(items, position)),
						position,
					]),
				),
			]),
		);
		return entry;
	}

	public literalValueExpr(value: ConstValue): ts.Expression {
		const f = this.factory;
		if (value === undefined) return f.createIdentifier("undefined");
		if (typeof value === "string") return f.createStringLiteral(value);
		if (typeof value === "number") return this.num(value);
		if (typeof value === "object") {
			return f.createPropertyAccessExpression(
				f.createPropertyAccessExpression(f.createIdentifier("Enum"), value.enumName),
				value.member,
			);
		}
		return value ? f.createTrue() : f.createFalse();
	}

	/**
	 * Generates the named recursive helper's write and read functions, once
	 * per name. Both sides reach it from here, and `Emitter` implements it
	 * because it is the one place that holds both.
	 */
	public abstract ensureHelper(name: string): void;
}
