// Adds the temporary benchmark rows to a clone: node rows.cjs <clone>
const fs = require("fs"),
	path = require("path");
const T = path.join(process.argv[2], "packages/surge/tests/src/bench");
const D = path.join(T, "codecs/auto-packing");
fs.mkdirSync(D, { recursive: true });
const NS = { Surge: "DataType", Fbs: "Fbs", Serio: "Serio" };
const shapes = {
	TagOne: (n) => `{ name: string; primary: Toggle${n}; secondary: Toggle${n}; tertiary: Toggle${n} }`,
	TagList: (n) => `{ devices: Array<{ id: ${NS[n]}.u16; name: string; state: Toggle${n} }> }`,
	FlagNest: (n) =>
		`{ audio: { muted: boolean; spatial: boolean; volume: ${NS[n]}.u8 }; flags: { alive: boolean; ready: boolean }; id: ${NS[n]}.u16; view: { fov: ${NS[n]}.u8; hud: boolean; map: boolean } }`,
	FlagList: (n) => `{ units: Array<{ alive: boolean; health: ${NS[n]}.u8; id: ${NS[n]}.u16; visible: boolean }> }`,
	TagSmall: (n) => `{ items: Array<{ id: ${NS[n]}.u16; state: Toggle${n} }> }`,
	TagWide: (n) =>
		`{ items: Array<{ at: Vector3; body: string; id: ${NS[n]}.u32; state: Toggle${n}; title: string }> }`,
	TagText: (n) =>
		`{ log: Array<{ at: ${NS[n]}.f64; entry: { kind: "text"; text: string } | { kind: "code"; code: ${NS[n]}.u16 } }> }`,
	TagSame: (n) =>
		`{ items: Array<{ id: ${NS[n]}.u16; step: { by: "x"; n: ${NS[n]}.u8 } | { by: "y"; m: ${NS[n]}.u8 } }> }`,
	TagDeep: (n) =>
		`{ author: string; first: Toggle${n}; meta: { note: string; second: Toggle${n}; rank: ${NS[n]}.u8 }; title: string }`,
	VariantFlags: (n) =>
		`{ events: Array<{ kind: "hit"; crit: boolean; by: ${NS[n]}.u16; at: Vector3 } | { kind: "move"; run: boolean; to: Vector3 } | { kind: "say"; team: boolean; text: string }> }`,
};
let s = `import type { DataType as Fbs } from "@rbxts/flamework-binary-serializer";
import type * as Serio from "@rbxts/serio";
import type { DataType } from "@rbxts/surge";
`;
for (const n of Object.keys(NS)) {
	s += `export type Toggle${n} = { mode: "off" } | { mode: "on"; level: ${NS[n]}.u8; rate: ${NS[n]}.f32 };\n`;
	for (const k in shapes) s += `export interface ${k}${n} ${shapes[k](n)}\n`;
}
fs.writeFileSync(path.join(D, "shapes.ts"), s);
const values = {
	TagOne: '{ name: "device", primary: { mode: "on", level: 3, rate: 0.5 }, secondary: { mode: "off" }, tertiary: { mode: "on", level: 9, rate: 2 } }',
	TagList:
		'{ devices: range(32).map((i) => ({ id: i, name: `device${i}`, state: i % 2 === 0 ? { mode: "off" as const } : { mode: "on" as const, level: i, rate: i / 2 } })) }',
	FlagNest:
		"{ audio: { muted: true, spatial: false, volume: 80 }, flags: { alive: true, ready: true }, id: 512, view: { fov: 70, hud: true, map: false } }",
	FlagList: "{ units: range(64).map((i) => ({ alive: i % 3 !== 0, health: i, id: i * 7, visible: i % 2 === 0 })) }",
	TagSmall:
		'{ items: range(64).map((i) => ({ id: i, state: i % 2 === 0 ? { mode: "off" as const } : { mode: "on" as const, level: i, rate: i / 2 } })) }',
	TagWide:
		'{ items: range(32).map((i) => ({ at: new Vector3(i, 2, 3), body: string.rep("b", 200), id: i, state: i % 2 === 0 ? { mode: "off" as const } : { mode: "on" as const, level: i, rate: i / 2 }, title: string.rep("t", 40) })) }',
	TagText:
		'{ log: range(32).map((i) => ({ at: i, entry: i % 2 === 0 ? { kind: "text" as const, text: `entry number ${i}` } : { kind: "code" as const, code: i } })) }',
	TagSame:
		'{ items: range(64).map((i) => ({ id: i, step: i % 2 === 0 ? { by: "x" as const, n: i } : { by: "y" as const, m: i } })) }',
	TagDeep:
		'{ author: "somebody", first: { mode: "on", level: 3, rate: 0.5 }, meta: { note: "a note", second: { mode: "off" }, rank: 4 }, title: "a longer title here" }',
	VariantFlags:
		'{ events: range(32).map((i) => i % 4 === 0 ? { kind: "say" as const, team: i % 8 === 0, text: `hello ${i}` } : i % 2 === 0 ? { kind: "hit" as const, crit: i % 8 === 2, by: i, at: new Vector3(i, 2, 3) } : { kind: "move" as const, run: i % 3 === 0, to: new Vector3(i, 5, 6) }) }',
};
const names = {
	TagOne: "tag one",
	TagList: "tag list",
	FlagNest: "flag nest",
	FlagList: "flag list",
	VariantFlags: "variant flags",
	TagSmall: "tag small",
	TagWide: "tag wide",
	TagText: "tag text",
	TagDeep: "tag deep",
	TagSame: "tag same",
};
const head = "//!native\n//!optimize 2\n";
let imp = "",
	body = "";
