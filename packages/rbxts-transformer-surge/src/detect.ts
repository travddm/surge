import * as fs from "fs";
import * as path from "path";

import type ts from "typescript";

import type { RotationForm } from "./field";
import { ROTATION_FORMS } from "./field";

const FACTORY_NAMES = new Set(["createCodec", "createSerializer", "createDeserializer", "createCursorCodec"]);
export type FactoryName = "createCodec" | "createSerializer" | "createDeserializer" | "createCursorCodec";

const packageNameCache = new Map<string, string | undefined>();

/**
 * Walks up from `filePath` to the nearest `package.json` and returns its
 * `name`. Deliberately *not* a check against a `node_modules/@rbxts/surge/`
 * path pattern: `@rbxts/surge` and `rbxts-transformer-surge` ship as two
 * separate packages (see docs/architecture.md), and a consumer's `tests/`-style
 * project installs `@rbxts/surge` as a plain `file:`/`github:` dependency,
 * so `ts.Symbol.declarations[0]`'s source file is wherever npm actually
 * placed it -- always somewhere under a `node_modules/@rbxts/surge/`
 * directory in practice, but reading the nearest package.json's declared
 * `name` is the identity check that holds regardless of exactly how deep
 * under `node_modules` that turns out to be.
 */
function nearestPackageName(filePath: string): string | undefined {
	let dir = path.dirname(filePath);
	for (;;) {
		if (packageNameCache.has(dir)) {
			return packageNameCache.get(dir);
		}
		const pkgJsonPath = path.join(dir, "package.json");
		if (fs.existsSync(pkgJsonPath)) {
			try {
				const name = (JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { name?: string }).name;
				packageNameCache.set(dir, name);
				return name;
			} catch {
				packageNameCache.set(dir, undefined);
				return undefined;
			}
		}
		const parent = path.dirname(dir);
		if (parent === dir) {
			return undefined;
		}
		dir = parent;
	}
}

function isFromPackage(declarations: ts.Declaration[] | undefined, packageName: string): boolean {
	const decl = declarations?.[0];
	return decl !== undefined && nearestPackageName(decl.getSourceFile().fileName) === packageName;
}

function isFromSurgePackage(declarations: ts.Declaration[] | undefined): boolean {
	return isFromPackage(declarations, "@rbxts/surge");
}

/**
 * Whether `property` is the marker `DataType.Guarded` leaves on a type, which
 * names guards and is no property of the value.
 */
export function isGuardMarker(property: ts.Symbol): boolean {
	return property.name === "_surge_guarded" && isFromSurgePackage(property.declarations);
}

/**
 * `@rbxts/types` brands every Roblox class and datatype interface with its
 * own uniquely named `_nominal_<TypeName>: unique symbol` property --
 * `Instance` and each of its subclasses, plus `Vector2`, `BrickColor`,
 * `CFrame`, and every other datatype (confirmed via `grep -n "_nominal_"` in
 * the package's own `.d.ts` files; see Transformer 4.1 in
 * docs/specs/transformer.md). Checking property shape plus
 * declaration origin, rather than a fixed name list, covers all of them
 * uniformly and can't be triggered by an unrelated user type that happens to
 * declare its own `_nominal_*`-named property.
 */
export function isRobloxNominalType(type: ts.Type): boolean {
	return type
		.getProperties()
		.some((p) => p.name.startsWith("_nominal_") && isFromPackage(p.declarations, "@rbxts/types"));
}

export function isFromTypesPackage(declarations: ts.Declaration[] | undefined): boolean {
	return isFromPackage(declarations, "@rbxts/types");
}

/**
 * Whether a `Map`, `ReadonlyMap`, `Set` or `ReadonlySet` is the built-in one:
 * declared by `@rbxts/compiler-types` in a roblox-ts project, or by
 * TypeScript's own lib in a program compiled without it. Only the first occurs
 * in a real build; the second is what this package's own tests compile
 * against unless they ask for the Roblox types. A user type of the same name
 * is neither.
 */
export function isBuiltinCollection(declarations: ts.Declaration[] | undefined): boolean {
	return isFromPackage(declarations, "@rbxts/compiler-types") || isFromPackage(declarations, "typescript");
}

/** Whether `type` is the built-in `Map` or `ReadonlyMap`, not a user type of either name. */
export function isMapType(type: ts.Type): boolean {
	const symbol = type.symbol;
	return (symbol?.name === "Map" || symbol?.name === "ReadonlyMap") && isBuiltinCollection(symbol.declarations);
}

/** Whether `type` is the built-in `Set` or `ReadonlySet`, not a user type of either name. */
export function isSetType(type: ts.Type): boolean {
	const symbol = type.symbol;
	return (symbol?.name === "Set" || symbol?.name === "ReadonlySet") && isBuiltinCollection(symbol.declarations);
}

