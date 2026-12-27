// Writes src/probe/<kind>_<N>.ts: one object of N properties of a kind.
const fs = require("fs"),
	path = require("path");
const root = process.argv[2];
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });
const head =
	'//!native\n//!optimize 2\nimport type { DataType } from "@rbxts/surge";\nimport { createCodec } from "@rbxts/surge";\n\nexport type Used = DataType.u8;\n\n';
const mixed = ["string", "Vector3", "DataType.u8", "boolean", "string | undefined"];
const kinds = {
	num: () => "number",
	str: () => "string",
	vec: () => "Vector3",
	opt: () => "string | undefined",
	arr: () => "Array<DataType.u8>",
	mix: (i) => mixed[i % 5],
	chk: () => "string",
};
const step = (from, to, by) => {
	const o = [];
	for (let n = from; n <= to; n += by) o.push(n);
	return o;
};
const sizes = {
	num: [50, 60, 100, 150, 200, 255, 260, 400, 800],
	str: step(30, 200, 2),
	vec: [30, ...step(60, 260, 5)],
	opt: step(10, 160, 2),
	arr: step(10, 120, 2),
	mix: step(30, 300, 5),
	chk: step(30, 160, 2),
};
let n = 0;
for (const [kind, list] of Object.entries(sizes))
	for (const size of list) {
		const props = Array.from({ length: size }, (_, i) => {
			const t = kinds[kind](i);
			return t.endsWith("| undefined") ? `\tp${i}?: string;` : `\tp${i}: ${t};`;
		}).join("\n");
		const options = kind === "chk" ? "{ readChecks: true, writeChecks: true }" : "";
		fs.writeFileSync(
			path.join(root, `${kind}_${size}.ts`),
			`${head}export interface Shape {\n${props}\n}\nexport const codec = createCodec<Shape>(${options});\n`,
		);
		n++;
	}
console.log("wrote", n);
