import type ts from "typescript";

import { isBrandMarker, isMapType, isSetType } from "./detect";

/**
 * How far {@link BrandComparison.holds} compares a mapped type with a brand's
 * base: this many pairs inside one another, and this many in all that have
 * not failed. Past either, a type is taken to hold its base, and is walked
 * as the brand. A mapped type over a recursive base can give a new type at
 * every level, and has no last pair to reach.
 */
const MAX_COMPARISON_DEPTH = 100;
const MAX_COMPARED_PAIRS = 1000;

/**
 * Compares a mapped type over a brand with the brand's base (Transformer
 * 4.20). One instance serves one walk: the pairs it has compared are kept
 * and reused for the rest of it.
 */
export class BrandComparison {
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

	public constructor(
		private readonly typescript: typeof ts,
		private readonly checker: ts.TypeChecker,
	) {}

	/**
	 * Whether `type`, which carries the brand property of a brand applied
	 * over `base` (`getBrandBase`), holds values that are not `base`'s, as a
	 * mapped type over the brand gives while it keeps the brand property:
	 * `Partial` makes a property optional, `Omit` leaves one out, and a
	 * mapped type of its own may change a property's type. A mapped type
	 * keeps the declarations of the properties it maps, so only the types
	 * can tell ({@link holds}).
	 */
	public reshapesBrand(type: ts.Type, base: ts.Type): boolean {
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
	public remapsMethod(type: ts.Type, base: ts.Type): boolean {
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
			(part) => isMapType(part) || isSetType(part),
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
}