/**
 * Resolves a call expression's callee to its canonical declaration --
 * following `checker.getAliasedSymbol` through any re-export/import alias --
 * and returns which `@rbxts/surge` factory it identifies, if any.
 * Detection by declaration identity, not by matching the name
 * "createSerializer" as text: confirmed via a spike
 * (docs/research/compile-time-specialization.md) that a
 * re-exported/aliased import still resolves correctly, while an unrelated
 * same-named local declaration does not.
 */
export function resolveFactoryName(
	typescript: typeof ts,
	checker: ts.TypeChecker,
	expression: ts.Expression,
): FactoryName | undefined {
	let symbol = checker.getSymbolAtLocation(expression);
	if (!symbol) {
		return undefined;
	}
	while ((symbol.flags & typescript.SymbolFlags.Alias) !== 0) {
		symbol = checker.getAliasedSymbol(symbol);
	}
	if (!FACTORY_NAMES.has(symbol.name) || !isFromSurgePackage(symbol.declarations)) {
		return undefined;
	}
	return symbol.name as FactoryName;
}

/**
 * Whether the `Serialized<T>` `@rbxts/surge` declares for this call site is
 * a table with a `blobs` array rather than the buffer alone, resolved for the
 * call's type argument (Runtime API 3.6 in docs/specs/runtime-api.md). It is
 * read from what `serialize` returns, or, for
 * `createDeserializer`, from what `deserialize` takes. The package's type
 * decides the shape, because the caller's code is checked against it. A type
 * with no `blobs` property, such as a `buffer`, has no array. Under
 * `readChecks`, `deserialize` also takes `unknown`, in a second call
 * signature; the first still takes `Serialized<T>` (Runtime API 3.14).
 */
export function declaredSerializedCarriesBlobs(
	typescript: typeof ts,
	checker: ts.TypeChecker,
	node: ts.CallExpression,
	factoryName: FactoryName,
): boolean {
	const returned = checker.getTypeAtLocation(node);
	let serialized: ts.Type | undefined;
	if (factoryName === "createDeserializer") {
		const input = returned.getCallSignatures()[0]?.getParameters()[0];
		serialized = input && checker.getTypeOfSymbolAtLocation(input, node);
	} else {
		const serializeSymbol = factoryName === "createCodec" ? returned.getProperty("serialize") : undefined;
		const serialize = serializeSymbol ? checker.getTypeOfSymbolAtLocation(serializeSymbol, node) : returned;
		serialized = serialize.getCallSignatures()[0]?.getReturnType();
	}
	const blobs = serialized?.getProperty("blobs");
	if (!blobs) {
		return false;
	}
	const blobsType = checker.getNonNullableType(checker.getTypeOfSymbolAtLocation(blobs, node));
	return (blobsType.flags & typescript.TypeFlags.Never) === 0;
}

/**
 * If `type` is a reference to one of `@rbxts/surge`'s branded
 * `DataType.*` type aliases (see data-type.ts in @rbxts/surge), returns
 * its bare name (`"f32"`, `"Packed"`, ...). Detected via `type.aliasSymbol`
 * rather than structurally matching the brand's intersection shape, which is
 * both simpler and can't be confused with a user-defined lookalike type
 * outside the package.
 */
export function getDataTypeBrand(type: ts.Type): string | undefined {
	const aliasSymbol = (type as ts.Type & { aliasSymbol?: ts.Symbol }).aliasSymbol;
	if (aliasSymbol && isFromSurgePackage(aliasSymbol.declarations)) {
		return aliasSymbol.name;
	}
	return widthFromBrandProperty(type);
}

/** The number widths `DataType` brands, each `number & { _surge_<width>?: never }` in data-type.ts. */
export const NUM_BRAND_WIDTHS: ReadonlySet<string> = new Set([
	"f32",
	"f64",
	"u8",
	"u16",
	"u24",
	"u32",
	"i8",
	"i16",
	"i24",
	"i32",
]);

/**
 * A width brand that has lost its alias still carries its brand property. An
 * index signature's key type is one: in `Record<DataType.u8, V>` the key is
 * the bare intersection, with no `aliasSymbol` to find.
 */
function widthFromBrandProperty(type: ts.Type): string | undefined {
	if (!type.isIntersection()) {
		return undefined;
	}
	for (const width of NUM_BRAND_WIDTHS) {
		const property = type.getProperty(`_surge_${width}`);
		if (property && isFromSurgePackage(property.declarations)) {
			return width;
		}
	}
	return undefined;
}

/**
 * The `DataType.*` brands that take type arguments, and the property each one
 * records them in. The property holds every argument, so a re-alias -- which
 * carries its own `aliasSymbol` and not the brand's -- is still resolvable
 * from the type's shape.
 */
