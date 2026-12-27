//!native
//!optimize 2
import type { DataType as Fbs } from "@rbxts/flamework-binary-serializer";
import type * as Serio from "@rbxts/serio";
import type { DataType } from "@rbxts/surge";

import { Rng } from "../../support";
import type { Fixture } from "../adapter";
import { defineEntry } from "../adapter";
import { baselineAdapter } from "../adapters/baseline";
import { blinkAdapter } from "../adapters/blink";
import { fbsAdapter } from "../adapters/fbs";
import { flamework2Adapter } from "../adapters/flamework2";
import { serioAdapter } from "../adapters/serio";
import { surgeAdapter } from "../adapters/surge";
import { cursorAdapter } from "../adapters/surge-cursor";
import { zapAdapter } from "../adapters/zap";
import { transforms as baselineCodec } from "../baseline/codecs";
import { Transforms as blinkCodec } from "../blink/server";
import { fbsSerializer } from "../codecs/cframes/fbs";
import { fbsPackedSerializer } from "../codecs/cframes/fbs-packed";
import { flamework2Serializer } from "../codecs/cframes/flamework2";
import { serioSerializer } from "../codecs/cframes/serio";
import { serioPackedSerializer } from "../codecs/cframes/serio-packed";
import type { AxisAngleTransforms, QuantizedTransforms, Transforms } from "../codecs/cframes/shapes";
import { serializer } from "../codecs/cframes/surge";
import { axisAngleSerializer } from "../codecs/cframes/surge-axis-angle";
import { checkedAxisAngleSerializer } from "../codecs/cframes/surge-axis-angle-checked";
import { cursorAxisAngleSerializer } from "../codecs/cframes/surge-axis-angle-cursor";
import { checkedSerializer } from "../codecs/cframes/surge-checked";
import { cursorSerializer } from "../codecs/cframes/surge-cursor";
import { packedSerializer } from "../codecs/cframes/surge-packed";
import { checkedPackedSerializer } from "../codecs/cframes/surge-packed-checked";
import { cursorPackedSerializer } from "../codecs/cframes/surge-packed-cursor";
import { quantizedSerializer } from "../codecs/cframes/surge-quantized";
import { checkedQuantizedSerializer } from "../codecs/cframes/surge-quantized-checked";
import { cursorQuantizedSerializer } from "../codecs/cframes/surge-quantized-cursor";

const COUNT = 50;

const rng = new Rng(5419);

const AXES = [
	new Vector3(1, 0, 0),
	new Vector3(-1, 0, 0),
	new Vector3(0, 1, 0),
	new Vector3(0, -1, 0),
	new Vector3(0, 0, 1),
	new Vector3(0, 0, -1),
];

/**
 * One of the 24 rotations the packed header carries on its own, built from
 * unit axes rather than from `CFrame.Angles`: a product of quarter turns
 * leaves components of about 4e-8 where the exact rotation has 0, which would
 * make the round trip inexact for a reason that has nothing to do with the
 * encoding.
 */
function alignedRotation(position: Vector3): CFrame {
	const right = rng.pick(AXES);
	const up = rng.pick(AXES.filter((axis) => axis.Dot(right) === 0));
	return CFrame.fromMatrix(position, right, up);
}

const aligned = new Array<CFrame>();
const arbitrary = new Array<CFrame>();
for (const _ of $range(1, COUNT)) {
	const position = new Vector3(rng.f32(), rng.f32(), rng.f32());
	aligned.push(alignedRotation(position));
	arbitrary.push(CFrame.Angles(rng.next(), rng.next(), rng.next()).add(position));
}

export const cframeArray: Fixture = {
	name: "CFrame array",
	note: `${COUNT} arbitrary rotations, unpacked: position plus rotation matrix`,
	entries: [
		defineEntry<Transforms>("surge", { list: arbitrary }, surgeAdapter(serializer)),
		defineEntry<Transforms>("surge (cursor)", { list: arbitrary }, cursorAdapter(cursorSerializer)),
		defineEntry<Transforms>("surge (readChecks)", { list: arbitrary }, surgeAdapter(checkedSerializer)),
		defineEntry<Transforms>("fbs", { list: arbitrary }, fbsAdapter(fbsSerializer)),
		defineEntry<Transforms>("serio", { list: arbitrary }, serioAdapter(serioSerializer)),
		defineEntry<Transforms>("flamework2", { list: arbitrary }, flamework2Adapter(flamework2Serializer)),
		defineEntry("blink", { list: arbitrary }, blinkAdapter(blinkCodec)),
		defineEntry(
			"zap",
			{ list: arbitrary },
			zapAdapter((zap) => zap.Frames),
		),
		defineEntry("baseline", { list: arbitrary }, baselineAdapter(baselineCodec)),
	],
};

