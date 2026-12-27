const fs = require("fs"),
	path = require("path");
const root = process.argv[2];
for (const s of process.argv.slice(3)) {
	const src = fs.readFileSync(path.join(root, s + ".ts"), "utf8");
	const body = src
		.slice(src.indexOf("export interface Shape"), src.indexOf("export const codec"))
		.replace(/DataType\.u8/g, "number");
	fs.writeFileSync(
		path.join(root, "ctl_" + s + ".ts"),
		`//!native\n//!optimize 2\nimport { createBinarySerializer } from "@rbxts/flamework-binary-serializer";\nimport createSerializer from "@rbxts/serio";\n\n${body}export const fbs = createBinarySerializer<Shape>();\nexport const serio = createSerializer<Shape>();\n`,
	);
}