for (const k in shapes) {
	const f = k.toLowerCase();
	for (const p of [true, false]) {
		const q = p ? "packed" : "plain";
		const w = (ns, t) => (p ? `${ns}.Packed<${t}>` : t);
		fs.writeFileSync(
			path.join(D, `${f}-surge-${q}.ts`),
			head +
				`${p ? 'import type { DataType } from "@rbxts/surge";\n' : ""}import { createCodec } from "@rbxts/surge";\nimport type { ${k}Surge } from "./shapes";\nexport const codec = createCodec<${w("DataType", k + "Surge")}>();\n`,
		);
		fs.writeFileSync(
			path.join(D, `${f}-fbs-${q}.ts`),
			head +
				`${p ? 'import type { DataType as Fbs } from "@rbxts/flamework-binary-serializer";\n' : ""}import { createBinarySerializer } from "@rbxts/flamework-binary-serializer";\nimport type { ${k}Fbs } from "./shapes";\nexport const codec = createBinarySerializer<${w("Fbs", k + "Fbs")}>();\n`,
		);
		fs.writeFileSync(
			path.join(D, `${f}-serio-${q}.ts`),
			head +
				`${p ? 'import type * as Serio from "@rbxts/serio";\n' : ""}import createSerializer from "@rbxts/serio";\nimport type { ${k}Serio } from "./shapes";\nexport const codec = createSerializer<${w("Serio", k + "Serio")}>();\n`,
		);
		for (const l of ["surge", "fbs", "serio"])
			imp += `import { codec as ${f}_${l}_${q} } from "../codecs/auto-packing/${f}-${l}-${q}";\n`;
		body += `	{
		name: "${names[k]} (${q})",
		note: "temporary",
		entries: [
			defineEntry<${w("DataType", k + "Surge")}>("surge", ${f}Value, surgeAdapter(${f}_surge_${q})),
			defineEntry<${w("Fbs", k + "Fbs")}>("fbs", ${f}Value, fbsAdapter(${f}_fbs_${q})),
${!k.startsWith("Flag") ? "" : `			defineEntry<${w("Serio", k + "Serio")}>("serio", ${f}Value, serioAdapter(${f}_serio_${q})),`}
		],
	},
`;
	}
}
let vals =
	"const range = (count: number): number[] => {\n	const out = new Array<number>();\n	for (const i of $range(0, count - 1)) {\n		out.push(i);\n	}\n	return out;\n};\n";
for (const k in values) vals += `const ${k.toLowerCase()}Value: ${k}Surge = ${values[k]};\n`;
fs.writeFileSync(
	path.join(T, "fixtures/auto-packing.ts"),
	head +
		`import type { DataType as Fbs } from "@rbxts/flamework-binary-serializer";
import type * as Serio from "@rbxts/serio";
import type { DataType } from "@rbxts/surge";
import type { Fixture } from "../adapter";
import { defineEntry } from "../adapter";
import { fbsAdapter } from "../adapters/fbs";
import { serioAdapter } from "../adapters/serio";
import { surgeAdapter } from "../adapters/surge";
${imp}import type { ${Object.keys(shapes)
			.flatMap((k) => Object.keys(NS).map((n) => k + n))
			.join(", ")} } from "../codecs/auto-packing/shapes";
${vals}
export const autoPacking: ReadonlyArray<Fixture> = [
${body}];
`,
);
const c = path.join(T, "catalog.ts");
let cs = fs.readFileSync(c, "utf8");
if (!cs.includes("autoPacking")) {
	cs = cs
		.replace(
			"import { blinkBooleans",
			'import { autoPacking } from "./fixtures/auto-packing";\nimport { blinkBooleans',
		)
		.replace("	blinkEntities,\n];", "	blinkEntities,\n	...autoPacking,\n];");
	fs.writeFileSync(c, cs);
}
