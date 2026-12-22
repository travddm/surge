// bundle.cjs <scratch> <out>: writes the place's modules as one flat folder of files luau.exe can require.
const fs = require("fs"),
	path = require("path");
const [, , S, out] = process.argv;
const P = S + "/place";
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
fs.copyFileSync(__dirname + "/env.luau", out + "/env.luau");
fs.copyFileSync(__dirname + "/stub.luau", out + "/stub.luau");
const ids = new Map();
const file = (p) => {
	for (const q of [p + ".luau", p + "/init.luau"]) if (fs.existsSync(q)) return q;
	throw Error("no module " + p);
};
const STUB =
	/adapters\/(fbs|serio|blink|zap)$|codecs\/[^/]+\/(fbs|serio)[^/]*$|bench\/blink\/server$|surge\/out\/cframe$/;
function add(p) {
	if (STUB.test(p)) return "stub";
	const f = file(p);
	if (ids.has(f)) return ids.get(f);
	const id = "m" + ids.size + "_" + path.basename(p).replace(/[^A-Za-z0-9]/g, "_");
	ids.set(f, id);
	let s = fs.readFileSync(f, "utf8");
	const self = f.endsWith("/init.luau") ? path.dirname(f) : p;
	s = s.replace(/local TS = require\(.*\)\r?\n/, "");
	s = s.replace(
		/TS\.import\(script, ((?:game:GetService\("[A-Za-z]+"\)|script(?:\.Parent)*))((?:, "[^"]*")*)\)/g,
		(_, base, rest) => {
			const parts = [...rest.matchAll(/"([^"]*)"/g)].map((m) => m[1]);
			let dir;
			if (base.includes("ServerStorage")) {
				if (parts.shift() !== "SurgeRemeasure8efe17") throw Error(rest);
				dir = P;
			} else if (base.includes("ReplicatedStorage")) {
				parts.shift();
				dir = S + "/build-bmax";
			} else {
				dir = self;
				for (let n = (base.match(/\.Parent/g) || []).length; n > 0; n--) dir = path.posix.dirname(dir);
			}
			return `require("./${add([dir, ...parts].join("/"))}")`;
		},
	);
	if (/\bTS\./.test(s)) throw Error("TS left in " + f);
	s = s.replace(/Vector3\.new\(/g, "vector.create(").replace(/== "Vector3"/g, '== "vector"');
	const used = [
		"Instance",
		"Color3",
		"CFrame",
		"NumberSequence",
		"ColorSequence",
		"NumberSequenceKeypoint",
		"ColorSequenceKeypoint",
		"Enum",
	].filter((n) => new RegExp("\\b" + n + "\\b[.:)]").test(s));
	if (used.length) {
		const m = s.match(/^(--!.*\r?\n)*/)[0];
		s =
			m +
			`local ${used.join(", ")} = ${used.map((n) => `require("./env").${n}`).join(", ")}\n` +
			s.slice(m.length);
	}
	fs.writeFileSync(out + "/" + id + ".luau", s);
	return id;
}
const FIX = [
	"instance-refs",
	"guarded-union",
	"tagged-union",
	"sparse-updates",
	"nested-arrays",
	"sequences",
	"id-set",
	"tuple-rest",
	"large-array",
	"blink-benches",
	"string-heavy",
	"enum-heavy",
	"leaderboard",
];
const load = (id) => `function() return require("./${id}") end`;
let root =
	"{\n\tKNative = " +
	load(add(P + "/bench/KNative")) +
	",\n\tKPlain = " +
	load(add(P + "/bench/KPlain")) +
	",\n\ttrees = {\n";
for (const a of ["ref", "ref2", "fold", "index"])
	root +=
		`\t\t${a} = { bench = { fixtures = {\n` +
		FIX.map((x) => `\t\t\t["${x}"] = ${load(add(`${P}/trees/${a}/bench/fixtures/${x}`))},\n`).join("") +
		"\t\t} } },\n";
root += "\t},\n\twide = {\n";
const shapes = fs.readdirSync(P + "/wide/flat").map((f) => f.replace(".luau", ""));
for (const a of ["blocks", "blocks2", "flat"])
	root +=
		`\t\t${a} = {\n` +
		shapes.map((x) => `\t\t\t["${x}"] = ${load(add(`${P}/wide/${a}/${x}`))},\n`).join("") +
		"\t\t},\n";
root += "\t},\n}";
let main = fs.readFileSync(P + "/bench/Main.luau", "utf8");
const edit = (a, b) => {
	if (main.split(a).length !== 2) throw Error("main: " + a);
	main = main.replace(a, () => b);
};
edit(
	"local root = script.Parent\n",
	`local task = { wait = function() end }\nlocal version = function() return "luau.exe 0.751" end\nlocal Vector3 = { new = vector.create }\nlocal arguments = { ... }\nlocal root = ${root}\nlocal function load(module) return module() end\n`,
);
main = main.replace(/\brequire\((?!")/g, "load(").replace(/pcall\(require, /g, "pcall(load, ");
edit('{ "fbs", "flamework2", "blink", "baseline" }', '{ "flamework2", "baseline" }');
main = main.replace(/\t\tlocal controls = load\(wide\.ctl\[shape\]\)\n[\s\S]*?\n\t\tend\n(?=\t\trow\()/, "");
edit("return function(trials, seconds)", "local function run(trials, seconds)");
edit(
	'\tcatalogRows(ENCODE, { "encode" })\n\twideRows()\n',
	'\tif arguments[3] ~= "loops" then\n\t\tcatalogRows(ENCODE, { "encode" })\n\t\twideRows()\n\tend\n',
);
main += "\nrun(tonumber(arguments[1]), tonumber(arguments[2]))\n";
fs.writeFileSync(out + "/main.luau", main);
console.log(ids.size, "modules");