const PARAMETERIZED_BRANDS = [
	{ name: "Packed", property: "_surge_packed" },
	{ name: "Length", property: "_surge_length" },
	{ name: "Exact", property: "_surge_exact" },
	{ name: "Vector2D", property: "_surge_vector2d" },
	{ name: "Vector3D", property: "_surge_vector3d" },
	{ name: "Transform", property: "_surge_transform" },
	{ name: "Range", property: "_surge_range" },
] as const;

type ParameterizedBrand = (typeof PARAMETERIZED_BRANDS)[number];

export interface SurgeBrand {
	readonly name: string;
	readonly args: readonly ts.Type[];
}

/** One application of a parameterized brand, with the type arguments it recorded. */
interface BrandRecord {
	readonly brand: ParameterizedBrand;
	readonly args: readonly ts.Type[];
}

/**
 * Every application of a parameterized brand that `type` carries, of any
 * brand. Each records its arguments in its brand's property, so a brand
 * applied twice carries the property twice, and the two intersect:
 * `[A] & [B]`. A property not declared by surge records nothing.
 */
function brandRecords(checker: ts.TypeChecker, type: ts.Type): BrandRecord[] {
	return PARAMETERIZED_BRANDS.flatMap((brand) => {
		const brandProperty = type.getProperty(brand.property);
		if (!brandProperty || !isFromSurgePackage(brandProperty.declarations)) {
			return [];
		}
		const brandType = checker.getNonNullableType(checker.getTypeOfSymbol(brandProperty));
		return (brandType.isIntersection() ? brandType.types : [brandType])
			.filter((record) => checker.isTupleType(record))
			.map((record) => ({ brand, args: checker.getTypeArguments(record as ts.TypeReference) }));
	});
}

/**
 * One application of `DataType.Guarded<T, K>`: the key `K`, or `undefined`
 * where `K` is not one string literal, and the `T` it guards.
 */
export interface GuardRecord {
	readonly key: string | undefined;
	readonly value: ts.Type;
}

/**
 * Every application of `DataType.Guarded` that `type` carries, innermost
 * first. Each maps its key to its value in `_surge_guarded`, so two
 * applications intersect into one marker of both keys, in the order they were
 * applied, and a re-alias still carries them. The marker of one application
 * has one property where `K` is one string literal, several where it is a
 * union, and an index signature where it is `string` or a template literal
 * type; the last two record no key. The marker of a union is read where
 * every member carries it, as `DataType.Guarded<boolean, K>` does, and so is
 * not read on `T | undefined`, which leaves it on `T`, nor on a union whose
 * members carry different markers.
 */
export function guardRecords(checker: ts.TypeChecker, type: ts.Type): GuardRecord[] {
	const marker = checker.getPropertyOfType(type, "_surge_guarded");
	if (!marker || !isFromSurgePackage(marker.declarations)) {
		return [];
	}
	const markerType = checker.getNonNullableType(checker.getTypeOfSymbol(marker));
	// The members of a union that carry different markers, as
	// `Guarded<string, "s"> | Guarded<number, "n">` do, guard each member on
	// its own, so the union itself carries none.
	if (markerType.isUnion()) {
		return [];
	}
	return (markerType.isIntersection() ? markerType.types : [markerType]).map((application) => {
		const keys = checker.getPropertiesOfType(application);
		const value =
			keys.length > 0
				? checker.getTypeOfSymbol(keys[0])
				: (checker.getIndexInfosOfType(application)[0]?.type ?? application);
		const single = keys.length === 1 && checker.getIndexInfosOfType(application).length === 0;
		return { key: single ? keys[0].name : undefined, value };
	});
}

/**
 * The outermost `DataType.*` brand on `type`, with its type arguments
 * (`Packed<T>` gives `[T]`, `Length<T, L>` gives `[T, L]`,
 * `Exact<T, N>` gives `[T, N]`, `Vector2D<X, Y>` gives `[X, Y]`,
 * `Vector3D<X, Y, Z>` gives `[X, Y, Z]`, `Transform<X, Y, Z, R>` gives
 * `[X, Y, Z, R]`, `Range<Min, Max, W>` gives `[Min, Max, W]`, and a width brand gives none).
 *
 * Alias identity is tried first, and for every brand rather than one brand at
 * a time, because a composition flattens into an intersection carrying both
 * brand properties: `Length<Packed<T>, u16>` has `_surge_packed` just as much
 * as `_surge_length`, so a property check would answer "Packed" and the
 * length would be dropped with no error.
 *
 * A re-alias (`type Ids = DataType.Length<string[], u16>`) has no brand alias
 * left, so the brand properties are all there is, with one record per
 * application ({@link brandRecords}). The outer application recorded the
 * whole inner type, so its inner type carries every other record, of any
 * brand, while each inner one recorded its arguments before the brands
 * outside it were applied. Counting records rather than testing for a
 * property keeps a chain that repeats a brand, as in a re-aliased
 * `Exact<Length<Exact<T[], 2>, u8>, 3>`, from resolving to an inner brand. A
 * brand that fixes its own value type records configuration instead of a
 * type and so is never the outer one: `Vector2D`, `Vector3D`, `Transform`
 * and `Range` cannot wrap anything.
 * Where no record carries all the others, as in `Vector3D<i16> & Vector3D<u8>`,
 * no brand is outermost and none applies.
 *
 * A width brand's property is read only where no parameterized brand is
 * present: a width brand wraps nothing, so in `Packed<DataType.u8>` it is the
 * inner brand.
 */