export const cframeArrayPackedAligned: Fixture = {
	name: "CFrame array (packed, axis-aligned)",
	note: `${COUNT} axis-aligned rotations in \`Packed<T>\`: header byte plus position`,
	entries: [
		defineEntry<DataType.Packed<Transforms>>("surge", { list: aligned }, surgeAdapter(packedSerializer)),
		defineEntry<DataType.Packed<Transforms>>(
			"surge (cursor)",
			{ list: aligned },
			cursorAdapter(cursorPackedSerializer),
		),
		defineEntry<DataType.Packed<Transforms>>(
			"surge (readChecks)",
			{ list: aligned },
			surgeAdapter(checkedPackedSerializer),
		),
		defineEntry<Fbs.Packed<Transforms>>("fbs", { list: aligned }, fbsAdapter(fbsPackedSerializer)),
		defineEntry<Serio.Packed<Transforms>>("serio", { list: aligned }, serioAdapter(serioPackedSerializer)),
	],
};

export const cframeArrayPackedArbitrary: Fixture = {
	name: "CFrame array (packed, arbitrary)",
	note: `${COUNT} arbitrary rotations in \`Packed<T>\`: header byte, position, and rotation matrix`,
	entries: [
		defineEntry<DataType.Packed<Transforms>>("surge", { list: arbitrary }, surgeAdapter(packedSerializer)),
		defineEntry<DataType.Packed<Transforms>>(
			"surge (cursor)",
			{ list: arbitrary },
			cursorAdapter(cursorPackedSerializer),
		),
		defineEntry<DataType.Packed<Transforms>>(
			"surge (readChecks)",
			{ list: arbitrary },
			surgeAdapter(checkedPackedSerializer),
		),
		defineEntry<Fbs.Packed<Transforms>>("fbs", { list: arbitrary }, fbsAdapter(fbsPackedSerializer)),
		defineEntry<Serio.Packed<Transforms>>("serio", { list: arbitrary }, serioAdapter(serioPackedSerializer)),
	],
};

export const cframeArrayAxisAngle: Fixture = {
	name: "CFrame array (axis-angle)",
	note: `${COUNT} arbitrary rotations in \`Transform<AxisAngle>\`: position plus a rotation of three f32`,
	entries: [
		defineEntry<AxisAngleTransforms>("surge", { list: arbitrary }, surgeAdapter(axisAngleSerializer)),
		defineEntry<AxisAngleTransforms>(
			"surge (cursor)",
			{ list: arbitrary },
			cursorAdapter(cursorAxisAngleSerializer),
		),
		defineEntry<AxisAngleTransforms>(
			"surge (readChecks)",
			{ list: arbitrary },
			surgeAdapter(checkedAxisAngleSerializer),
		),
		defineEntry<Transforms>("fbs", { list: arbitrary }, fbsAdapter(fbsSerializer)),
		defineEntry<Transforms>("serio", { list: arbitrary }, serioAdapter(serioSerializer)),
	],
};

export const cframeArrayQuantized: Fixture = {
	name: "CFrame array (quantized)",
	note: `${COUNT} arbitrary rotations in \`Transform<Quantized>\`: position plus a rotation of three i16`,
	entries: [
		defineEntry<QuantizedTransforms>("surge", { list: arbitrary }, surgeAdapter(quantizedSerializer)),
		defineEntry<QuantizedTransforms>(
			"surge (cursor)",
			{ list: arbitrary },
			cursorAdapter(cursorQuantizedSerializer),
		),
		defineEntry<QuantizedTransforms>(
			"surge (readChecks)",
			{ list: arbitrary },
			surgeAdapter(checkedQuantizedSerializer),
		),
		defineEntry<Transforms>("fbs", { list: arbitrary }, fbsAdapter(fbsSerializer)),
		defineEntry<Transforms>("serio", { list: arbitrary }, serioAdapter(serioSerializer)),
	],
};
