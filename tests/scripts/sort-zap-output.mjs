// Sorts the declarations Zap writes in a different order on every run, so that
// `mise run bench:definitions` leaves the Zap modules unchanged when catalog.zap has not changed
// (Benchmark harness 4.4 in docs/specs/benchmark-harness.md). The task runs it right after `zap`.
//
// Zap 0.6.29 collects the declared types in a Rust HashMap, whose iteration order is seeded per
// process, and writes server.luau's and client.luau's `export type` aliases and tooling.luau's
// `types.` functions in that order. Neither order is read at run time: a type alias is in scope in
// the whole module, and each `types.` function is looked up in the table when it is called. The sort
// moves whole declarations and changes no line, so no byte the benchmark measures moves.
//
// Each file has one run of declarations, and each declaration is its first line and the lines after
// it that `continues` matches. The script fails when a file has no such run, more than one, or two
// declarations of one name, so a Zap that writes another shape is not sorted on a guess.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const tests = join(dirname(fileURLToPath(import.meta.url)), "..");
const zap = join(tests, "src", "bench", "zap");

const EXPORT_TYPES = { starts: /^export type (\w+) =/, continues: /^[\t}]/ };
const TYPES_FUNCTIONS = { starts: /^\tfunction types\.(\w+)\(/, continues: /^(\t\t|\tend\r?$)/ };

const FILES = [
	["server.luau", EXPORT_TYPES],
	["client.luau", EXPORT_TYPES],
	["tooling.luau", TYPES_FUNCTIONS],
];

function fail(message) {
	console.error(message);
	process.exit(1);
}

function sortDeclarations(name, lines, { starts, continues }) {
	const first = lines.findIndex((line) => starts.test(line));
	if (first === -1) fail(`zap/${name}: no line matches ${starts}.`);

	const declarations = [];
	let end = first;
	while (end < lines.length && starts.test(lines[end])) {
		const start = end;
		end += 1;
		while (end < lines.length && !starts.test(lines[end]) && continues.test(lines[end])) end += 1;
		declarations.push({ key: starts.exec(lines[start])[1], lines: lines.slice(start, end) });
	}

	const stray = lines.findIndex((line, index) => index >= end && starts.test(line));
	if (stray !== -1) fail(`zap/${name}:${stray + 1}: a declaration outside the run at line ${first + 1}.`);

	const keys = new Set(declarations.map(({ key }) => key));
	if (keys.size !== declarations.length) fail(`zap/${name}: two declarations share a name.`);

	// `<` rather than localeCompare, so the order does not depend on the machine's locale.
	declarations.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
	return [...lines.slice(0, first), ...declarations.flatMap((declaration) => declaration.lines), ...lines.slice(end)];
}

function sortedText(lines) {
	return [...lines].sort().join("\n");
}

for (const [name, shape] of FILES) {
	const path = join(zap, name);
	// Split on "\n" alone: Zap writes some lines with "\r\n", and each line keeps its own ending.
	const lines = readFileSync(path, "utf8").split("\n");
	const sorted = sortDeclarations(name, lines, shape);
	if (sortedText(sorted) !== sortedText(lines)) fail(`zap/${name}: the sort changed a line.`);
	writeFileSync(path, sorted.join("\n"));
}

console.log(
	`Sorted the declarations of ${FILES.length} Zap modules in ${relative(tests, zap).replaceAll("\\", "/")}/.`,
);
