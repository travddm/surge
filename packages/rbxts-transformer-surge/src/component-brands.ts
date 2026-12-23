import type ts from "typescript";

import { NUM_BRAND_WIDTHS, getDataTypeBrand, getRotationForm, isRotationForm } from "./detect";
import type { ComponentWidths, Field, NumWidth, Vector2Widths } from "./field";
import { DEFAULT_COMPONENT_WIDTH, ROTATION_FORMS } from "./field";

// The brands that set how a value's components are stored: `Vector2D`,
// `Vector3D` and `Transform` (Wire format 7 in docs/specs/wire-format.md).

/** Reports a diagnostic on the property whose type the walk is in. */
type Report = (message: string) => void;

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
export function componentWidths(
	brand: string,
	count: 2,
	args: readonly ts.Type[],
	report: Report,
): Vector2Widths | undefined;
export function componentWidths(
	brand: string,
	count: 3,
	args: readonly ts.Type[],
	report: Report,
): ComponentWidths | undefined;
export function componentWidths(
	brand: string,
	count: 2 | 3,
	args: readonly ts.Type[],
	report: Report,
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
			report(
				`"DataType.${brand}"'s component widths must each be one of the "DataType" number widths` +
					`${width === undefined ? "" : `, not "DataType.${width}"`}.`,
			);
			return undefined;
		}
		if (width === "f64") {
			report(
				`"DataType.f64" is not a component width of "DataType.${brand}": a Vector2, a Vector3 and a ` +
					`CFrame hold f32 components, so an f64 one writes 4 bytes more and keeps nothing more -- use ` +
					`"DataType.f32", or leave the width off.`,
			);
			return undefined;
		}
		parsed.push(width as NumWidth);
	}
	return parsed.every((width) => width === DEFAULT_COMPONENT_WIDTH) ? undefined : parsed;
}

/** The forms of a rotation as a diagnostic lists them. */
const FORM_NAMES = ROTATION_FORMS.map((form) => `"DataType.${form}"`).join(", ");

/**
 * `DataType.Transform<X, Y, Z, R>` sets the widths of a `CFrame`'s position
 * and the form of its rotation. The first argument that is a form ends the
 * widths, so `Transform<i16, Quantized>` records `[i16, Quantized, never,
 * never]`, and anything but that `never` after the form is reported. The
 * default form is recorded as no form, as the default widths are recorded as
 * no widths.
 *
 * Inside `Packed<T>` the form sets how a rotation that is not axis-aligned
 * is written, and the widths have nothing to set: that `CFrame` goes through
 * a runtime function, whose header decides whether a position is written at
 * all and which writes it at one layout when it is. A width other than the
 * default is reported there rather than silently dropped.
 */
export function transformField(
	typescript: typeof ts,
	checker: ts.TypeChecker,
	args: readonly ts.Type[],
	packed: boolean,
	report: Report,
): Field {
	const formIndex = args.findIndex((argument) => isRotationForm(checker, argument));
	const form = formIndex === -1 ? undefined : getRotationForm(checker, args[formIndex]);
	const rotation = form === undefined || form === "Matrix" ? {} : { rotation: form };
	if (form === undefined) {
		report(
			`"DataType.Transform"'s last argument must be one form of the rotation -- ${FORM_NAMES} -- or be ` +
				`left off for "DataType.Matrix".`,
		);
	}
	const after = formIndex === -1 ? [] : args.slice(formIndex + 1);
	if (after.some((argument) => (argument.flags & typescript.TypeFlags.Never) === 0)) {
		report(
			`"DataType.Transform"'s arguments end at the form of the rotation -- the position's widths come before ` +
				`it, and there is one form, as in "DataType.Transform<DataType.i16, DataType.${form ?? "AxisAngle"}>".`,
		);
	}
	const position = componentWidths(
		"Transform",
		3,
		formIndex === -1 ? args.slice(0, 3) : args.slice(0, formIndex),
		report,
	);
	if (packed) {
		if (position !== undefined) {
			report(
				`"DataType.Transform"'s widths have nothing to set on a CFrame inside "DataType.Packed" -- the ` +
					`packed form writes the position through a runtime function, at a layout of its own, and only ` +
					`when its header does not already give it. Leave the widths off; the rotation's form applies there.`,
			);
		}
		return { kind: "cframe", packed: true, ...rotation };
	}
	return { kind: "cframe", ...(position === undefined ? {} : { position }), ...rotation };
}

/**
 * Reports a type that is a form of `Transform`'s rotation, or carries one, as
 * a value's type. Walked as the object it is, it would write the value as no
 * bytes at all.
 */
export function reportRotationForm(checker: ts.TypeChecker, type: ts.Type, report: Report): void {
	const form = getRotationForm(checker, type);
	report(
		`${form === undefined ? `"${checker.typeToString(type)}"` : `"DataType.${form}"`} is a form of a CFrame's ` +
			`rotation, not the type of a value -- give it to "DataType.Transform" as its last argument, as in ` +
			`"DataType.Transform<DataType.${form ?? "AxisAngle"}>".`,
	);
}