export function getSurgeBrand(checker: ts.TypeChecker, type: ts.Type): SurgeBrand | undefined {
	const aliasSymbol = (type as ts.Type & { aliasSymbol?: ts.Symbol }).aliasSymbol;
	if (aliasSymbol && isFromSurgePackage(aliasSymbol.declarations)) {
		const withArgs = type as ts.Type & { aliasTypeArguments?: readonly ts.Type[] };
		return { name: aliasSymbol.name, args: withArgs.aliasTypeArguments ?? [] };
	}

	const records = brandRecords(checker, type);
	if (records.length === 0) {
		const width = widthFromBrandProperty(type);
		return width === undefined ? undefined : { name: width, args: [] };
	}
	const outermost =
		records.length === 1
			? records[0]
			: records.find(
					({ args }) => args[0] !== undefined && brandRecords(checker, args[0]).length === records.length - 1,
				);
	return outermost && { name: outermost.brand.name, args: outermost.args };
}

/**
 * Whether `property` is a marker a `DataType` brand leaves on a type, which
 * records the brand and is no property of the value.
 */
export function isBrandMarker(property: ts.Symbol): boolean {
	return property.name.startsWith("_surge_") && isFromSurgePackage(property.declarations);
}

/**
 * The marker a form of `Transform`'s rotation is declared with, or
 * `undefined` where `type` is no form. Unlike a width brand, each form is a
 * plain object type with this one property, so a union of forms has it too.
 */
function rotationMarker(checker: ts.TypeChecker, type: ts.Type): ts.Symbol | undefined {
	const marker = checker.getPropertyOfType(type, "_surge_rotation");
	return marker && isFromSurgePackage(marker.declarations) ? marker : undefined;
}

/** Whether `type` is one of the forms of `Transform`'s rotation, a union of them, or either with more added. */
export function isRotationForm(checker: ts.TypeChecker, type: ts.Type): boolean {
	return rotationMarker(checker, type) !== undefined;
}

/**
 * Which form of `Transform`'s rotation `type` is, from the string literal its
 * marker holds, or `undefined` where it is no form or a union of several.
 */
export function getRotationForm(checker: ts.TypeChecker, type: ts.Type): RotationForm | undefined {
	const marker = rotationMarker(checker, type);
	const literal = marker && checker.getTypeOfSymbol(marker);
	return literal?.isStringLiteral() ? ROTATION_FORMS.find((form) => form === literal.value) : undefined;
}

/** The brands whose first type argument is the type they wrap. */
export const WRAPPING_BRANDS: ReadonlySet<string> = new Set(["Packed", "Length", "Exact"]);

/**
 * The type `brand` is applied over, which is all the brand encodes: the type
 * `Packed`, `Length` and `Exact` wrap, or, for a brand that
 * fixes its value type, that type as data-type.ts intersects it with the
 * brand's marker (`number` for a width brand or `Range`, `Vector3` for
 * `Vector3D`). `undefined` where `type` carries no marker of `brand`, as
 * `DataType.Width` does not.
 */
export function getBrandBase(
	typescript: typeof ts,
	checker: ts.TypeChecker,
	type: ts.Type,
	brand: SurgeBrand,
): ts.Type | undefined {
	if (WRAPPING_BRANDS.has(brand.name)) {
		return brand.args[0];
	}
	const markerName =
		PARAMETERIZED_BRANDS.find((parameterized) => parameterized.name === brand.name)?.property ??
		(NUM_BRAND_WIDTHS.has(brand.name) ? `_surge_${brand.name}` : undefined);
	const declaration = markerName === undefined ? undefined : type.getProperty(markerName)?.declarations?.[0];
	const literal = declaration?.parent;
	const intersection = literal?.parent;
	if (literal === undefined || intersection === undefined || !typescript.isIntersectionTypeNode(intersection)) {
		return undefined;
	}
	const base = intersection.types.find((member) => member !== literal);
	return base && checker.getTypeFromTypeNode(base);
}
