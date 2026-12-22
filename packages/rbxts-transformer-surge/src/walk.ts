import type ts from "typescript";

import { isFixedDatatype } from "./datatypes";
import type { GuardRecord, SurgeBrand } from "./detect";
import {
	NUM_BRAND_WIDTHS,
	WRAPPING_BRANDS,
	getBrandBase,
	getDataTypeBrand,
	getSurgeBrand,
	guardRecords,
	isBrandMarker,
	isBuiltinCollection,
	isFromTypesPackage,
	isGuardMarker,
	isRobloxNominalType,
} from "./detect";
import type {
	ComponentWidths,
	ConstValue,
	CountSpec,
	Field,
	FieldKey,
	LengthWidth,
	NumWidth,
	ObjectFieldEntry,
	SetMember,
	Vector2Widths,
} from "./field";
import { DEFAULT_COMPONENT_WIDTH, LENGTH_WIDTHS, WIDTH_LIMITS } from "./field";

export interface WalkDiagnostic {
	readonly message: string;
	readonly node: ts.Node;
}

const ROBLOX_SCALAR_KINDS: Readonly<Record<string, Field["kind"]>> = {
	Vector2: "vector2",
	Vector3: "vector3",
	CFrame: "cframe",
	Color3: "color3",
	ColorSequence: "colorSequence",
	NumberSequence: "numberSequence",
	buffer: "buffer",
};

// What `typeIs(value, tag)` reports for each kind that can be a member of a
// guarded union. Two variants with the same tag can't be told apart on the
// write side. `literalConst` is absent because it is guarded by value, and
// `blob` because an opaque value has no tag to check.
const RUNTIME_TYPE_TAGS: Partial<Record<Field["kind"], string>> = {
	num: "number",
	str: "string",
	bool: "boolean",
	object: "table",
	array: "table",
	tuple: "table",
	dict: "table",
	bitSet: "table",
	// Only an object type or a union is ever in progress (`tryWalkObject`,
	// `walkUnion`), and a union is never a member of another union.
	recursiveRef: "table",
	vector2: "Vector2",
	vector3: "Vector3",
	cframe: "CFrame",
	color3: "Color3",
	colorSequence: "ColorSequence",
	buffer: "buffer",
	numberSequence: "NumberSequence",
	enum: "EnumItem",
};

/**
 * The narrowest integer width holding every whole number from `min` to `max`
 * (Wire format 4.16 in docs/specs/wire-format.md): unsigned
 * when neither bound is negative, signed otherwise, and `f64` past 32 bits.
 */
function narrowestWidth(min: number, max: number): NumWidth {
	const candidates: readonly NumWidth[] = min >= 0 ? ["u8", "u16", "u24", "u32"] : ["i8", "i16", "i24", "i32"];
	return candidates.find((width) => min >= WIDTH_LIMITS[width][0] && max <= WIDTH_LIMITS[width][1]) ?? "f64";
}

/**
 * The width a `Range`'s `W` asks for: `undefined` for `number`, which
 * narrows, a width for a width brand, and `null` for anything else.
 */
function rangeWidth(checker: ts.TypeChecker, typescript: typeof ts, widthType: ts.Type): NumWidth | undefined | null {
	const width = getSurgeBrand(checker, widthType)?.name;
	if (width !== undefined && NUM_BRAND_WIDTHS.has(width)) {
		return width as NumWidth;
	}
	return width === undefined && (widthType.flags & typescript.TypeFlags.Number) !== 0 ? undefined : null;
}

/**
 * The members of a `Set` whose key is a fixed list of literal values, in
 * canonical literal order, or `undefined` for any other key. Inside
 * `Packed<T>`, such a set is one bit per member (Wire format 8.8 in
 * docs/specs/wire-format.md).
 */
function setMembers(key: Field): ReadonlyArray<SetMember> | undefined {
	if (key.kind === "literalConst") {
		return key.value === undefined || typeof key.value === "object" ? undefined : [key.value];
	}
	if (key.kind === "literal" && key.values.every((value) => value !== undefined)) {
		return key.values as ReadonlyArray<SetMember>;
	}
	return undefined;
}

function runtimeTypeTag(field: Field): string | undefined {
	// A `datatype` is tagged with its own type name, so two different ones can share a union.
	if (field.kind === "datatype") {
		return field.name;
	}
	// An `enum` is told from another by its `EnumType` as well (`guardFor` in emit/write.ts).
	if (field.kind === "enum") {
		return `EnumItem:${field.enumName}`;
	}
	return RUNTIME_TYPE_TAGS[field.kind];
}

/**
 * How far {@link TypeWalker.holds} compares a mapped type with a brand's
 * base: this many pairs inside one another, and this many in all that have
 * not failed. Past either, a type is taken to hold its base, and is walked
 * as the brand. A mapped type over a recursive base can give a new type at
 * every level, and has no last pair to reach.
 */
const MAX_COMPARISON_DEPTH = 100;
const MAX_COMPARED_PAIRS = 1000;

let helperCounter = 0;
function nextHelperName(base: string): string {
	helperCounter += 1;
	return `surge_${base}_${helperCounter}`;
}

// `type.types`/`type.getProperties()` order reflects the checker's type-id
// or declaration-creation order -- stable for one program, but not across
// two programs that differ only in an unrelated file (Wire format 10.1 in
// docs/specs/wire-format.md promises the bytes depend only
// on the value and the type). Every place
// that assigns a wire-format index from declaration/creation order must sort
// by value first.
const LITERAL_TYPE_ORDER: Readonly<Record<string, number>> = { boolean: 0, number: 1, string: 2, undefined: 3 };
function compareLiteral(a: string | number | boolean | undefined, b: string | number | boolean | undefined): number {
	const ta = LITERAL_TYPE_ORDER[typeof a];
	const tb = LITERAL_TYPE_ORDER[typeof b];
	if (ta !== tb) {
		return ta - tb;
	}
	if (a === b || a === undefined || b === undefined) {
		return 0;
	}
	return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Two `literalConst` values in canonical order: the literals as
 * `compareLiteral` orders them, then the enum items, by enum and then by item
 * name.
 */
function compareConst(a: ConstValue, b: ConstValue): number {
	if (typeof a === "object" && typeof b === "object") {
		return compareLiteral(a.enumName, b.enumName) || compareLiteral(a.member, b.member);
	}
	if (typeof a === "object" || typeof b === "object") {
		return typeof a === "object" ? 1 : -1;
	}
	return compareLiteral(a, b);
}

/**
 * How a brand's base is written (Transformer 4.19): its named fields, the
 * elements or entries of a collection, or one value.
 */
type BaseShape = "object" | "collection" | "value";

/** What one member of a branded type adds to one member of its base. */
interface Additions {
	readonly shape: BaseShape;
	readonly properties: readonly ts.Symbol[];
	readonly indexes: readonly ts.IndexInfo[];
	readonly count: number;
}

const SHAPE_ORDER: readonly BaseShape[] = ["value", "collection", "object"];

/** The shape of the two that admits fewer markers. */
function mostRestrictive(a: BaseShape, b: BaseShape): BaseShape {
	return SHAPE_ORDER.indexOf(a) >= SHAPE_ORDER.indexOf(b) ? a : b;
}

export class TypeWalker {
	// Keyed by (ts.Type, packed), not by symbol: the checker interns every
	// instantiation of a generic declaration (or an anonymous alias body) as
	// its own `ts.Type` object, so `Box<number>` and `Box<string>` are
	// distinct keys even though they share one declaration symbol -- keying
	// by symbol alone would silently collapse them onto whichever
	// instantiation was walked first. The `packed` half of the key is what
	// keeps a type walked once plain and once inside a `Packed<T>` subtree
	// (e.g. a shared `interface` reused as both a plain field and a
	// `Packed<T>` field elsewhere in the same root type) from sharing one
	// cached `Field`, since only one of those two walks bit-packs its
	// boolean fields. `ts.Type` identity works the same way for union types
	// (no symbol of their own) as for object types, so this one set of maps
	// also backs the union recursion guard in `walkUnion`.
	private readonly resolved = new Map<ts.Type, Map<boolean, Field>>();
	private readonly inProgress = new Set<ts.Type>();
	private readonly helperNames = new Map<ts.Type, Map<boolean, string>>();
	private readonly guardValues = new Map<string, ts.Type>();
	// The blobs that 4.19's reports leave in place of a brand's type: the
	// brand around one reports nothing more for it.
	private readonly unwritten = new WeakSet<Field>();
	/** The pairs {@link holds} has compared, with each result. */
	private readonly comparedPairs = new WeakMap<ts.Type, Map<ts.Type, boolean>>();
	/**
	 * The pairs {@link holds} has found to hold while it took a pair further
	 * up to hold, with the depth of the shallowest such pair, in the order
	 * found. Each is kept in `comparedPairs` once that pair holds, and
	 * dropped if it does not.
	 */
	private readonly provisionalPairs = new Map<ts.Type, Map<ts.Type, number>>();
	private readonly provisionalOrder: [ts.Type, ts.Type][] = [];
	/** The depth of the shallowest pair taken to hold within the current comparison. */
	private assumedDepth = Infinity;
	/** How many pairs {@link holds} is comparing, each inside the one before. */
	private comparisonDepth = 0;
	/** How many pairs the current {@link reshapesBrand} has compared, without those that failed. */
	private comparedCount = 0;
	public readonly diagnostics: WalkDiagnostic[] = [];

	public constructor(
		private readonly typescript: typeof ts,
		private readonly checker: ts.TypeChecker,
	) {}

	private report(message: string, node: ts.Node): void {
		this.diagnostics.push({ message, node });
	}

	/**
	 * Reports what {@link report} has not reported at `node` already. A guard's
	 * marker is read again by the walk of each type it wraps, so its diagnostic
	 * would otherwise be reported once for each.
	 */
	private reportOnce(message: string, node: ts.Node): void {
		if (!this.diagnostics.some((diagnostic) => diagnostic.message === message && diagnostic.node === node)) {
			this.report(message, node);
		}
	}

	private getResolved(type: ts.Type, packed: boolean): Field | undefined {
		return this.resolved.get(type)?.get(packed);
	}

	private setResolved(type: ts.Type, packed: boolean, field: Field): void {
		let byPacked = this.resolved.get(type);
		if (!byPacked) {
			byPacked = new Map<boolean, Field>();
			this.resolved.set(type, byPacked);
		}
		byPacked.set(packed, field);
	}

	private getHelperName(type: ts.Type, packed: boolean): string | undefined {
		return this.helperNames.get(type)?.get(packed);
	}

	/** Resolved `Field`s for every type that turned out to be self-referential, keyed by the helper name assigned to it. */
	public getHelperFields(): Map<string, Field> {
		const result = new Map<string, Field>();
		for (const [type, byPacked] of this.helperNames) {
			for (const [packed, name] of byPacked) {
				const resolved = this.getResolved(type, packed);
				if (resolved) {
					result.set(name, resolved);
				}
			}
		}
		return result;
	}

	/**
	 * `type`'s `Field`, with the keys of the `DataType.Guarded` applications on
	 * it in its `guards`, innermost first (Transformer 4.18 in
	 * docs/specs/transformer.md). An application that wraps another brand, or
	 * that another brand wraps, guards the same position, so the keys are read
	 * from the marker every application leaves on `type`, and those the walk
	 * of an inner type already attached are not added twice.
	 */
	public walk(type: ts.Type, node: ts.Node, packed: boolean): Field {
		const records = guardRecords(this.checker, type);
		if (records.length === 0) {
			return this.walkType(type, node, packed);
		}
		const keys = this.guardKeysOf(type, node);
		const brand = getSurgeBrand(this.checker, type);
		let field: Field;
		if (brand?.name === "Guarded") {
			field = brand.args[0] ? this.walk(brand.args[0], node, packed) : { kind: "blob" };
		} else if (brand === undefined) {
			// A re-aliased `Guarded` with no other brand: what the innermost
			// application wraps is the type without any of them.
			// A type that adds properties to it, by an intersection or an
			// `extends`, is walked whole, as an object. A mapped type that
			// changes its properties would give the guard a value of another
			// type.
			const inner = records.find((record) => guardRecords(this.checker, record.value).length === 0);
			if (inner && (this.reshapesBrand(type, inner.value) || this.remapsMethod(type, inner.value))) {
				this.reportReshapedBrand(type, "Guarded", inner.value, node);
				field = { kind: "blob" };
				this.unwritten.add(field);
			} else {
				field =
					inner && !this.addsProperties(type, inner.value)
						? this.walkType(inner.value, node, packed)
						: this.walkType(type, node, packed);
			}
		} else {
			field = this.walkType(type, node, packed);
		}
		const attached = field.guards ?? [];
		const added = keys.filter((key) => !attached.includes(key));
		if (added.length === 0) {
			return field;
		}
		const guarded: Field = { ...field, guards: [...attached, ...added] };
		if (this.unwritten.has(field)) {
			this.unwritten.add(guarded);
		}
		return guarded;
	}

	/**
	 * The key of one `DataType.Guarded` application, or `undefined`, with a
	 * diagnostic, where it names none or names a key another position guards
	 * with a different type. A guard is one function of one type, and the
	 * factory supplies one per key.
	 */
	private guardKey(record: GuardRecord, node: ts.Node): string | undefined {
		if (record.key === undefined) {
			this.reportOnce(
				`"DataType.Guarded"'s key must be one string literal, as in "DataType.Guarded<string, \\"name\\">" -- ` +
					`it names the one guard in the factory's "guards" option that checks "${this.checker.typeToString(
						record.value,
					)}".`,
				node,
			);
			return undefined;
		}
		const earlier = this.guardValues.get(record.key);
		if (earlier === undefined) {
			this.guardValues.set(record.key, record.value);
		} else if (!this.sameType(earlier, record.value)) {
			this.reportOnce(
				`the guard "${record.key}" is named for "${this.checker.typeToString(earlier)}" and for ` +
					`"${this.checker.typeToString(record.value)}" -- a key names one guard of one type, so give ` +
					`each type its own key.`,
				node,
			);
			return undefined;
		}
		return record.key;
	}

	/**
	 * The keys of the `DataType.Guarded` applications on `type`, innermost
	 * first, each once.
	 */
	private guardKeysOf(type: ts.Type, node: ts.Node): string[] {
		const keys: string[] = [];
		for (const record of guardRecords(this.checker, type)) {
			const key = this.guardKey(record, node);
			if (key !== undefined && !keys.includes(key)) {
				keys.push(key);
			}
		}
		return keys;
	}

	/** `type`'s properties, without the marker of `DataType.Guarded`. */
	private dataProperties(type: ts.Type): ts.Symbol[] {
		return type.getProperties().filter((property) => !isGuardMarker(property));
	}

	/**
	 * Whether `type` holds data that `inner`, the type a `Guarded` wraps, does
	 * not: a property or an index signature `inner` lacks, as an interface that
	 * extends a guarded object adds, or a property declared again, as an
	 * intersection that merges into one of `inner`'s gives. An intersection
	 * with a guarded union distributes over it, so a union is compared member
	 * by member. A primitive `inner` holds `type` where `type` is `inner`,
	 * an intersection with it, or an object with none of its own properties,
	 * as a mapped type over the `Guarded`, such as `Readonly`, gives: its
	 * properties are the primitive's, mapped, and the brand markers.
	 */
	private addsProperties(type: ts.Type, inner: ts.Type): boolean {
		const checker = this.checker;
		if (inner.isUnion()) {
			const members = type.isUnion() ? type.types : [type];
			return members.some((member) =>
				inner.types.every((innerMember) => this.addsProperties(member, innerMember)),
			);
		}
		const parts = inner.isIntersection() ? inner.types : [inner];
		if (parts.some((part) => (part.flags & this.typescript.TypeFlags.Object) === 0)) {
			if (type === inner || (type.isIntersection() && type.types.includes(inner))) {
				return false;
			}
			if ((type.flags & this.typescript.TypeFlags.Object) === 0) {
				return true;
			}
			const innerNames = new Set(checker.getPropertiesOfType(inner).map((property) => property.escapedName));
			const innerKeys = checker.getIndexInfosOfType(inner).map((info) => info.keyType);
			return (
				checker
					.getPropertiesOfType(type)
					.some((property) => !isBrandMarker(property) && !innerNames.has(property.escapedName)) ||
				checker.getIndexInfosOfType(type).some((info) => !innerKeys.includes(info.keyType))
			);
		}
		if (type.isUnion()) {
			return true;
		}
		// Looked up by `escapedName`: `getPropertyOfType` would escape its `name`
		// again, and never find a symbol-keyed member, such as the iterator of an
		// array or a `Map`.
		const innerProperties = new Map(
			checker.getPropertiesOfType(inner).map((property) => [property.escapedName, property]),
		);
		const added = this.dataProperties(type).some((property) => {
			const innerProperty = innerProperties.get(property.escapedName);
			if (innerProperty === undefined) {
				return true;
			}
			const declarations = property.declarations ?? [];
			const innerDeclarations = innerProperty.declarations ?? [];
			// A tuple's elements have no declarations to compare, and are
			// instantiated anew with the same type.
			return declarations.length === 0 && innerDeclarations.length === 0
				? checker.getTypeOfSymbol(property) !== checker.getTypeOfSymbol(innerProperty)
				: declarations.length !== innerDeclarations.length ||
						!declarations.every((declaration) => innerDeclarations.includes(declaration));
		});
		const innerIndexes = checker.getIndexInfosOfType(inner);
		return (
			added ||
			checker
				.getIndexInfosOfType(type)
				.some((info) => !innerIndexes.some((i) => i.keyType === info.keyType && i.type === info.type))
		);
	}

	/**
	 * Whether `type`, which carries the brand property of a brand applied
	 * over `base` (`getBrandBase`), holds values that are not `base`'s, as a
	 * mapped type over the brand gives while it keeps the brand property:
	 * `Partial` makes a property optional, `Omit` leaves one out, and a
	 * mapped type of its own may change a property's type. A mapped type
	 * keeps the declarations of the properties it maps, so only the types
	 * can tell ({@link holds}).
	 */
	private reshapesBrand(type: ts.Type, base: ts.Type): boolean {
		this.comparedCount = 0;
		const held = this.holds(type, base, new Map());
		// What is left rests on a limit, so on where this comparison began.
		this.provisionalPairs.clear();
		this.provisionalOrder.length = 0;
		this.assumedDepth = Infinity;
		return !held;
	}

	/**
	 * Whether `type`, a mapped type over a `Guarded` on the array, tuple,
	 * `Map` or `Set` `base`, gives a method a type that `base`'s own is not
	 * assignable to, as a `get` that returns a wider object. The methods of
	 * such a type are all that say what it holds.
	 */
	private remapsMethod(type: ts.Type, base: ts.Type): boolean {
		const checker = this.checker;
		if (
			((type as ts.ObjectType).objectFlags & this.typescript.ObjectFlags.Mapped) === 0 ||
			!(checker.isArrayType(base) || checker.isTupleType(base) || this.collectionArguments(base))
		) {
			return false;
		}
		const methods = new Map(checker.getPropertiesOfType(base).map((property) => [property.escapedName, property]));
		return checker.getPropertiesOfType(type).some((property) => {
			const method = methods.get(property.escapedName);
			const baseType = method && checker.getTypeOfSymbol(method);
			const held = checker.getNonNullableType(checker.getTypeOfSymbol(property));
			return (
				baseType !== undefined &&
				baseType.getCallSignatures().length > 0 &&
				held.getCallSignatures().length > 0 &&
				!checker.isTypeAssignableTo(baseType, held)
			);
		});
	}

	/**
	 * Whether each value of `type` is one the walk of `base` writes. A type
	 * assignable to `base` is taken to be, also where it has more data than
	 * `base`, as `{ a: boolean; c: number }` has than `{ a: boolean }`: the
	 * walk of `base` leaves that data out of the bytes. So is an object that
	 * holds each property of `base`, or of its apparent type where `base` is a
	 * primitive other than `undefined` or `null` ({@link reshapesMember}), and
	 * a `Map` or a `Set`, read-only or not, whose type arguments hold
	 * `base`'s, where `base` is one. Properties are compared, not the whole
	 * type: a mapped type over a brand on a primitive or a tuple with a rest
	 * element is an object, never assignable to the primitive or the tuple,
	 * while `Readonly` over it holds each of its values, and `readonly`, which
	 * a mapped type may add at every depth, is not part of a value. A union
	 * holds each of its members in one member of `base`, since a mapped type
	 * over a union maps each member.
	 *
	 * `seen` holds the pairs being compared further up, which a recursive type
	 * meets again; such a pair is taken to hold, and the comparison further up
	 * decides. A pair leaves `seen` once compared, and its result, held or
	 * failed, is kept in `comparedPairs` and reused for the rest of the walk,
	 * so a type that shares a subtree, as a mapped type over a tree of shared
	 * objects does, compares it once. A pair that held while a pair further up
	 * was taken to hold is kept in `provisionalPairs` until that pair is
	 * decided: it is reused meanwhile, kept if that pair holds, and dropped if
	 * it does not. Past a limit (`MAX_COMPARISON_DEPTH`), a pair is taken to
	 * hold, and one that rests on it is reused in this comparison only.
	 */
	private holds(type: ts.Type, base: ts.Type, seen: Map<ts.Type, Map<ts.Type, number>>): boolean {
		if (this.checker.isTypeAssignableTo(type, base)) {
			return true;
		}
		const bases = base.isUnion() ? base.types : [base];
		return (type.isUnion() ? type.types : [type]).every((member) =>
			bases.some((baseMember) => this.holdsMember(member, baseMember, seen)),
		);
	}

	/** Whether `type`, not a union, holds `base`, not a union ({@link holds}). */
	private holdsMember(type: ts.Type, base: ts.Type, seen: Map<ts.Type, Map<ts.Type, number>>): boolean {
		const { Object: ObjectFlag, Undefined, Null, Void } = this.typescript.TypeFlags;
		const objectLike = (candidate: ts.Type): boolean =>
			(candidate.flags & ObjectFlag) !== 0 || (candidate.isIntersection() && candidate.types.some(objectLike));
		if (this.checker.isTypeAssignableTo(type, base)) {
			return true;
		}
		if (!objectLike(type) || (base.flags & (Undefined | Null | Void)) !== 0) {
			return false;
		}
		const compared = this.comparedPairs.get(type)?.get(base);
		if (compared !== undefined) {
			return compared;
		}
		const assumedAt = this.provisionalPairs.get(type)?.get(base) ?? seen.get(type)?.get(base);
		if (assumedAt !== undefined) {
			this.assumedDepth = Math.min(this.assumedDepth, assumedAt);
			return true;
		}
		if (this.comparisonDepth >= MAX_COMPARISON_DEPTH || this.comparedCount >= MAX_COMPARED_PAIRS) {
			// Below every pair's depth, so no pair that rests on this one is kept.
			this.assumedDepth = -1;
			return true;
		}
		this.comparedCount++;
		const depth = this.comparisonDepth++;
		const pairs = seen.get(type) ?? new Map<ts.Type, number>();
		seen.set(type, pairs.set(base, depth));
		const outerAssumedDepth = this.assumedDepth;
		this.assumedDepth = Infinity;
		const firstProvisional = this.provisionalOrder.length;
		const baseArguments = this.collectionArguments(base);
		let held: boolean;
		if (baseArguments === undefined) {
			held = !this.reshapesMember(type, base, seen);
		} else {
			const heldArguments = this.collectionArguments(type);
			held =
				heldArguments === undefined
					? this.hasMembersOf(type, base, seen)
					: heldArguments.length === baseArguments.length &&
						heldArguments.every((argument, index) => this.holds(argument, baseArguments[index], seen));
		}
		pairs.delete(base);
		this.comparisonDepth--;
		const assumedDepth = this.assumedDepth;
		const keep = (keptType: ts.Type, keptBase: ts.Type, result: boolean): void => {
			const results = this.comparedPairs.get(keptType) ?? new Map<ts.Type, boolean>();
			this.comparedPairs.set(keptType, results.set(keptBase, result));
		};
		if (held && assumedDepth < depth) {
			// This pair, and each found since it began, rests on a pair further up.
			this.provisionalOrder.push([type, base]);
			for (const [provisionalType, provisionalBase] of this.provisionalOrder.slice(firstProvisional)) {
				const results = this.provisionalPairs.get(provisionalType) ?? new Map<ts.Type, number>();
				this.provisionalPairs.set(provisionalType, results.set(provisionalBase, assumedDepth));
			}
			this.assumedDepth = Math.min(outerAssumedDepth, assumedDepth);
			return true;
		}
		// Each pair found since this one began rests on it, or on one inside it.
		for (const [provisionalType, provisionalBase] of this.provisionalOrder.splice(firstProvisional)) {
			this.provisionalPairs.get(provisionalType)?.delete(provisionalBase);
			if (held) {
				keep(provisionalType, provisionalBase, true);
			}
		}
		keep(type, base, held);
		if (!held) {
			this.comparedCount--;
		}
		this.assumedDepth = outerAssumedDepth;
		return held;
	}

	/**
	 * The type arguments of `type` where it is a `Map`, a `Set`, a
	 * `ReadonlyMap` or a `ReadonlySet`, alone or in an intersection. A
	 * collection holds its key and value types only in its methods, which
	 * {@link reshapesMember} does not compare.
	 */
	private collectionArguments(type: ts.Type): readonly ts.Type[] | undefined {
		const collection = (type.isIntersection() ? type.types : [type]).find(
			(part) => this.isMapType(part) || this.isSetType(part),
		);
		return collection && this.checker.getTypeArguments(collection as ts.TypeReference);
	}

	/**
	 * Whether `type`, which is no collection itself, has every member of the
	 * `Map` or `Set` `base`, and none that is optional, as a mapped type that
	 * adds `readonly` at every depth has. Where a method is still a function,
	 * its type shows the key and value types, and must hold `base`'s
	 * ({@link holdsMethod}). Such a mapped type turns a method into an object,
	 * which shows nothing.
	 */
	private hasMembersOf(type: ts.Type, base: ts.Type, seen: Map<ts.Type, Map<ts.Type, number>>): boolean {
		const checker = this.checker;
		const members = new Map(checker.getPropertiesOfType(type).map((member) => [member.escapedName, member]));
		return checker.getPropertiesOfType(base).every((baseMember) => {
			const member = members.get(baseMember.escapedName);
			if (isBrandMarker(baseMember)) {
				return true;
			}
			if (member === undefined || (member.flags & this.typescript.SymbolFlags.Optional) !== 0) {
				return false;
			}
			const memberType = checker.getTypeOfSymbol(member);
			return (
				checker.getNonNullableType(memberType).getCallSignatures().length === 0 ||
				this.holdsMethod(memberType, checker.getTypeOfSymbol(baseMember), seen)
			);
		});
	}

	/**
	 * Whether the function `type` is assignable to `base`, a member of a `Map`
	 * or a `Set`, or, where `base` is a method, takes and returns types that
	 * hold `base`'s ({@link holds}), also in the callback of `forEach`.
	 * Assignability alone fails for a value type that differs in `readonly`, as
	 * `readonly string[]` does from `string[]`. An iterator is compared by its
	 * type arguments, since its one property is a function, which
	 * {@link reshapesMember} skips.
	 */
	private holdsMethod(type: ts.Type, base: ts.Type, seen: Map<ts.Type, Map<ts.Type, number>>): boolean {
		const checker = this.checker;
		if (checker.isTypeAssignableTo(type, base)) {
			return true;
		}
		const typeArguments = (candidate: ts.Type): readonly ts.Type[] =>
			candidate.symbol?.name === "Iterator" &&
			((candidate as ts.ObjectType).objectFlags & this.typescript.ObjectFlags.Reference) !== 0
				? checker.getTypeArguments(candidate as ts.TypeReference)
				: [candidate];
		const holdsEach = (held: readonly ts.Type[], bases: readonly ts.Type[]): boolean =>
			held.length === bases.length && held.every((part, index) => this.holds(part, bases[index], seen));
		const holdsSignature = (held: ts.Type, baseType: ts.Type, callback: boolean): boolean => {
			const [signature, ...overloads] = held.getCallSignatures();
			const [baseSignature] = baseType.getCallSignatures();
			return (
				signature !== undefined &&
				baseSignature !== undefined &&
				overloads.length === 0 &&
				signature.parameters.length === baseSignature.parameters.length &&
				signature.parameters.every((parameter, index) => {
					const heldParameter = checker.getTypeOfSymbol(parameter);
					const baseParameter = checker.getTypeOfSymbol(baseSignature.parameters[index]);
					return !callback && baseParameter.getCallSignatures().length > 0
						? holdsSignature(heldParameter, baseParameter, true)
						: this.holds(heldParameter, baseParameter, seen);
				}) &&
				holdsEach(typeArguments(signature.getReturnType()), typeArguments(baseSignature.getReturnType()))
			);
		};
		return holdsSignature(type, base, false);
	}

	/**
	 * Whether `type` leaves out a property or an index signature of `base`,
	 * makes one optional whose type in `base` does not admit `undefined`,
	 * gives one a type that admits `undefined` where `base`'s does not, or a
	 * type that does not hold `base`'s ({@link holds}). A property that admits
	 * `undefined` is written the same where it is left out. A property keyed
	 * by a symbol, as `[Symbol.iterator]` is, is looked up by its escaped
	 * name, since `getPropertyOfType` would escape its `name` again. The
	 * markers are not compared: a brand applied again intersects its marker
	 * with the first. Nor is a property whose type is a function, as a
	 * primitive's or a collection's methods are: the walk writes no function,
	 * and a mapped type that recurses, as a `DeepReadonly` does, maps a method
	 * to an object.
	 */
	private reshapesMember(type: ts.Type, base: ts.Type, seen: Map<ts.Type, Map<ts.Type, number>>): boolean {
		const checker = this.checker;
		const optional = this.typescript.SymbolFlags.Optional;
		const admitsUndefined = (candidate: ts.Type): boolean =>
			(candidate.isUnion() ? candidate.types : [candidate]).some(
				(member) => (member.flags & this.typescript.TypeFlags.Undefined) !== 0,
			);
		const reshapes = (held: ts.Type, baseType: ts.Type): boolean =>
			(admitsUndefined(held) && !admitsUndefined(baseType)) || !this.holds(held, baseType, seen);
		const heldProperties = new Map(
			checker.getPropertiesOfType(type).map((property) => [property.escapedName, property]),
		);
		const indexes = checker.getIndexInfosOfType(type);
		return (
			checker.getPropertiesOfType(base).some((property) => {
				if (isBrandMarker(property)) {
					return false;
				}
				const baseType = checker.getTypeOfSymbol(property);
				if (checker.getNonNullableType(baseType).getCallSignatures().length > 0) {
					return false;
				}
				const held = heldProperties.get(property.escapedName);
				return (
					held === undefined ||
					((held.flags & optional) !== 0 &&
						!checker.isTypeAssignableTo(checker.getUndefinedType(), baseType)) ||
					reshapes(checker.getTypeOfSymbol(held), baseType)
				);
			}) ||
			checker.getIndexInfosOfType(base).some((info) => {
				const held = indexes.find((index) => index.keyType === info.keyType);
				return held === undefined || reshapes(held.type, info.type);
			})
		);
	}

	/**
	 * Reports `type`, which carries the brand property of `DataType.<brand>`
	 * but holds values that are not `base`'s, the type the brand is applied
	 * over ({@link reshapesBrand}). The brand would encode `base` as it is,
	 * and a guard would be given a value that is not a `base`. A brand that
	 * wraps its argument, and `Guarded`, take the mapped type inside them,
	 * except `Quantized`, whose argument must be a `CFrame`. A brand that
	 * fixes its value type, as `Vector3D` and `Range` do, has no place for
	 * it.
	 */
	private reportReshapedBrand(type: ts.Type, brand: string, base: ts.Type, node: ts.Node): void {
		const checker = this.checker;
		// The brand's other type parameters, for the advice, by brand.
		const rest: Readonly<Record<string, string>> = { Packed: "", Length: ", L", Exact: ", N", Guarded: ", K" };
		const wraps = brand === "Guarded" || WRAPPING_BRANDS.has(brand);
		const inside = rest[brand];
		this.report(
			`"${checker.typeToString(type)}" changes the properties of the type "DataType.${brand}" ` +
				`${wraps ? "wraps" : "encodes"}, "${checker.typeToString(base)}", which the brand writes as it is -- ` +
				`a property made optional or left out would still be written. ` +
				(inside !== undefined
					? `Apply the mapped type to the brand's argument instead, as in ` +
						`"DataType.${brand}<Partial<T>${inside}>".`
					: `Remove the mapped type: a "${checker.typeToString(base)}" is written whole.`),
			node,
		);
	}

	/**
	 * Whether two types are one type to a guard: each assignable to the other,
	 * as two `{ x: number }` literals written apart are. `any` is assignable
	 * both ways to every type, so a type that holds an `any` is one type with
	 * itself alone: `Guards<T>` would otherwise give the guard `any` where the
	 * other type has `string`.
	 */
	private sameType(a: ts.Type, b: ts.Type): boolean {
		if (a === b) {
			return true;
		}
		if (this.holdsAny(a, new Set()) || this.holdsAny(b, new Set())) {
			return false;
		}
		return this.checker.isTypeAssignableTo(a, b) && this.checker.isTypeAssignableTo(b, a);
	}

	/** Whether `type` is `any`, or holds one in a member, a property, an index signature or a type argument. */
	private holdsAny(type: ts.Type, seen: Set<ts.Type>): boolean {
		if (seen.has(type)) {
			return false;
		}
		seen.add(type);
		const checker = this.checker;
		if ((type.flags & this.typescript.TypeFlags.Any) !== 0) {
			return true;
		}
		if (type.isUnionOrIntersection()) {
			return type.types.some((member) => this.holdsAny(member, seen));
		}
		if ((type.flags & this.typescript.TypeFlags.Object) === 0) {
			return false;
		}
		const typeArguments =
			((type as ts.ObjectType).objectFlags & this.typescript.ObjectFlags.Reference) !== 0
				? checker.getTypeArguments(type as ts.TypeReference)
				: [];
		return (
			typeArguments.some((argument) => this.holdsAny(argument, seen)) ||
			checker.getIndexInfosOfType(type).some((info) => this.holdsAny(info.type, seen)) ||
			this.dataProperties(type).some((property) => this.holdsAny(checker.getTypeOfSymbol(property), seen))
		);
	}

	/** Each key a `DataType.Guarded` in the walked type names, with the type it guards. */
	public getGuardKeys(): ReadonlyMap<string, ts.Type> {
		return this.guardValues;
	}

	private walkType(type: ts.Type, node: ts.Node, packed: boolean): Field {
		const ts_ = this.typescript;
		const checker = this.checker;

		// A serializer is generated for one concrete type, so a type that still
		// depends on a type parameter has no encoding to generate. Walked on, an
		// unconstrained parameter has no properties and would pass through as a
		// blob, and a constrained one would walk as its constraint and drop every
		// other property of the type it is called with. A polymorphic `this`
		// never reaches this check: the checker instantiates it as the type whose
		// properties the walk is reading, so it walks as a recursion.
		if (this.dependsOnTypeParameter(type)) {
			this.report(
				`"${checker.typeToString(type)}" depends on a type parameter, so it has no single encoding -- a ` +
					`serializer is generated at compile time for one concrete type. Call the factory where the type ` +
					`argument is concrete.`,
				node,
			);
			return { kind: "blob" };
		}

		// `DataType.*` brands are detected by alias identity (detect.ts),
		// independent of the structural checks below, so they must be checked
		// before anything else can misclassify them (a plain `number & {...}`
		// brand would otherwise just look like `number`).
		const surgeBrand = getSurgeBrand(checker, type);
		const base = surgeBrand && getBrandBase(this.typescript, checker, type, surgeBrand);
		if (surgeBrand && base && this.reshapesBrand(type, base)) {
			this.reportReshapedBrand(type, surgeBrand.name, base, node);
			const blob: Field = { kind: "blob" };
			this.unwritten.add(blob);
			return blob;
		}
		if (surgeBrand !== undefined && this.reportAddedProperties(type, surgeBrand, node)) {
			const blob: Field = { kind: "blob" };
			this.unwritten.add(blob);
			return blob;
		}
		if (surgeBrand?.name === "Packed") {
			const inner = surgeBrand.args[0];
			return inner ? this.walk(inner, node, true) : { kind: "blob" };
		}
		if (surgeBrand?.name === "Length") {
			// Guarded itself, so a cycle through the container it counts, as in
			// `type Rows = DataType.Length<Rows[], DataType.u8>`, closes on the
			// brand and the helper's body keeps the count.
			return this.walkGuarded(type, packed, () => this.walkLength(surgeBrand.args, node, packed));
		}
		if (surgeBrand?.name === "Exact") {
			// Guarded for the same reason as `Length`.
			return this.walkGuarded(type, packed, () => this.walkExact(surgeBrand.args, node, packed));
		}
		if (surgeBrand?.name === "Vector2D") {
			const components = this.componentWidths("Vector2D", 2, surgeBrand.args, node);
			return components === undefined ? { kind: "vector2" } : { kind: "vector2", components };
		}
		if (surgeBrand?.name === "Vector3D") {
			const components = this.componentWidths("Vector3D", 3, surgeBrand.args, node);
			return components === undefined ? { kind: "vector3" } : { kind: "vector3", components };
		}
		if (surgeBrand?.name === "Transform") {
			return this.walkTransform(surgeBrand.args, node, packed);
		}
		if (surgeBrand?.name === "Range") {
			return this.walkRange(surgeBrand.args, node);
		}
		if (surgeBrand?.name === "Quantized") {
			return this.walkQuantized(surgeBrand.args, node, packed);
		}
		if (surgeBrand && NUM_BRAND_WIDTHS.has(surgeBrand.name)) {
			return { kind: "num", width: surgeBrand.name as NumWidth };
		}
		// The union of the widths is exported as a constraint for a type over
		// them. As a property's type it names no width, and left alone it would
		// reach the union rows and be reported as ten constituents of one
		// runtime type, which says nothing about widths.
		if (surgeBrand?.name === "Width") {
			this.report(
				`"DataType.Width" is the union of the number widths, not one of them -- give the property one ` +
					`width: ${[...NUM_BRAND_WIDTHS].map((width) => `"DataType.${width}"`).join(", ")}.`,
				node,
			);
			return { kind: "num", width: "f64" };
		}

		if ((type.flags & ts_.TypeFlags.Union) !== 0) {
			return this.walkUnion(type as ts.UnionType, node, packed);
		}

		// `unknown` and `any` admit `undefined`, and the checker reduces
		// `unknown | undefined` to `unknown`, so `a?: unknown` never reaches
		// `walkUnion`. Without a presence flag an `undefined` value pushes no
		// blob, and every later blob is read one position early.
		if ((type.flags & (ts_.TypeFlags.Unknown | ts_.TypeFlags.Any)) !== 0) {
			return { kind: "optional", inner: { kind: "blob" }, packed };
		}

		// `undefined` and `void` hold one value each, so both sides know it and
		// nothing is written. Walked on, neither has properties, so each fell to
		// the blob fallback, where an `undefined` pushes no blob and moves every
		// later blob one position early.
		if ((type.flags & (ts_.TypeFlags.Undefined | ts_.TypeFlags.Void)) !== 0) {
			return { kind: "literalConst", value: undefined };
		}
		if ((type.flags & ts_.TypeFlags.Never) !== 0) {
			this.report(`"never" has no value to encode -- a property that can never be set can be removed.`, node);
			return { kind: "blob" };
		}

		if ((type.flags & ts_.TypeFlags.BooleanLiteral) !== 0) {
			const value = checker.typeToString(type) === "true";
			return { kind: "literalConst", value };
		}
		if (type.isStringLiteral() || type.isNumberLiteral()) {
			return { kind: "literalConst", value: type.value };
		}
		if ((type.flags & ts_.TypeFlags.String) !== 0) {
			return { kind: "str" };
		}
		if ((type.flags & ts_.TypeFlags.Number) !== 0) {
			return { kind: "num", width: "f64" };
		}
		if ((type.flags & ts_.TypeFlags.Boolean) !== 0) {
			return { kind: "bool", packed };
		}

		// Identity-based, not a bare name match: a user-declared
		// `interface Vector3 { foo: string }` has `type.symbol.name ===
		// "Vector3"` too, so the scalar-kind table only applies to the real
		// `@rbxts/types` declaration (Transformer 4.1 in
		// docs/specs/transformer.md).
		const symbolName = type.symbol?.name;
		if (symbolName && symbolName in ROBLOX_SCALAR_KINDS && isFromTypesPackage(type.symbol?.declarations)) {
			const kind = ROBLOX_SCALAR_KINDS[symbolName];
			return (kind === "cframe" && packed ? { kind, packed } : { kind }) as Field;
		}
		if (symbolName && isFixedDatatype(symbolName) && isFromTypesPackage(type.symbol?.declarations)) {
			return { kind: "datatype", name: symbolName };
		}

		// `@rbxts/types` brands `Instance` (and every subclass) and every
		// Roblox datatype not covered above with its own `_nominal_*`
		// property (fbs and serio both key off the same brand). Routing them
		// to the blob channel here, before any structural check
		// below can walk their declared properties, is what makes them blobs
		// (Transformer 4.1 in docs/specs/transformer.md):
		// `Instance` has hundreds of properties and `Region3`/`TweenInfo`/etc.
		// have their own, so without this check they never reach the "opaque
		// type" fallback further down.
		if (isRobloxNominalType(type)) {
			return { kind: "blob" };
		}

		// These types carry properties inherited from their apparent type
		// (`String`/`Symbol` prototype members) or none at all, and either
		// way can't be structurally encoded -- reported instead of silently
		// routed to blob so a typo'd type doesn't disappear without a trace.
		if ((type.flags & ts_.TypeFlags.TemplateLiteral) !== 0) {
			this.report(
				`a template literal type can't be structurally encoded -- widen it to "string", or type it "unknown" to pass it through in "blobs".`,
				node,
			);
			return { kind: "blob" };
		}
		if ((type.flags & ts_.TypeFlags.ESSymbolLike) !== 0) {
			this.report(
				`"symbol" can't be structurally encoded -- type it "unknown" to pass it through in "blobs".`,
				node,
			);
			return { kind: "blob" };
		}
		if ((type.flags & ts_.TypeFlags.BigIntLike) !== 0) {
			this.report(
				`"bigint" can't be structurally encoded -- type it "unknown" to pass it through in "blobs".`,
				node,
			);
			return { kind: "blob" };
		}
		if ((type.flags & ts_.TypeFlags.Null) !== 0) {
			this.report(
				`"null" can't be structurally encoded -- type it "unknown" to pass it through in "blobs".`,
				node,
			);
			return { kind: "blob" };
		}
		if (
			checker.getSignaturesOfType(type, ts_.SignatureKind.Call).length > 0 ||
			checker.getSignaturesOfType(type, ts_.SignatureKind.Construct).length > 0
		) {
			this.report(
				`a function type can't be encoded -- it would round-trip as a stale reference in-process at best and be meaningless over a RemoteEvent at worst. Type it "unknown" to pass it through in "blobs" if this is intentional.`,
				node,
			);
			return { kind: "blob" };
		}

		if (this.isEnumItemUnionMember(type)) {
			// A single-member "union" (an enum with exactly one item) reaches
			// here as a plain object type rather than ts_.TypeFlags.Union.
			return this.walkEnum([type], node);
		}

		if (checker.isArrayType(type) || checker.isTupleType(type)) {
			return this.walkArrayOrTuple(type, node, packed);
		}

		if (this.isMapType(type) || this.isSetType(type)) {
			return this.walkMapOrSet(type, node, packed);
		}

		const indexInfos = checker.getIndexInfosOfType(type);
		if (type.getProperties().length > 0 && indexInfos.length > 0) {
			this.report(
				`a type with both declared properties and an index signature isn't supported -- split the index ` +
					`signature into its own "Record"/"Map" field, or type it "unknown" to pass it through in "blobs".`,
				node,
			);
			return { kind: "blob" };
		}

		if (type.getProperties().length > 0 || this.hasNoIndexOrProperties(type)) {
			const objectResult = this.tryWalkObject(type, node, packed);
			if (objectResult) {
				return objectResult;
			}
		}

		if (indexInfos.length > 0) {
			return this.walkIndexSignature(type, node, packed);
		}

		if (type.getProperties().length === 0) {
			// No declared properties and no index signature: an opaque type
			// (`unknown`, `Instance` and subclasses, or anything else this
			// walk doesn't recognize) -- the blob channel.
			return { kind: "blob" };
		}

		return this.tryWalkObject(type, node, packed) ?? { kind: "blob" };
	}

	/**
	 * The node a diagnostic about `prop`'s type points at: the property's own
	 * declaration when it is in the file being transformed, otherwise `node`
	 * (a declaration in a library's `.d.ts` is not where the user fixes it).
	 */
	private nodeForProperty(prop: ts.Symbol, node: ts.Node): ts.Node {
		const declaration = prop.valueDeclaration ?? prop.declarations?.[0];
		return declaration && declaration.getSourceFile() === node.getSourceFile() ? declaration : node;
	}

	/** `numericKey` is left out, not `false`, for an ordinary name, so the common `Field` stays `{ name, field }`. */
	private keyOf(prop: ts.Symbol): FieldKey {
		return this.isNumericKey(prop) ? { name: prop.name, numericKey: true } : { name: prop.name };
	}

	private isNumericKey(prop: ts.Symbol): boolean {
		const declaredName = (prop.valueDeclaration as ts.NamedDeclaration | undefined)?.name;
		if (declaredName) {
			const nameNode = this.typescript.isComputedPropertyName(declaredName)
				? declaredName.expression
				: declaredName;
			return this.typescript.isNumericLiteral(nameNode);
		}
		// No declared name to inspect (a mapped type such as `Record<0 | 1, T>`).
		return String(Number(prop.name)) === prop.name && Number(prop.name) >= 0;
	}

	private hasNoIndexOrProperties(type: ts.Type): boolean {
		return this.checker.getIndexInfosOfType(type).length === 0;
	}

	/**
	 * A type parameter, a type the checker leaves unresolved until one is
	 * known, or an intersection, template literal or string mapping that holds
	 * one. A union is left to `walkUnion`, which walks each of its types. A
	 * mapped type over a type parameter, such as `Partial<T>`, is an object type
	 * rather than any of these: walked on, it has the parameter's constraint's
	 * properties, or none. Its keys decide it, and TypeScript has no public
	 * accessor for them. Resolving the type's members records them in its
	 * internal `constraintType`, which this reads; a TypeScript that no longer
	 * records them there leaves the mapped type to the walk.
	 */
	private dependsOnTypeParameter(type: ts.Type): boolean {
		const flags = this.typescript.TypeFlags;
		const generic = (t: ts.Type): boolean => {
			if ((t.flags & (flags.InstantiableNonPrimitive | flags.Index)) !== 0) {
				return true;
			}
			if ((t.flags & flags.UnionOrIntersection) !== 0) {
				return (t as ts.UnionOrIntersectionType).types.some(generic);
			}
			if ((t.flags & flags.TemplateLiteral) !== 0) {
				return (t as ts.TemplateLiteralType).types.some(generic);
			}
			return (t.flags & flags.StringMapping) !== 0 && generic((t as ts.StringMappingType).type);
		};
		if ((type.flags & flags.Union) === 0 && generic(type)) {
			return true;
		}
		if (
			(type.flags & flags.Object) === 0 ||
			((type as ts.ObjectType).objectFlags & this.typescript.ObjectFlags.Mapped) === 0
		) {
			return false;
		}
		this.checker.getPropertiesOfType(type);
		const keys = (type as ts.Type & { constraintType?: ts.Type }).constraintType;
		return keys !== undefined && generic(keys);
	}

	// ---- objects --------------------------------------------------------

	private tryWalkObject(type: ts.Type, node: ts.Node, packed: boolean): Field | undefined {
		const properties = this.dataProperties(type);
		if (properties.length === 0) {
			return undefined;
		}
		if (this.inProgress.has(type)) {
			const helperName = this.helperNameFor(type, packed);
			return { kind: "recursiveRef", helperName };
		}
		const cached = this.getResolved(type, packed);
		if (cached) {
			return cached;
		}
		this.inProgress.add(type);

		const names = properties.map((p) => p.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		const fields: ObjectFieldEntry[] = [];
		for (const name of names) {
			const prop = properties.find((p) => p.name === name)!;
			const propType = this.checker.getTypeOfSymbolAtLocation(prop, node);
			fields.push({
				...this.keyOf(prop),
				field: this.walk(propType, this.nodeForProperty(prop, node), packed),
			});
		}

		this.inProgress.delete(type);
		let result: Field = { kind: "object", fields };
		const helperName = this.getHelperName(type, packed);
		if (helperName) {
			result = { kind: "object", fields, helperName };
		}
		this.setResolved(type, packed, result);
		return result;
	}

	/**
	 * The type's own name has no bearing on wire compatibility (only field
	 * order and kinds do), so any name that helps a reader match a helper
	 * back to its source type is fine -- prefer the alias name
	 * (`type X = ...`) over the declaration symbol's name, since an
	 * anonymous alias body's symbol is always `__type`.
	 */
	private helperBaseName(type: ts.Type): string {
		const aliasSymbol = (type as ts.Type & { aliasSymbol?: ts.Symbol }).aliasSymbol;
		return aliasSymbol?.name ?? type.symbol?.name ?? "recursive";
	}

	private helperNameFor(type: ts.Type, packed: boolean): string {
		let byPacked = this.helperNames.get(type);
		if (!byPacked) {
			byPacked = new Map<boolean, string>();
			this.helperNames.set(type, byPacked);
		}
		let name = byPacked.get(packed);
		if (!name) {
			name = nextHelperName(this.helperBaseName(type));
			byPacked.set(packed, name);
		}
		return name;
	}

	// ---- properties added to a brand --------------------------------------

	/**
	 * Reports the properties and index signatures that an intersection or an
	 * `extends` adds to a brand's base, or whose type it changes (Transformer
	 * 4.19 in docs/specs/transformer.md). The brand walks only its base, so
	 * each would be left out of the bytes. Where the base is a primitive, a
	 * Roblox type or a collection, which has no named fields in the bytes, a
	 * property is reported only where it is not a marker. An index signature
	 * is never a marker.
	 *
	 * `T | undefined` under a brand reduces to `T` with the brand's marker,
	 * so the base is compared without `undefined`. A union is compared member
	 * by member, each with the member of the base it adds least to:
	 * `getPropertiesOfType` lists only the properties every member of a union
	 * has.
	 */
	private reportAddedProperties(type: ts.Type, brand: SurgeBrand, node: ts.Node): boolean {
		const checker = this.checker;
		const base = getBrandBase(this.typescript, checker, type, brand);
		if (base === undefined) {
			return false;
		}
		const nonNullableBase = checker.getNonNullableType(base);
		const baseMembers = this.membersOf(nonNullableBase);
		const properties = new Map<string, ts.Symbol>();
		const indexes = new Map<string, ts.IndexInfo>();
		let shape: BaseShape = "value";
		const baseMemberSet = new Set(baseMembers);
		for (const member of this.membersOf(type)) {
			// A member that is a base member with markers, as each item of
			// `Packed<Enum.KeyCode>` is, is paired with it, without comparing it
			// with every other member, where that pairing leaves nothing to
			// report: a marker it adds, as in `Packed<Enum.KeyCode> & { readonly
			// __brand: "Key" }`, is allowed on the member it is.
			const contained = this.containedBaseMember(member, baseMemberSet);
			const direct = contained && this.additionsTo(member, contained);
			const settled = direct !== undefined && direct.properties.length + direct.indexes.length === 0;
			let least: Additions | undefined = direct;
			for (const baseMember of settled ? [] : baseMembers) {
				const additions = this.additionsTo(member, baseMember);
				if (least === undefined || additions.count < least.count) {
					least = additions;
				}
				if (least.count === 0) {
					break;
				}
			}
			if (least === undefined || least.properties.length + least.indexes.length === 0) {
				continue;
			}
			shape = mostRestrictive(shape, least.shape);
			for (const property of least.properties) {
				properties.set(checker.symbolToString(property), property);
			}
			for (const info of least.indexes) {
				indexes.set(checker.typeToString(info.keyType), info);
			}
		}
		if (properties.size === 0 && indexes.size === 0) {
			return false;
		}
		const baseName = checker.typeToString(nonNullableBase);
		const propertyNames = [...properties.keys()].map((name) => `"${name}"`);
		const indexNames = [...indexes.keys()].map((key) => `"[key: ${key}]"`);
		if (shape === "object") {
			const names = [...propertyNames, ...indexNames];
			const pronoun = names.length === 1 ? "it" : "them";
			const markers = [...properties.values()].filter((property) => this.isMarkerProperty(property));
			// A marker inside the object is walked as a field, which a string
			// literal is and a unique symbol cannot be.
			const markerSpelling = `"DataType.Packed<Flags & { readonly __brand: \\"Save\\" }>"`;
			this.report(
				markers.length === names.length
					? `"DataType.${brand.name}" encodes only the type it wraps, "${baseName}", and this type adds ` +
							`${names.join(", ")} to it, which would not be written -- put a marker inside the object the ` +
							`brand wraps, typed as one string literal, as in ${markerSpelling}.`
					: `"DataType.${brand.name}" encodes only the type it wraps, "${baseName}", and this type adds to it ` +
							`or changes ${names.join(", ")}, which would not be written -- move ${pronoun} inside the object ` +
							`the brand wraps, as in "DataType.Packed<Flags & { coins: number }>", or into an object that ` +
							`holds the branded value.` +
							(markers.length > 0
								? ` A marker goes inside too, typed as one string literal, as in ${markerSpelling}.`
								: ""),
				node,
			);
			return true;
		}
		if (propertyNames.length > 0) {
			const listed = propertyNames.join(", ");
			const one = propertyNames.length === 1;
			const marker =
				`make ${one ? "it" : "each"} a marker whose type is one literal value, a TypeScript enum member, a ` +
				`unique symbol or "never"`;
			this.report(
				shape === "collection"
					? `"DataType.${brand.name}" writes only the elements or entries of "${baseName}", which has no ` +
							`named fields in the bytes, so ${listed}, added to it, would not be written -- move ` +
							`${one ? "it" : "them"} into an object that holds the branded value, or ${marker}, such as ` +
							`"readonly __brand: \\"Ids\\"".`
					: `"${baseName}" holds no properties of its own at run time, so ${listed}, added to ` +
							`"DataType.${brand.name}", would not be written -- remove ${one ? "it" : "them"}, or ${marker}, ` +
							`such as "readonly __brand: \\"PlayerId\\"".`,
				node,
			);
		}
		if (indexNames.length > 0) {
			const one = indexNames.length === 1;
			this.report(
				`"DataType.${brand.name}" writes only "${baseName}", so the index signature${one ? "" : "s"} ` +
					`${indexNames.join(", ")} that this type adds or changes would not be written, and an index ` +
					`signature cannot be a marker -- remove ${one ? "it" : "them"}.`,
				node,
			);
		}
		return true;
	}

	/**
	 * The member of the base that `member` is, or holds as a constituent of
	 * its intersection, or `undefined`.
	 */
	private containedBaseMember(member: ts.Type, baseMembers: ReadonlySet<ts.Type>): ts.Type | undefined {
		if (baseMembers.has(member)) {
			return member;
		}
		return member.isIntersection() ? member.types.find((part) => baseMembers.has(part)) : undefined;
	}

	/** `type`'s members, or `type` alone, without `undefined` and `null`. */
	private membersOf(type: ts.Type): readonly ts.Type[] {
		const members = type.isUnion() ? type.types : [type];
		return members.filter(
			(member) => (member.flags & (this.typescript.TypeFlags.Undefined | this.typescript.TypeFlags.Null)) === 0,
		);
	}

	/**
	 * What `member` adds to `base`, or changes in it: its properties and index
	 * signatures that are not `base`'s, without the `_surge_` markers, and
	 * without other markers where `base` has no named fields in the bytes.
	 * `count` counts the markers too, so that a member is paired with the
	 * member of the base it is, not with one whose shape admits its markers.
	 */
	private additionsTo(member: ts.Type, base: ts.Type): Additions {
		const checker = this.checker;
		const shape = this.baseShape(base);
		const baseProperties = new Map(checker.getPropertiesOfType(base).map((p) => [p.escapedName, p]));
		const added = checker
			.getPropertiesOfType(member)
			.filter(
				(property) =>
					!isBrandMarker(property) &&
					!this.isBaseProperty(property, baseProperties.get(property.escapedName)),
			);
		const properties = shape === "object" ? added : added.filter((property) => !this.isMarkerProperty(property));
		// An index signature that the base and the added type both declare is
		// merged into a new one, so the value types are compared.
		const baseIndexes = checker.getIndexInfosOfType(base);
		const indexes = checker
			.getIndexInfosOfType(member)
			.filter((info) => !baseIndexes.some((b) => b.keyType === info.keyType && b.type === info.type));
		return { shape, properties, indexes, count: added.length + indexes.length };
	}

	/**
	 * Whether `property` is `baseProperty`, which has the same declarations.
	 * Their types are not compared: a method that returns `this`, as
	 * `Map.set` does, is instantiated anew for an intersection. A property
	 * that both the base and the added type declare, as `inner` in
	 * `Packed<{ inner: { a: boolean } }> & { inner: { coins: number } }`, has
	 * the declarations of both. One that a constituent repeats, as
	 * `Pick<F, "a">` repeats `F`'s `a`, lists a declaration twice, and so
	 * does one merged from two instantiations of one generic interface, as
	 * `v` in `Box<{ a: number }> & Box<{ b: string }>`, or from a mapped type
	 * over the base. Such a property is the base's only where its type is
	 * also the base property's.
	 */
	private isBaseProperty(property: ts.Symbol, baseProperty: ts.Symbol | undefined): boolean {
		if (baseProperty === undefined) {
			return false;
		}
		const declarations = new Set(property.declarations ?? []);
		const baseDeclarations = new Set(baseProperty.declarations ?? []);
		// A tuple's elements have no declarations to compare, and are
		// instantiated anew with the same type.
		if (declarations.size === 0 && baseDeclarations.size === 0) {
			return this.checker.getTypeOfSymbol(property) === this.checker.getTypeOfSymbol(baseProperty);
		}
		const repeated =
			declarations.size < (property.declarations?.length ?? 0) ||
			baseDeclarations.size < (baseProperty.declarations?.length ?? 0);
		return (
			declarations.size === baseDeclarations.size &&
			[...declarations].every((declaration) => baseDeclarations.has(declaration)) &&
			(!repeated || this.checker.getTypeOfSymbol(property) === this.checker.getTypeOfSymbol(baseProperty))
		);
	}

	/**
	 * How a brand's base is written: an object writes its named fields; an
	 * array, a tuple, a `Map`, a `Set` or a `Record` (a collection) writes
	 * its elements or entries; a primitive or a Roblox type (a value) writes
	 * its value. A part of an intersection whose properties are all markers,
	 * such as the one a brand leaves, is no data, and decides nothing beside a
	 * value or a collection. A union is as restrictive as its most restrictive
	 * member.
	 */
	private baseShape(type: ts.Type): BaseShape {
		if (type.isUnion()) {
			return this.membersOf(type).reduce<BaseShape>(
				(shape, member) => mostRestrictive(shape, this.baseShape(member)),
				"value",
			);
		}
		const parts = type.isIntersection() ? type.types : [type];
		if (
			parts.some(
				(part) =>
					(part.flags & this.typescript.TypeFlags.Object) === 0 ||
					isFromTypesPackage(part.symbol?.declarations),
			)
		) {
			return "value";
		}
		const collections = parts.filter((part) => this.isCollectionPart(part));
		return collections.length > 0 && parts.every((part) => collections.includes(part) || this.isMarkerOnly(part))
			? "collection"
			: "object";
	}

	/** Whether `type` is an array, a tuple, a `Map`, a `Set` or a `Record`. */
	private isCollectionPart(type: ts.Type): boolean {
		const checker = this.checker;
		return (
			checker.isArrayType(type) ||
			checker.isTupleType(type) ||
			this.isMapType(type) ||
			this.isSetType(type) ||
			(checker.getPropertiesOfType(type).length === 0 && checker.getIndexInfosOfType(type).length > 0)
		);
	}

	/** Whether every property of `type`, which has some, is a marker. */
	private isMarkerOnly(type: ts.Type): boolean {
		const checker = this.checker;
		const properties = checker.getPropertiesOfType(type);
		return (
			properties.length > 0 &&
			checker.getIndexInfosOfType(type).length === 0 &&
			properties.every((property) => isBrandMarker(property) || this.isMarkerProperty(property))
		);
	}

	/**
	 * Whether `property` only names its holder's type: its type, `undefined`
	 * aside, is one literal, enum member or unique symbol, or `never`, as
	 * `readonly __brand?: never` is.
	 */
	private isMarkerProperty(property: ts.Symbol): boolean {
		const flags = this.typescript.TypeFlags;
		const type = this.checker.getNonNullableType(this.checker.getTypeOfSymbol(property));
		return (type.flags & (flags.Unit | flags.Never)) !== 0;
	}

	// ---- DataType.Length<T, L> / DataType.Exact<T, N> --------------------

	/**
	 * `DataType.Length<T, L>` sets the width of the count `T` writes ahead of
	 * its contents. The width is applied to the field `T` walks to, rather
	 * than threaded through the walk as `packed` is, because it belongs to
	 * one container and not to the subtree under it: whichever of the five
	 * length-carrying kinds `T` turns out to be takes it, and a `T` with no
	 * count of its own is reported instead of quietly ignoring the brand.
	 */
	private walkLength(args: readonly ts.Type[], node: ts.Node, packed: boolean): Field {
		const [innerType, widthType] = args;
		if (!innerType) {
			return { kind: "blob" };
		}
		const field = this.walk(innerType, node, packed);
		if (widthType === undefined) {
			this.report(
				`"DataType.Length" needs its second argument: "DataType.u8", "DataType.u16", "DataType.u24" or ` +
					`"DataType.u32". Without the brand, a count is variable-length.`,
				node,
			);
			return field;
		}

		// A width brand is a `number`, so a number literal satisfies `L`'s
		// constraint, and only the walk can reject it. `Exact` is named only
		// for a length it takes.
		if (widthType.isNumberLiteral()) {
			const value = widthType.value;
			const exactHint =
				Number.isInteger(value) && value >= 0
					? ` A length fixed with no count is "DataType.Exact<T, ${value}>".`
					: "";
			this.report(`"DataType.Length" takes a count width, not "${value}".${exactHint}`, node);
			return field;
		}

		const width = getDataTypeBrand(widthType);
		if (width === undefined || !LENGTH_WIDTHS.has(width)) {
			this.report(
				`"DataType.Length"'s second argument must be "DataType.u8", "DataType.u16", "DataType.u24" or ` +
					`"DataType.u32"${width === undefined ? "" : `, not "DataType.${width}"`} -- a count is never ` +
					`negative and never fractional.`,
				node,
			);
			return field;
		}
		return this.withLength(field, width as LengthWidth, node);
	}

	/**
	 * `DataType.Exact<T, N>` fixes `T`'s length at `N` and writes no count.
	 * It walks to the same field as `Length` does, with the number as the
	 * length, so the emitter tells the two forms apart by the `CountSpec`
	 * alone.
	 */
	private walkExact(args: readonly ts.Type[], node: ts.Node, packed: boolean): Field {
		const [innerType, countType] = args;
		if (!innerType) {
			return { kind: "blob" };
		}
		const field = this.walk(innerType, node, packed);
		if (countType === undefined || !countType.isNumberLiteral()) {
			// `Length` is named only for a width it takes.
			const width = countType === undefined ? undefined : getDataTypeBrand(countType);
			const lengthHint =
				width !== undefined && LENGTH_WIDTHS.has(width)
					? ` A count width is "DataType.Length<T, DataType.${width}>".`
					: "";
			this.report(
				`"DataType.Exact"'s second argument must be a whole number literal, such as 8` +
					`${countType === undefined ? "" : `, not "${this.checker.typeToString(countType)}"`}.${lengthHint}`,
				node,
			);
			return field;
		}
		const exact = countType.value;
		if (!Number.isInteger(exact) || exact < 0) {
			this.report(`"DataType.Exact"'s length must be a whole number that is not negative, not "${exact}".`, node);
			return field;
		}
		return this.withLength(field, exact, node);
	}

	/**
	 * Every width is recorded, `u32` included: absence is the variable-length
	 * count an unbranded container writes (Wire format 6.9 in
	 * docs/specs/wire-format.md), which no width brand names, so `Length` has
	 * no default (rule 4 of DataType brands in docs/coding-standards.md). A
	 * number is `Exact`'s length, and the diagnostics name the brand it
	 * came from.
	 */
	private withLength(field: Field, length: CountSpec, node: ts.Node): Field {
		const exact = typeof length === "number";
		const brand = exact ? "DataType.Exact" : "DataType.Length";
		switch (field.kind) {
			case "str":
			case "buffer":
			case "array":
				return { ...field, length };
			case "dict": {
				if (exact) {
					this.report(
						`"DataType.Exact" does not apply to a Map, a Set, or a Record: the write side counts ` +
							`entries as it iterates them, so it cannot promise a fixed number, and a mismatch ` +
							`would misread every field after this one. Give it "DataType.Length" with a count ` +
							`width instead.`,
						node,
					);
					return field;
				}
				return { ...field, length };
			}
			case "tuple": {
				if (field.rest === undefined) {
					this.report(
						`"${brand}" has nothing to set on a tuple with no rest element -- its elements are ` +
							`written inline and it has no count.`,
						node,
					);
					return field;
				}
				return { ...field, length };
			}
			case "bitSet":
				this.report(
					`"${brand}" has nothing to set on a Set of literal values inside "DataType.Packed" -- ` +
						`it is written as one bit per value it can hold, with no count.`,
					node,
				);
				return field;
			default:
				if (this.unwritten.has(field)) {
					return field;
				}
				this.report(
					exact
						? `"${brand}" applies to a string, an array, a buffer, or a tuple's rest element, ` +
								`and "${field.kind}" has no length.`
						: `"${brand}" applies to a string, an array, a Map, a Set, a Record, a buffer, or ` +
								`a tuple's rest element, and "${field.kind}" writes no count.`,
					node,
				);
				return field;
		}
	}

	// ---- DataType.Vector2D<X, Y> / Vector3D<X, Y, Z> / Transform<X, Y, Z> --

	/**
	 * The widths the `count` components of a `Vector2` or a `Vector3`, or of a
	 * `CFrame`'s position, are stored at. An argument left off defaults to the
	 * first one and the first to `f32`, exactly as the brands themselves
	 * declare (`Y extends Width = X, Z extends Width = X`).
	 *
	 * All at the default is recorded as no widths at all rather than as
	 * `f32`s, so a fully defaulted brand walks to the very same field the
	 * unbranded type does -- rule 4 of DataType brands in
	 * docs/coding-standards.md, checkable on the IR and not
	 * only on the bytes. A bad width reports and is dropped, which leaves the
	 * same field and the diagnostic to explain it. `f64` is a bad width here:
	 * all three types hold `f32` components, so it would only add bytes.
	 */
	private componentWidths(
		brand: string,
		count: 2,
		args: readonly ts.Type[],
		node: ts.Node,
	): Vector2Widths | undefined;
	private componentWidths(
		brand: string,
		count: 3,
		args: readonly ts.Type[],
		node: ts.Node,
	): ComponentWidths | undefined;
	private componentWidths(
		brand: string,
		count: 2 | 3,
		args: readonly ts.Type[],
		node: ts.Node,
	): readonly NumWidth[] | undefined {
		const parsed: NumWidth[] = [];
		for (let i = 0; i < count; i += 1) {
			const argument = args[i];
			if (argument === undefined) {
				parsed.push(parsed[0] ?? DEFAULT_COMPONENT_WIDTH);
				continue;
			}
			const width = getDataTypeBrand(argument);
			if (width === undefined || !NUM_BRAND_WIDTHS.has(width)) {
				this.report(
					`"DataType.${brand}"'s component widths must each be one of the "DataType" number widths` +
						`${width === undefined ? "" : `, not "DataType.${width}"`}.`,
					node,
				);
				return undefined;
			}
			if (width === "f64") {
				this.report(
					`"DataType.f64" is not a component width of "DataType.${brand}": a Vector2, a Vector3 and a ` +
						`CFrame hold f32 components, so an f64 one writes 4 bytes more and keeps nothing more -- use ` +
						`"DataType.f32", or leave the width off.`,
					node,
				);
				return undefined;
			}
			parsed.push(width as NumWidth);
		}
		return parsed.every((width) => width === DEFAULT_COMPONENT_WIDTH) ? undefined : parsed;
	}

	/**
	 * `DataType.Transform<X, Y, Z>` sets the widths of a `CFrame`'s position.
	 * The rotation is not its business: it stays an f32 axis-angle triple, as
	 * Wire format 7.1 in docs/specs/wire-format.md states.
	 *
	 * Inside `Packed<T>` there is nothing to set. That `CFrame` goes through
	 * `writePackedCFrame`, whose header decides whether a position is written
	 * at all and writes it at one layout when it is, so a width other than the
	 * default is reported rather than silently dropped.
	 */
	private walkTransform(args: readonly ts.Type[], node: ts.Node, packed: boolean): Field {
		const position = this.componentWidths("Transform", 3, args, node);
		if (position === undefined) {
			return packed ? { kind: "cframe", packed: true } : { kind: "cframe" };
		}
		if (packed) {
			this.report(
				`"DataType.Transform" has nothing to set on a CFrame inside "DataType.Packed" -- the packed ` +
					`form writes the position through a runtime function, at a layout of its own, and only when ` +
					`its header does not already give it.`,
				node,
			);
			return { kind: "cframe", packed: true };
		}
		return { kind: "cframe", position };
	}

	/**
	 * `DataType.Quantized<T>` writes a `CFrame`'s rotation as three i16s
	 * instead of three f32s, and leaves its position to `T`, which may be a
	 * `Transform`. Inside `Packed<T>` the rotation goes through
	 * `writePackedCFrame` instead, so there is nothing for it to set.
	 */
	private walkQuantized(args: readonly ts.Type[], node: ts.Node, packed: boolean): Field {
		const [innerType] = args;
		if (!innerType) {
			return { kind: "blob" };
		}
		const field = this.walk(innerType, node, packed);
		if (field.kind !== "cframe") {
			if (this.unwritten.has(field)) {
				return field;
			}
			this.report(`"DataType.Quantized" applies to a CFrame, and "${field.kind}" is not one.`, node);
			return field;
		}
		if (field.packed) {
			this.report(
				`"DataType.Quantized" has nothing to set on a CFrame inside "DataType.Packed" -- the packed ` +
					`form writes the rotation through a runtime function, and only when its header does not ` +
					`already give it.`,
				node,
			);
			return field;
		}
		return { ...field, quantized: true };
	}

	// ---- DataType.Range<Min, Max, W> --------------------------------------

	/**
	 * `DataType.Range<Min, Max, W>` states the values a number takes. `W` is
	 * `number`, the default, which narrows to the smallest integer width
	 * holding every whole number from `Min` to `Max`, or a width brand, which
	 * is kept and must hold them. The range itself is recorded for
	 * `writeChecks` and changes no byte.
	 *
	 * A range the width cannot hold is a diagnostic rather than a silent
	 * widening, and so is a fractional bound on anything but a float width:
	 * narrowing to an integer width is what makes the value a whole number.
	 */
	private walkRange(args: readonly ts.Type[], node: ts.Node): Field {
		const [minType, maxType, widthType] = args;
		const fallback: Field = { kind: "num", width: "f64" };
		if (minType === undefined || maxType === undefined || widthType === undefined) {
			return fallback;
		}
		if (!minType.isNumberLiteral() || !maxType.isNumberLiteral()) {
			// A width put first, as in `Range<DataType.u16, 0, 100>`, type-checks,
			// since a width brand is a `number`, with the width as `Min` and the
			// bounds as `Max` and `W`. It is reported in the order the brand takes.
			const firstWidth = rangeWidth(this.checker, this.typescript, minType);
			if (firstWidth !== null && maxType.isNumberLiteral() && widthType.isNumberLiteral()) {
				const reordered =
					`DataType.Range<${maxType.value}, ${widthType.value}` +
					`${firstWidth === undefined ? "" : `, DataType.${firstWidth}`}>`;
				this.report(`"DataType.Range" takes its bounds first and its width last, as in "${reordered}".`, node);
				return fallback;
			}
			this.report(
				`"DataType.Range"'s bounds must each be a number literal, such as "DataType.Range<0, 100>".`,
				node,
			);
			const width = this.explicitRangeWidth(widthType, node);
			return width ? { kind: "num", width } : fallback;
		}
		const explicitWidth = this.explicitRangeWidth(widthType, node);
		if (explicitWidth === null) {
			return fallback;
		}
		const min = minType.value;
		const max = maxType.value;
		const width = explicitWidth ?? narrowestWidth(min, max);
		const spelled = `DataType.Range<${min}, ${max}${explicitWidth === undefined ? "" : `, DataType.${explicitWidth}`}>`;
		if (min > max) {
			this.report(`"DataType.Range"'s minimum ${min} is greater than its maximum ${max}.`, node);
			return { kind: "num", width };
		}
		const whole = width !== "f32" && width !== "f64" ? true : explicitWidth === undefined;
		if (whole && (!Number.isInteger(min) || !Number.isInteger(max))) {
			this.report(
				`"${spelled}" holds whole numbers, so its bounds must be whole numbers. Give a fractional range a ` +
					`float width, such as "DataType.Range<${min}, ${max}, DataType.f32>".`,
				node,
			);
			return { kind: "num", width };
		}
		const [lowest, highest] = WIDTH_LIMITS[width];
		if (min < lowest || max > highest) {
			this.report(
				`"DataType.${width}" cannot hold every value of "${spelled}" -- give the range a wider width, or ` +
					`leave the width out to have the narrowest one chosen.`,
				node,
			);
			return { kind: "num", width };
		}
		return { kind: "num", width, range: { min, max, whole } };
	}

	/** {@link rangeWidth}, reporting a `W` that names no width. */
	private explicitRangeWidth(widthType: ts.Type, node: ts.Node): NumWidth | undefined | null {
		const width = rangeWidth(this.checker, this.typescript, widthType);
		if (width !== null) {
			return width;
		}
		this.report(
			`"DataType.Range"'s width must be "number" or one of the "DataType" number widths, not ` +
				`"${this.checker.typeToString(widthType)}".`,
			node,
		);
		return null;
	}

	// ---- arrays / tuples --------------------------------------------------

	// Guarded like a union, so a cycle through arrays or tuples alone, such as
	// `type Nest = Nest[]`, compiles to a helper instead of recursing forever.
	private walkArrayOrTuple(type: ts.Type, node: ts.Node, packed: boolean): Field {
		return this.walkGuarded(type, packed, () => this.walkArrayOrTupleBody(type, node, packed));
	}

	private walkArrayOrTupleBody(type: ts.Type, node: ts.Node, packed: boolean): Field {
		const checker = this.checker;
		if (checker.isTupleType(type)) {
			const typeArgs = checker.getTypeArguments(type as ts.TypeReference);
			const target = (type as ts.TypeReference).target as ts.TupleType;
			const elementFlags = target.elementFlags;
			const fixed: Field[] = [];
			let rest: Field | undefined;
			for (let i = 0; i < typeArgs.length; i++) {
				const flags = elementFlags[i];
				if ((flags & this.typescript.ElementFlags.Variable) !== 0 && i !== typeArgs.length - 1) {
					this.report(
						`a tuple with a rest element that isn't last (for example "[...number[], string]") isn't ` +
							`supported -- move the rest element to the end.`,
						node,
					);
					return { kind: "blob" };
				}
				const elementField = this.walk(typeArgs[i], node, packed);
				if ((flags & this.typescript.ElementFlags.Rest) !== 0) {
					rest = elementField;
				} else {
					fixed.push(elementField);
				}
			}
			return { kind: "tuple", fixed, rest };
		}
		const elementType = checker.getIndexTypeOfType(type, this.typescript.IndexKind.Number) ?? checker.getAnyType();
		return { kind: "array", element: this.walk(elementType, node, packed) };
	}

	// ---- map / set / record (unified `dict`) -----------------------------

	private isMapType(type: ts.Type): boolean {
		const symbol = type.symbol;
		return (symbol?.name === "Map" || symbol?.name === "ReadonlyMap") && isBuiltinCollection(symbol.declarations);
	}
	private isSetType(type: ts.Type): boolean {
		const symbol = type.symbol;
		return (symbol?.name === "Set" || symbol?.name === "ReadonlySet") && isBuiltinCollection(symbol.declarations);
	}

	// A `Map`, a `Set` or an index signature can hold itself, as in
	// `interface D { [k: string]: D }`, with no object type of properties or
	// union on the cycle to stop it, so each is guarded as an array is.
	private walkMapOrSet(type: ts.Type, node: ts.Node, packed: boolean): Field {
		return this.walkGuarded(type, packed, () => this.walkMapOrSetBody(type, node, packed));
	}

	private walkMapOrSetBody(type: ts.Type, node: ts.Node, packed: boolean): Field {
		const checker = this.checker;
		const isSet = this.isSetType(type);
		const typeArgs = checker.getTypeArguments(type as ts.TypeReference);
		const keyField = this.walk(typeArgs[0], node, packed);
		const members = isSet && packed ? setMembers(keyField) : undefined;
		if (members !== undefined) {
			return keyField.guards === undefined
				? { kind: "bitSet", members }
				: { kind: "bitSet", members, memberGuards: keyField.guards };
		}
		const valueField = isSet ? undefined : this.walk(typeArgs[1], node, packed);
		return { kind: "dict", key: keyField, value: valueField, source: isSet ? "set" : "map" };
	}

	private walkIndexSignature(type: ts.Type, node: ts.Node, packed: boolean): Field {
		return this.walkGuarded(type, packed, () => this.walkIndexSignatureBody(type, node, packed));
	}

	private walkIndexSignatureBody(type: ts.Type, node: ts.Node, packed: boolean): Field {
		// `Record<SomeUnion, V>` (a finite key union, not a true index
		// signature) is intentionally out of scope for this kind -- a finite
		// key union is walked as a fixed-property object instead, above,
		// before this is ever reached.
		const info = this.checker.getIndexInfosOfType(type)[0];
		const keyField = this.walk(info.keyType, node, packed);
		const valueField = this.walk(info.type, node, packed);
		return { kind: "dict", key: keyField, value: valueField, source: "record" };
	}

	// ---- enums ------------------------------------------------------------

	private isEnumItemLike(type: ts.Type): boolean {
		// The shape alone also matches a user type with these three
		// properties, which the emitter would then look up under `Enum`.
		if (!isFromTypesPackage(type.symbol?.declarations)) {
			return false;
		}
		const props = type.getProperties();
		const names = new Set(props.map((p) => p.name));
		return names.has("Name") && names.has("Value") && names.has("EnumType");
	}

	/** The symbol of the enum that declares an item (`Enum.SortOrder` for `Enum.SortOrder.Name`). */
	private enumOf(item: ts.Type): ts.Symbol | undefined {
		return (item.symbol as (ts.Symbol & { parent?: ts.Symbol }) | undefined)?.parent;
	}

	private isEnumItemUnionMember(type: ts.Type): boolean {
		return this.isEnumItemLike(type);
	}

	private walkEnum(constituents: ts.Type[], node: ts.Node): Field {
		const checker = this.checker;
		const named: string[] = [];
		for (const constituent of constituents) {
			const nameProp = constituent.getProperty("Name");
			const nameType = nameProp ? checker.getTypeOfSymbolAtLocation(nameProp, node) : undefined;
			if (!nameType || !nameType.isStringLiteral()) {
				// A bare `EnumItem` field (not a specific `Enum.*` type): `Name` is
				// the general `string` type rather than a member's literal name, so
				// there is no member list to index into. Reported instead of
				// classified, since the alternative is `Enum.Enum.EnumItem` on the
				// read side, which errors at runtime (Transformer 7.2 in
				// docs/specs/transformer.md).
				this.report(
					`a bare "EnumItem" field isn't supported -- narrow it to a specific enum type, e.g. "Enum.KeyCode".`,
					node,
				);
				return { kind: "blob" };
			}
			named.push(nameType.value);
		}
		named.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

		// One `enum` field indexes the members of one enum, so the caller
		// passes the items of one enum: `walkUnionBody` groups a union's items
		// by enum.
		const first = constituents[0];
		const parentSymbol = this.enumOf(first);

		const aliasName = (first as ts.Type & { aliasSymbol?: ts.Symbol }).aliasSymbol?.name;
		const enumName = aliasName ?? parentSymbol?.name ?? "Enum";
		// One item has one value, which the type already gives, so it writes
		// no index (Wire format 4.12).
		if (named.length === 1) {
			return { kind: "literalConst", value: { enumName, member: named[0] } };
		}
		return { kind: "enum", enumName, members: named };
	}

	// ---- unions -------------------------------------------------------

	/**
	 * Recursion through a union (or an alias resolving to one) has no
	 * declaration symbol to key the recursion guard by the way
	 * `tryWalkObject` keys on an object type's symbol -- this guards by the
	 * union's own `ts.Type` identity instead (see the field comment on
	 * `resolved` above), so a discriminated union that reappears on its own
	 * walk path compiles to a helper instead of recursing the walker
	 * forever. Wrapping the whole union walk (not only the table-shaped
	 * branch in `classifyUnion`) costs nothing on the common, non-recursive
	 * cases: they simply never hit the `inProgress`/helper paths.
	 *
	 * Unlike `tryWalkObject`, which can attach `helperName` directly onto its
	 * `object` result (`Field`'s `object` variant has that slot, and
	 * `emit/write.ts` and `emit/read.ts` dispatch on it), no other `Field` kind has anywhere to
	 * carry a helper marker. So here, once a walk this method starts turns
	 * out to need a helper, *every* call site that walk passes through --
	 * including the outermost one, whether that's the root declaration or a
	 * plain, non-recursive-looking field elsewhere -- gets back
	 * `{ kind: "recursiveRef", helperName }` instead of the real structure.
	 * The real structure exists exactly once, in `resolved`, reachable only
	 * through `getHelperFields()` (what `emit/index.ts`'s `ensureHelper` builds the
	 * helper's body from).
	 */
	private walkUnion(type: ts.UnionType, node: ts.Node, packed: boolean): Field {
		const optional = this.optionalOf(type);
		if (optional !== undefined) {
			return { kind: "optional", inner: this.walk(optional, node, packed), packed };
		}
		return this.walkGuarded(type, packed, () => this.walkUnionBody(type, node, packed));
	}

	/**
	 * The type a `T | undefined` is optional over, walked as `T` itself: guarded
	 * and cached as `T`, so a recursive `T` has one helper whether a property
	 * holds it or holds it optionally, and its presence is a bit of a packed
	 * region (Wire format 8.1) rather than a byte of the helper. A brand alias on
	 * `T`, such as `DataType.Width`, stays on it too. A union of literals or of
	 * `true` and `false` keeps `undefined` as a value of its own (`walkUnionBody`),
	 * and a union that holds `null` is left there for `classifyUnion` to report.
	 */
	private optionalOf(type: ts.UnionType): ts.Type | undefined {
		const ts_ = this.typescript;
		const nonUndefined = type.types.filter((t) => (t.flags & ts_.TypeFlags.Undefined) === 0);
		const literalLike = (t: ts.Type): boolean =>
			t.isStringLiteral() || t.isNumberLiteral() || (t.flags & ts_.TypeFlags.BooleanLiteral) !== 0;
		if (
			nonUndefined.length === type.types.length ||
			nonUndefined.length === 0 ||
			nonUndefined.every(literalLike) ||
			nonUndefined.some((t) => (t.flags & ts_.TypeFlags.Null) !== 0)
		) {
			return undefined;
		}
		const inner = nonUndefined.length === 1 ? nonUndefined[0] : this.checker.getNonNullableType(type);
		return inner === type ? undefined : inner;
	}

	/**
	 * The recursion guard of {@link walkUnion}, for a type whose `Field` has no
	 * `helperName` slot: a union, an array, a tuple, a `Map`, a `Set`, an index
	 * signature, or a `Length` or `Exact` brand. A type that reappears on its
	 * own walk path becomes a `recursiveRef`, and once a helper exists every
	 * reference to the type, the outermost included, is one.
	 */
	private walkGuarded(type: ts.Type, packed: boolean, walkBody: () => Field): Field {
		const cached = this.getResolved(type, packed);
		if (cached !== undefined) {
			const helperName = this.getHelperName(type, packed);
			return helperName ? { kind: "recursiveRef", helperName } : cached;
		}
		if (this.inProgress.has(type)) {
			return { kind: "recursiveRef", helperName: this.helperNameFor(type, packed) };
		}
		this.inProgress.add(type);
		const field = walkBody();
		this.inProgress.delete(type);
		this.setResolved(type, packed, field);
		const helperName = this.getHelperName(type, packed);
		return helperName ? { kind: "recursiveRef", helperName } : field;
	}

	private walkUnionBody(type: ts.UnionType, node: ts.Node, packed: boolean): Field {
		const ts_ = this.typescript;
		const checker = this.checker;
		let constituents = [...type.types];

		const hasUndefined = constituents.some((t) => (t.flags & ts_.TypeFlags.Undefined) !== 0);
		const nonUndefined = constituents.filter((t) => ((t.flags & ts_.TypeFlags.Undefined) !== 0) === false);

		// The checker represents the plain `boolean` type itself as the union
		// `true | false` in property-type position (unlike `number`/`string`,
		// which keep their own non-union flags), so it must be special-cased
		// here before the generic literal-union branch below turns it into a
		// wasteful literal-index encoding and makes `Packed<T>` unable to find
		// any `bool` field to pack.
		const isBooleanLiteral = (t: ts.Type): boolean => (t.flags & ts_.TypeFlags.BooleanLiteral) !== 0;
		if (
			nonUndefined.length === 2 &&
			nonUndefined.every(isBooleanLiteral) &&
			new Set(nonUndefined.map((t) => checker.typeToString(t))).size === 2
		) {
			const boolField: Field = { kind: "bool", packed };
			return hasUndefined ? { kind: "optional", inner: boolField, packed } : boolField;
		}

		const isLiteralLike = (t: ts.Type): boolean =>
			t.isStringLiteral() || t.isNumberLiteral() || (t.flags & ts_.TypeFlags.BooleanLiteral) !== 0;

		if (nonUndefined.length > 0 && nonUndefined.every(isLiteralLike)) {
			const values = nonUndefined.map((t) =>
				t.isStringLiteral() || t.isNumberLiteral() ? t.value : checker.typeToString(t) === "true",
			);
			values.sort(compareLiteral);
			if (hasUndefined) {
				return { kind: "literal", values: [...values, undefined as unknown as string] };
			}
			if (values.length === 1) {
				return { kind: "literalConst", value: values[0] };
			}
			return { kind: "literal", values };
		}

		// TypeScript flattens an enum in a union into its items, so the items
		// are grouped back by the enum that declares them, and each group is
		// one `enum` variant.
		const enumGroups = new Map<ts.Symbol | undefined, ts.Type[]>();
		for (const item of nonUndefined.filter((t) => this.isEnumItemLike(t))) {
			const key = this.enumOf(item);
			enumGroups.set(key, [...(enumGroups.get(key) ?? []), item]);
		}

		// A union of one enum's items and `undefined` is an `optional` of the
		// enum by `optionalOf`, so `undefined` is not among these.
		if (enumGroups.size === 1 && nonUndefined.every((t) => this.isEnumItemLike(t))) {
			return this.walkEnum(nonUndefined, node);
		}

		if (hasUndefined && nonUndefined.length === 1) {
			return { kind: "optional", inner: this.walk(nonUndefined[0], node, packed), packed };
		}

		const reported = this.diagnostics.length;
		const enumVariants = [...enumGroups.values()].map((group) => this.walkEnum(group, node));
		// A group that `walkEnum` rejected has reported why, which the checks
		// in `classifyUnion` would report again as an opaque variant.
		if (this.diagnostics.length > reported) {
			return { kind: "blob" };
		}
		constituents = nonUndefined.length > 0 ? nonUndefined.filter((t) => !this.isEnumItemLike(t)) : constituents;
		// Keys every member carries, as an intersection that distributes over
		// a guarded union leaves, guard the union once, not each member.
		const shared = new Set(guardRecords(checker, type).flatMap((record) => record.key ?? []));
		const union = this.classifyUnion(constituents, node, packed, enumVariants, shared);
		return hasUndefined ? { kind: "optional", inner: union, packed } : union;
	}

	/**
	 * A union's variants: a tagged union where every constituent is an object
	 * with a shared literal discriminant, and a guarded union otherwise.
	 * `walked` are variants already walked from constituents that are not in
	 * `constituents`, such as an enum's items.
	 */
	private classifyUnion(
		constituents: ts.Type[],
		node: ts.Node,
		packed: boolean,
		walked: ReadonlyArray<Field> = [],
		shared: ReadonlySet<string> = new Set(),
	): Field {
		// A tuple's `length` is a literal, but a tuple is not an object with a
		// tag: walked as one, its inherited `Array` methods each fail the walk.
		const objectLike = constituents.filter(
			(t) => this.dataProperties(t).length > 0 && !this.checker.isTupleType(t) && !this.checker.isArrayType(t),
		);
		if (walked.length === 0 && objectLike.length === constituents.length) {
			const discriminant = this.findDiscriminant(objectLike, node);
			if (discriminant) {
				return this.buildTaggedUnion(objectLike, discriminant, node, packed, shared);
			}
		}

		const reported = this.diagnostics.length;
		const all = [...walked, ...constituents.map((t) => withoutGuards(this.walk(t, node, packed), shared))];
		// A rejected constituent has reported why and walked to a `blob`, which
		// would otherwise pass for an opaque variant.
		if (this.diagnostics.length > reported) {
			return { kind: "blob" };
		}
		// Every opaque constituent goes through the blob channel alike, so
		// they are one `blob` variant, which keeps their guards only where
		// every one of them has the same. One key names one type, so that
		// holds only where one opaque member is guarded and it is the only one.
		const opaqueFields = all.filter((f) => f.kind === "blob");
		const opaque = opaqueFields.length > 0;
		const fields = all.filter((f) => f.kind !== "blob");
		const blobGuards = opaqueFields[0]?.guards ?? [];
		const unlike = opaqueFields.find((f) => (f.guards ?? []).join(",") !== blobGuards.join(","));
		if (unlike !== undefined) {
			const unlikeGuards = unlike.guards ?? [];
			const key = [...unlikeGuards, ...blobGuards].find(
				(k) => !unlikeGuards.includes(k) || !blobGuards.includes(k),
			);
			this.report(
				`the guard "${key}" is on one of this union's opaque members, which the blob channel passes ` +
					`through alike, so it cannot run on that member alone -- guard the whole union instead.`,
				node,
			);
			return { kind: "blob" };
		}
		const blob: Field = blobGuards.length === 0 ? { kind: "blob" } : { kind: "blob", guards: blobGuards };

		// Every constituent routed to the blob channel (for
		// example a union of `Instance` subclasses, now that they're
		// nominally detected -- Transformer 4.4 in docs/specs/transformer.md):
		// there is nothing left to guard on, since the blob
		// channel writes and reads identically regardless of which variant
		// produced the value.
		if (opaque && fields.length === 0) {
			return blob;
		}

		// The write side picks a variant with a runtime type check (`guardFor`
		// in emit/write.ts), so every shape that check can't decide is rejected
		// here. An opaque value has no type to check: its variant is the last,
		// which the write takes when no check passes.
		const unguardable = fields.find((f) => f.kind !== "literalConst" && runtimeTypeTag(f) === undefined);
		if (unguardable) {
			this.report(`a "${unguardable.kind}" variant isn't supported as a member of this union.`, node);
			return { kind: "blob" };
		}

		const tableShapedCount = fields.filter((f) => runtimeTypeTag(f) === "table").length;
		if (tableShapedCount > 1) {
			this.report(
				"this union has two or more table-shaped variants (object/array/tuple/Map/Set/Record) with no " +
					"shared literal discriminant. Structural union guards for this case aren't implemented -- add a " +
					"unique literal discriminant property to each variant instead.",
				node,
			);
			return { kind: "blob" };
		}
		const seenTags = new Set<string>();
		for (const variant of fields) {
			const tag = runtimeTypeTag(variant);
			if (tag === undefined) {
				continue;
			}
			if (seenTags.has(tag)) {
				this.report(
					`this union has two or more variants that are all "${tag}" at runtime (for example two ` +
						`"DataType" number widths), so the write side can't tell them apart.`,
					node,
				);
				return { kind: "blob" };
			}
			seenTags.add(tag);
		}
		// Sorted by kind, then by value for two `literalConst` variants and by
		// name for two `datatype` or two `enum` variants (the only kinds that
		// can repeat among guarded-union variants): `type.types`
		// order is otherwise the checker's unstable type-id order (see
		// `compareLiteral`'s doc comment), and the variant index is encoded in
		// the buffer.
		const variants: Field[] = [...fields].sort((a, b) => {
			if (a.kind !== b.kind) {
				return a.kind < b.kind ? -1 : 1;
			}
			if (a.kind === "literalConst" && b.kind === "literalConst") {
				return compareConst(a.value, b.value);
			}
			if (a.kind === "datatype" && b.kind === "datatype") {
				return compareLiteral(a.name, b.name);
			}
			if (a.kind === "enum" && b.kind === "enum") {
				return compareLiteral(a.enumName, b.enumName);
			}
			return 0;
		});
		if (opaque) {
			variants.push(blob);
		}
		return { kind: "guardedUnion", variants };
	}

	private findDiscriminant(variants: ts.Type[], node: ts.Node): string | undefined {
		const checker = this.checker;
		// Name-sorted, not declaration order: when two properties both qualify
		// as a discriminant, the choice must not depend on which was declared
		// first in variant 0 (see `compareLiteral`'s doc comment).
		const candidateNames = variants[0]
			.getProperties()
			.map((p) => p.name)
			.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
		for (const name of candidateNames) {
			const values: Array<string | number | boolean> = [];
			let ok = true;
			for (const variant of variants) {
				const prop = variant.getProperty(name);
				if (!prop) {
					ok = false;
					break;
				}
				const propType = checker.getTypeOfSymbolAtLocation(prop, node);
				if (propType.isStringLiteral() || propType.isNumberLiteral()) {
					values.push(propType.value);
				} else if ((propType.flags & this.typescript.TypeFlags.BooleanLiteral) !== 0) {
					values.push(checker.typeToString(propType) === "true");
				} else {
					ok = false;
					break;
				}
			}
			if (ok && new Set(values).size === values.length) {
				return name;
			}
		}
		return undefined;
	}

	private buildTaggedUnion(
		variants: ts.Type[],
		tagKey: string,
		node: ts.Node,
		packed: boolean,
		shared: ReadonlySet<string>,
	): Field {
		const checker = this.checker;
		const builtVariants = variants.map((variant) => {
			const prop = variant.getProperty(tagKey)!;
			const propType = checker.getTypeOfSymbolAtLocation(prop, node);
			const tagValue: string | number | boolean =
				propType.isStringLiteral() || propType.isNumberLiteral()
					? propType.value
					: checker.typeToString(propType) === "true";
			const properties = this.dataProperties(variant).filter((p) => p.name !== tagKey);
			const names = properties.map((p) => p.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
			const fields = names.map((name) => {
				const propSymbol = properties.find((p) => p.name === name)!;
				const propType2 = checker.getTypeOfSymbolAtLocation(propSymbol, node);
				return {
					...this.keyOf(propSymbol),
					field: this.walk(propType2, this.nodeForProperty(propSymbol, node), packed),
				};
			});
			const guards = this.guardKeysOf(variant, node).filter((key) => !shared.has(key));
			return guards.length === 0 ? { tagValue, fields } : { tagValue, fields, guards };
		});
		// Sorted by tag value for the same reason object properties are
		// sorted by name (Wire format 5.1 and 5.6 in docs/specs/wire-format.md
		//): union constituent order
		// from `type.types` reflects declaration/normalization order, not
		// anything guaranteed stable across differently-constructed
		// equivalent types, and the variant index is encoded in the buffer.
		builtVariants.sort((a, b) => compareLiteral(a.tagValue, b.tagValue));
		const tagKeyNumeric = this.keyOf(variants[0].getProperty(tagKey)!).numericKey;
		return {
			kind: "taggedUnion",
			tagKey,
			...(tagKeyNumeric ? { tagKeyNumeric } : {}),
			...(packed ? { packed } : {}),
			variants: builtVariants,
		};
	}
}

/** `field` without the guards in `keys`, which a position around it checks. */
function withoutGuards(field: Field, keys: ReadonlySet<string>): Field {
	if (field.guards === undefined || !field.guards.some((key) => keys.has(key))) {
		return field;
	}
	const guards = field.guards.filter((key) => !keys.has(key));
	return guards.length === 0 ? { ...field, guards: undefined } : { ...field, guards };
}
