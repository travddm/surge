// Runs the speed tier (section 6 of docs/specs/benchmark-harness.md) and writes
// ../../../docs/benchmarks/speed.md from what it printed, via `mise run bench:speed`.
//
// A Roblox process cannot write a file, so src/bench/speed.spec.ts prints one `BENCH_ROW:` line
// per fixture, library, and half, carrying every trial's rate, and src/index.ts closes with
// `BENCH_RESULT:`. This forwards every line it is handed and turns the rows into the results
// table. The rows arrive while the run goes on, a few at a time (scripts/run-studio.mjs);
// forwarding them is also what leaves the rows of a run that ended early in the terminal, since a
// partial run writes no file. It is the speed tier's counterpart to
// scripts/lune-size-runner.luau, which writes size.md from a Lune run, and the prose of the
// generated file lives here for the same reason it lives there.
//
// A full run is `RUNS` Studio processes back to back, and a cell is summarized over the trials of
// all of them. The `±` a cell carries is spread within a run; what a reader needs to tell a real
// change from noise between runs is how far a cell moves between two runs at the same commit, and
// only two runs can say that. The file records that drift, and the trials file beside it keeps
// every trial of every run so that a later run can be compared at trial level.
//
// The suite prints rates and this file summarizes them, so the statistic is defined in one place:
// here. Unlike the size table, these numbers describe one machine on one day, so the file records
// the engine, the machine, and the commit of everything it measured. Nothing is written unless
// every run passed and every row came back in both halves of every run: a partial table would
// read like a result.
//
// `--only <pattern>... [columns=<name>,...] [halves=encode|decode] [runs=<n>] [out=<directory>]
// [code=native|interpreted]` measures just the rows those patterns select, the columns named
// beside surge's and the baseline's, and the halves named (see src/bench/selection.ts), and
// prints the tables instead of writing the file, which is how one change is read without spending
// a full run (`mise run bench:speed:only`). It runs `RUNS` times, as a full run does, unless
// `runs=` says otherwise, and with `out=` it writes its tables and its trials into that
// directory, for a paper to be read from. An option is a word with `=` in it: a row pattern
// matches on letters and digits alone, and a mise task passes on no flag it does not declare. A
// script Studio runs takes no arguments, so a scoped run runs a copy of
// scripts/studio-speed-runner.luau that carries the scope.
//
// Native code can be off in a Studio, which then ignores `--!native` without a warning. Before its
// first row, the suite measures which kind of code its process runs and prints it, and stops where
// the run asked for the other kind: native, unless a scoped run says `code=interpreted`. Every
// run of an invocation is held to that, so no table pools the two.
//
// Before its trials, the suite decodes every cell once and prints its round trip on a
// `BENCH_CHECK:` line. This compares each with the round trip the size table records for the
// cell, from a Lune run, and writes nothing if a cell decodes worse in Roblox: a codec that
// decodes wrongly there must not be timed as if it were right. A cell may differ from its input
// by up to `CHECK_SLACK` times what the size table records, since Lune's Roblox types are
// reimplementations of the engine's; exact is zero, and a difference no number describes allows
// any.
//
// `--render` writes speed.md again from the trials file, with no run (`mise run
// bench:speed:render`). The trials file carries every trial and every fact of the run it came
// from, so a change to how this file summarizes or lays out a table is read without twenty minutes
// of Studio, and the table and the trials cannot drift apart.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, platform, release } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { STUDIO_VARIABLE, StudioError, findStudio, runInStudio } from "./run-studio.mjs";

const ENVIRONMENT_PREFIX = "BENCH_ENV:";
const ROW_PREFIX = "BENCH_ROW:";
const RESULT_PREFIX = "BENCH_RESULT:";
const CHECK_PREFIX = "BENCH_CHECK:";

/** The repository root, from tests/, where npm runs this file. */
const REPOSITORY_ROOT = "../../..";
/**
 * The root's Prettier, which formats the tables an `out=` run writes as `npm run bench:speed`
 * formats speed.md. Run through Node rather than `npx`, which Windows starts only through a shell.
 */
const PRETTIER_PATH = resolve(REPOSITORY_ROOT, "node_modules/prettier/bin/prettier.cjs");
const OUTPUT_PATH = "../../../docs/benchmarks/speed.md";
/**
 * Every trial behind `OUTPUT_PATH`, one line each, under the facts of the run. That file carries a
 * median and a spread per cell and two drift figures for the whole table, which is what a reader
 * needs; a cell's own drift, or any other statistic over the trials -- whether a median sits
 * nearer its slowest trial than its fastest, say -- is taken from here, and the run's console
 * output is gone by the time anyone asks. Checked in beside the table so that a later run can be
 * compared with this one at trial level and not only at its medians, and so that `--render` can
 * write the table again.
 */
const TRIALS_PATH = "../../../docs/benchmarks/speed-trials.tsv";
/** The size table, whose round-trip column the suite's checks are compared with. */
const SIZE_PATH = "../../../docs/benchmarks/size.md";
/** How many times the size table's difference a cell's round trip may reach in Roblox. */
const CHECK_SLACK = 10;
const BASELINE = "surge";
/** What a column reads where that library has no entry for the row. */
const EMPTY = "—";
/** Marks a cell whose spread or drift is above `NOISY`, in the tables and in the prose. */
const FLAG = "†";
/**
 * Spread or drift, as a fraction of the median, above which a cell is marked and left out of the
 * summary. A tenth: below it a cell's noise is smaller than the differences the table exists to
 * show, and above it a ratio through the cell says less than the cell's own doubt.
 */
const NOISY = 0.1;

/** Studio processes a full run spends, back to back; the drift a cell shows is between them. */
const RUNS = 2;

const PLACE_PATH = "dist/tests.rbxl";
const ENTRY_PATH = "scripts/studio-speed-runner.luau";
/**
 * The folder of an invocation's own files, less the letters that make its name unique: a second
 * invocation in the same checkout must not write over the script or the output of the first.
 */
const WORK_PREFIX = "dist/speed-";
/** What Studio writes a run's output as, and a scoped run's copy of the entry script, in that folder. */
const STUDIO_OUTPUT_NAME = "output.log";
const SCOPED_ENTRY_NAME = "scoped-benchmarks.luau";
/** The line of the entry script a scoped run rewrites, which that file documents as fixed. */
const SCOPE_MARKER = "local scope = {}";
/** What `out=` writes a scoped run's tables and trials as, in the directory it names. */
const SCOPED_OUTPUT_NAME = "speed.md";
const SCOPED_TRIALS_NAME = "speed-trials.tsv";
/** The halves of a cell, in the order the suite times them. */
const HALVES = ["encode", "decode"];
/** The kinds of code a run can be of, the one a run is held to by default first. */
const CODE_KINDS = ["native", "interpreted"];
/** The options a scoped run takes, each a word of the form `<name>=<value>`. */
const OPTIONS = ["columns", "halves", "runs", "out", "code"];

/**
 * The flag that scopes a run. It is required rather than inferred from "there are arguments", so
 * that `bench:speed:only` with no pattern stops instead of spending a full run and rewriting the
 * results file under a task name that says otherwise.
 */
const SCOPE_FLAG = "--only";
/** The flag that writes the table again from the trials file, with no run. */
const RENDER_FLAG = "--render";

/** The label the trials file carries the suite's method under, so a render can restate it. */
const METHOD_LABEL = "Method";

// mise quotes a task argument that holds `=` or `,` for a POSIX shell, and on Windows npm runs the
// script through cmd.exe, which keeps the quotes: `columns=fbs` arrives as `'columns=fbs'`.
const argv = process.argv.slice(2).map((word) => word.replace(/^'(.*)'$/, "$1"));
const scoped = argv[0] === SCOPE_FLAG;
const rendering = argv[0] === RENDER_FLAG;
const words = scoped ? argv.slice(1) : [];
const patterns = words.filter((word) => !word.includes("="));
const options = new Map(words.filter((word) => word.includes("=")).map((word) => splitOnce(word, "=")));

for (const name of options.keys()) {
	if (!OPTIONS.includes(name)) {
		console.error(`Unknown option "${name}="; a scoped run takes ${OPTIONS.map((each) => `${each}=`).join(", ")}.`);
		process.exit(2);
	}
}
/** The column names `columns=` gives, or `undefined` for every column. */
const columns = options.has("columns")
	? options
			.get("columns")
			.split(",")
			.filter((name) => name !== "")
	: undefined;
if (columns !== undefined && columns.length === 0) {
	console.error("columns= needs at least one column name.");
	process.exit(2);
}
/** The halves `halves=` gives, each once, or both. */
const halves = options.has("halves") ? [...new Set(options.get("halves").split(","))] : HALVES;
if (halves.length === 0 || halves.some((half) => !HALVES.includes(half))) {
	console.error(`halves= takes encode, decode, or both, comma-separated; it was given "${options.get("halves")}".`);
	process.exit(2);
}
/** The kind of code every run must be of. */
const code = options.get("code") ?? CODE_KINDS[0];
if (!CODE_KINDS.includes(code)) {
	console.error(`code= takes native or interpreted; it was given "${code}".`);
	process.exit(2);
}
if (scoped && patterns.length === 0 && columns === undefined && halves.length === HALVES.length) {
	console.error(`${SCOPE_FLAG} needs a row pattern, columns= or one half in halves= to narrow the run.`);
	process.exit(2);
}
if (options.get("out") === "") {
	console.error("out= needs a directory.");
	process.exit(2);
}
/**
 * Where `out=` writes a scoped run's tables and trials, or `undefined` to print them only. A
 * relative path is read from the repository root, as the documentation's paths are, and not from
 * tests/, where npm runs this file.
 */
const outDirectory = options.has("out") ? resolve(REPOSITORY_ROOT, options.get("out")) : undefined;
// On another drive, `relative` is the absolute path itself.
const fromBenchmarks = outDirectory === undefined ? ".." : relative(resolve(dirname(OUTPUT_PATH)), outDirectory);
if (!fromBenchmarks.startsWith("..") && !isAbsolute(fromBenchmarks)) {
	console.error("out= must name a directory outside docs/benchmarks/, which holds full runs only.");
	process.exit(2);
}
if (rendering && argv.length > 1) {
	console.error(`${RENDER_FLAG} takes no other argument.`);
	process.exit(2);
}
if (!scoped && !rendering && argv.length > 0) {
	console.error(`Unexpected argument "${argv[0]}"; a scoped run is \`${SCOPE_FLAG} <pattern>...\`.`);
	process.exit(2);
}

let runs = options.has("runs") ? Number(options.get("runs")) : RUNS;
if (!Number.isInteger(runs) || runs < 1) {
	console.error(`runs= takes a whole number of at least 1; it was given "${options.get("runs")}".`);
	process.exit(2);
}

/** `fixture -> library -> half -> rates per run`, in the order the first run reported them. */
const fixtures = new Map();
/**
 * The columns, in the order their rows give them. The round-trip checks come first and name every
 * column of a row, so they set it: the rates come a half at a time, and a column timed on decode
 * alone would otherwise follow every column timed on encode.
 */
const libraries = [];
const environment = new Map();
/** How many times as fast each run's kernel ran with `--!native`, in run order, for the results files. */
const codeRatios = [];

/** Which run's rows are being read, from zero. */
let run = 0;
let result;

/** `fixture -> library -> runs checked`, from the suite's `BENCH_CHECK:` lines. */
const checked = new Map();
/** The cells whose round trip in Roblox the size table does not allow, as messages. */
const mismatches = [];
/** `fixture -> library -> largest difference`, read from the size table on the first check. */
let recorded;

function addTrials(name, library, half, runIndex, rates) {
	if (!libraries.includes(library)) libraries.push(library);
	if (!fixtures.has(name)) fixtures.set(name, new Map());
	const halves = fixtures.get(name);
	if (!halves.has(library)) halves.set(library, new Map());
	const byHalf = halves.get(library);
	if (!byHalf.has(half)) byHalf.set(half, []);
	byHalf.get(half)[runIndex] = rates;
}

function readRow(line) {
	const [name, library, half, trials] = line.split("|").map((field) => field.trim());
	if (trials === undefined) {
		console.error(`\nMalformed row: ${line}`);
		process.exit(1);
	}
	const rates = trials.split(/\s+/).map(Number);
	if (rates.length === 0 || rates.some((rate) => !Number.isFinite(rate))) {
		console.error(`\nMalformed trials: ${line}`);
		process.exit(1);
	}
	addTrials(name, library, half, run, rates);
}

/**
 * The size table's round-trip column: per row, the largest difference of each library it names,
 * `Infinity` where no number describes it. A library it does not name round-trips exactly.
 */
function recordedRoundTrips() {
	const byFixture = new Map();
	let columns;
	for (const line of readFileSync(SIZE_PATH, "utf8").split(/\r?\n/)) {
		if (!line.startsWith("|")) continue;
		const cells = line
			.split("|")
			.slice(1, -1)
			.map((cell) => cell.trim());
		if (columns === undefined) {
			columns = cells;
			continue;
		}
		if (cells[0].startsWith("-")) continue;
		const byLibrary = new Map();
		const roundTrip = cells[columns.indexOf("Round trip")];
		if (roundTrip.startsWith("inexact: ")) {
			for (const named of roundTrip.slice("inexact: ".length).split(", ")) {
				const [library, error] = named.split(" ");
				byLibrary.set(library, error === undefined ? Infinity : Number(error));
			}
		}
		byFixture.set(cells[0], byLibrary);
	}
	return byFixture;
}

/** Compares one cell's round trip in Roblox with the size table's, and keeps a mismatch. */
function readCheck(line) {
	const [name, library, roundTrip, ...detail] = line.split("|").map((field) => field.trim());
	if (roundTrip === undefined) {
		console.error(`\nMalformed check: ${line}`);
		process.exit(1);
	}
	recorded ??= recordedRoundTrips();
	if (!recorded.has(name)) {
		console.error(`\n${SIZE_PATH} has no row "${name}"; run \`mise run bench:size\` first.`);
		process.exit(1);
	}

	// A surge column of its own, `surge (readChecks)` or `surge (cursor)`, writes surge's bytes, so
	// the size table's surge figure is its own.
	const allowed = recorded.get(name).get(library.startsWith(`${BASELINE} (`) ? BASELINE : library) ?? 0;
	const [verdict, error] = roundTrip.split(" ");
	// Luau prints an infinite difference as `inf`, which `Number` does not read. A cell recorded as
	// exact fails on any difference, which includes `-0` for `0`, whose difference is 0.
	const parsed = error === undefined ? Infinity : Number(error);
	const actual = verdict === "exact" ? 0 : Number.isNaN(parsed) ? Infinity : parsed;
	if (actual > CHECK_SLACK * allowed || (allowed === 0 && verdict !== "exact")) {
		const message = `${name} (${library}) round-trips as "${roundTrip}" in Roblox, where the size table records ${allowed === 0 ? "exact" : allowed}: ${detail.join(" | ")}`;
		console.error(`\nCHECK FAILED: ${message}\nThis run will not be recorded.`);
		mismatches.push(message);
	}

	if (!libraries.includes(library)) libraries.push(library);
	if (!checked.has(name)) checked.set(name, new Map());
	const byLibrary = checked.get(name);
	byLibrary.set(library, (byLibrary.get(library) ?? 0) + 1);
}

let buffered = "";

/**
 * Forwards what Studio wrote and reads the suite's lines out of it. Each is matched at the start
 * of its line, because the output also holds a copy of the script that ran.
 */
function forward(text) {
	process.stdout.write(text);
	buffered += text;
	const lines = buffered.split(/\r?\n/);
	buffered = lines.pop() ?? "";
	for (const line of lines) {
		if (line.startsWith(ROW_PREFIX)) {
			readRow(line.slice(ROW_PREFIX.length));
		} else if (line.startsWith(CHECK_PREFIX)) {
			readCheck(line.slice(CHECK_PREFIX.length));
		} else if (line.startsWith(ENVIRONMENT_PREFIX)) {
			const [key, value] = splitOnce(line.slice(ENVIRONMENT_PREFIX.length).trim(), "=");
			environment.set(key, value);
		} else if (line.startsWith(RESULT_PREFIX)) {
			result = line.slice(RESULT_PREFIX.length).trim();
		}
	}
}

function splitOnce(text, separator) {
	const index = text.indexOf(separator);
	return index === -1 ? [text, ""] : [text.slice(0, index), text.slice(index + separator.length)];
}

/**
 * The script to run in Studio. A scoped run gets a copy of the entry script with its scope
 * substituted into the one line that file reserves for it, as the `Scope` src/bench/selection.ts reads.
 */
function entryScript(workDirectory) {
	if (!scoped) {
		return ENTRY_PATH;
	}

	const source = readFileSync(ENTRY_PATH, "utf8");
	if (!source.includes(SCOPE_MARKER)) {
		console.error(`${ENTRY_PATH} no longer holds the line \`${SCOPE_MARKER}\`, so a scoped run has no way in.`);
		process.exit(2);
	}

	const list = (strings) =>
		`{ ${strings.map((text) => `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(", ")} }`;
	const fields = [`fixtures = ${list(patterns)}`, `halves = ${list(halves)}`];
	if (columns !== undefined) fields.push(`columns = ${list(columns)}`);
	if (options.has("code")) fields.push(`code = "${code}"`);
	const path = join(workDirectory, SCOPED_ENTRY_NAME);
	// A function, because `replace` expands `$&` and its kin in a string, and a pattern may hold one.
	writeFileSync(
		path,
		source.replace(SCOPE_MARKER, () => `local scope = { ${fields.join(", ")} }`),
		"utf8",
	);
	return path;
}

/** Prints `message` and ends the invocation with nothing recorded. */
function stop(message, exitCode = 1) {
	console.error(`\n${message}`);
	process.exit(exitCode);
}

/** One Studio process, from its start to the checks its output has to pass. */
async function runOnce(studio, script, workDirectory) {
	result = undefined;
	buffered = "";
	environment.delete("code");
	const exitCode = await runInStudio({
		studio,
		place: PLACE_PATH,
		script,
		output: join(workDirectory, STUDIO_OUTPUT_NAME),
		onOutput: (text) => {
			forward(text);
			return result !== undefined;
		},
	});

	const ran = environment.get("code");
	if (ran !== undefined && ran !== code) {
		stop(
			`Studio ran the modules as ${ran} code, and this run is of ${code} code, so nothing was recorded. ${codeEvidence([environment.get("codeRatio")])}` +
				(code === "native"
					? ` docs/testing.md says how to get a Studio that runs native code, which ${STUDIO_VARIABLE} then names; \`mise run bench:speed:only\` with code=interpreted asks for an interpreted run.`
					: ""),
		);
	}
	if (exitCode !== 0) stop(`Studio exited with code ${exitCode}.`);
	if (result === undefined) {
		stop(`No "${RESULT_PREFIX}" line was produced; the benchmark run did not complete.`);
	}
	if (result !== "PASSED") stop(`The benchmark suite did not pass: ${result}`);
	if (ran === undefined) stop("The run did not say which kind of code it ran.");
	if (mismatches.length > 0) {
		stop(`These cells decode worse in Roblox than ${SIZE_PATH} records:\n${mismatches.join("\n")}`);
	}
	codeRatios.push(environment.get("codeRatio"));
}

/** What the suite's kernel showed about the code, for `ratios` of one or more runs. */
function codeEvidence(ratios) {
	return `An arithmetic loop ran ${ratios.join(" and ")} times as fast with \`--!native\` as without, and the engine's \`LuauCodegen\` flag read ${environment.get("codegenFlag")}.`;
}

/**
 * The trials file read back: its facts, in order, and every trial into the same structures a run
 * fills. The method comes from its facts, since a render has no process to ask.
 */
function readTrials() {
	const facts = [];
	let header;
	for (const line of readFileSync(TRIALS_PATH, "utf8").split(/\r?\n/)) {
		if (line === "") continue;
		if (line.startsWith("#")) {
			const [label, value] = splitOnce(line.slice(1).trim(), ": ");
			if (value !== "") facts.push([label, value]);
			continue;
		}
		const fields = line.split("\t");
		if (header === undefined) {
			header = fields;
			continue;
		}
		const [name, library, half, runIndex, trialIndex, rate] = fields;
		const rates = fixtures.get(name)?.get(library)?.get(half)?.[Number(runIndex) - 1] ?? [];
		rates[Number(trialIndex) - 1] = Number(rate);
		addTrials(name, library, half, Number(runIndex) - 1, rates);
		runs = Math.max(runs, Number(runIndex));
	}

	const method = facts.find(([label]) => label === METHOD_LABEL);
	if (method === undefined) {
		console.error(`${TRIALS_PATH} carries no "${METHOD_LABEL}" line, so the table cannot state its method.`);
		process.exit(1);
	}
	environment.set("method", method[1]);
	return facts.filter(([label]) => label !== METHOD_LABEL);
}

if (rendering) {
	const facts = readTrials();
	requireEveryCell();
	write(facts);
} else {
	mkdirSync(dirname(WORK_PREFIX), { recursive: true });
	const workDirectory = mkdtempSync(WORK_PREFIX);
	process.once("exit", () => {
		try {
			rmSync(workDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
		} catch {
			// A Studio closed a moment ago can still hold its output. dist/ is not checked in.
		}
	});
	const script = entryScript(workDirectory);
	try {
		const studio = findStudio();
		console.log(`Studio: ${studio}`);
		for (run = 0; run < runs; run += 1) {
			if (runs > 1) console.log(`\nrun ${run + 1} of ${runs}`);
			await runOnce(studio, script, workDirectory);
		}
	} catch (error) {
		if (!(error instanceof StudioError)) throw error;
		stop(error.message, 127);
	}

	if (fixtures.size === 0) {
		console.error(`\nThe run passed but reported no rows.`);
		process.exit(1);
	}
	requireEveryCell();
	requireEveryCheck();
	if (scoped) {
		report(runFacts());
	} else {
		write(runFacts());
	}
}

/**
 * Each column's cell in every run of every half its row reported that the column is timed in on
 * some row, and surge's cell in every half its row reported, or the file would record a
 * measurement it does not have. A column the suite times on one half only, `surge (readChecks)`,
 * is timed in no other half on any row.
 */
function requireEveryCell() {
	const timedIn = new Map();
	for (const byLibrary of fixtures.values()) {
		for (const [library, byHalf] of byLibrary) {
			if (!timedIn.has(library)) timedIn.set(library, new Set());
			for (const half of byHalf.keys()) timedIn.get(library).add(half);
		}
	}

	for (const [name, byLibrary] of fixtures) {
		const rowHalves = new Set([...byLibrary.values()].flatMap((byHalf) => [...byHalf.keys()]));
		for (const half of rowHalves) {
			if (byLibrary.get(BASELINE)?.get(half) === undefined) {
				console.error(`\n${name} reported no ${BASELINE} ${half} row, so its column has nothing to divide by.`);
				process.exit(1);
			}
			for (const [library, byHalf] of byLibrary) {
				if (!timedIn.get(library).has(half)) continue;
				for (let index = 0; index < runs; index += 1) {
					if (byHalf.get(half)?.[index] === undefined) {
						console.error(`\n${name} (${library}) reported no ${half} row in run ${index + 1}.`);
						process.exit(1);
					}
				}
			}
		}
	}
}

/** A round-trip check of every reported cell in every run, or a cell could be timed unchecked. */
function requireEveryCheck() {
	for (const [name, byLibrary] of fixtures) {
		for (const library of byLibrary.keys()) {
			if ((checked.get(name)?.get(library) ?? 0) < runs) {
				console.error(`\n${name} (${library}) printed no round-trip check in some run.`);
				process.exit(1);
			}
		}
	}
}

/** The middle of a sorted list, or the mean of its two middles. */
function medianOf(sorted) {
	const middle = Math.floor(sorted.length / 2);
	return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/**
 * One cell's statistics over every run's trials. `low` and `high` are the trials a quarter of the
 * way in from either end of the sorted list, so the spread between them is the middle half of the
 * trials and one stray trial cannot set it. `drift` is how far the runs' own medians sit apart, as
 * a fraction of the pooled median; it is zero for a single run. A cell is `noisy` when either is
 * above `NOISY`.
 */
function summarize(perRun) {
	const pooled = perRun.flat().sort((left, right) => left - right);
	const median = medianOf(pooled);
	const low = pooled[Math.floor(pooled.length / 4)];
	const high = pooled[Math.floor((pooled.length * 3) / 4)];
	const spread = (high - low) / median;
	const medians = perRun.map((rates) => medianOf([...rates].sort((left, right) => left - right)));
	const drift = (Math.max(...medians) - Math.min(...medians)) / median;
	return { median, spread, drift, noisy: spread > NOISY || drift > NOISY };
}

/** `fixture -> library -> half -> summary`, computed once for the tables, the prose, and the trials. */
function summaries() {
	const cells = new Map();
	for (const [name, byLibrary] of fixtures) {
		const perLibrary = new Map();
		for (const [library, halves] of byLibrary) {
			const perHalf = new Map();
			for (const [half, perRun] of halves) perHalf.set(half, summarize(perRun));
			perLibrary.set(library, perHalf);
		}
		cells.set(name, perLibrary);
	}
	return cells;
}

/** Values per second, at three significant figures, which is more than the spread justifies. */
function formatRate(rate) {
	if (rate >= 1e6) return `${(rate / 1e6).toFixed(2)}M`;
	if (rate >= 1e3) return `${(rate / 1e3).toFixed(1)}k`;
	return rate.toFixed(0);
}

/** A decimal below one percent, so a quiet cell reads as a number rather than as a bound. */
function formatSpread(fraction) {
	return fraction < 0.01 ? `${(fraction * 100).toFixed(1)}%` : `${Math.round(fraction * 100)}%`;
}

function formatRatio(ratio) {
	return `${ratio.toFixed(2)}×`;
}

/** Microseconds per value, at three significant figures, from a rate in values per second. */
function formatMicroseconds(rate) {
	const microseconds = 1e6 / rate;
	if (microseconds >= 100) return `${microseconds.toFixed(0)} µs`;
	if (microseconds >= 10) return `${microseconds.toFixed(1)} µs`;
	return `${microseconds.toFixed(2)} µs`;
}

function packageVersion(name) {
	return JSON.parse(readFileSync(join("node_modules", name, "package.json"), "utf8")).version;
}

/**
 * The commit the repository is at, marked when its tree carries changes that commit does not. One
 * commit holds both packages, so it names the transformer's code as well as this package's.
 */
function currentCommit() {
	const git = (...parameters) => execFileSync("git", parameters, { encoding: "utf8" }).trim();
	const head = git("rev-parse", "--short", "HEAD");
	return git("status", "--porcelain") === "" ? head : `${head} (uncommitted changes)`;
}

/**
 * The flamework2 column's modules are generated in flamework2/, which pins the version, and are
 * checked in, so the place runs them without that project installed.
 */
function flamework2Version() {
	return JSON.parse(readFileSync(join("flamework2", "package.json"), "utf8")).dependencies[
		"@flamework-experimental/core"
	];
}

/** Blink and Zap are pinned in mise.toml rather than in a manifest. */
function toolVersion(tool) {
	const [, version] = readFileSync("../mise.toml", "utf8").match(new RegExp(`"github:${tool}" = "([^"]+)"`));
	return version;
}

function runFacts() {
	const [processor] = cpus();
	return [
		["Date", new Date().toISOString().slice(0, 10)],
		["Roblox", environment.get("engine") ?? "unknown"],
		["Machine", `${processor.model.trim()}, ${cpus().length} threads, ${platform()} ${release()}`],
		["Runs", `${runs}, back to back`],
		["Code", `${code}. ${codeEvidence(codeRatios)}`],
		["Commit", currentCommit()],
		["roblox-ts", packageVersion("roblox-ts")],
		["@rbxts/flamework-binary-serializer", packageVersion("@rbxts/flamework-binary-serializer")],
		["@rbxts/serio", packageVersion("@rbxts/serio")],
		["@flamework-experimental/core", flamework2Version()],
		["Blink", toolVersion("1Axen/blink")],
	];
}

/** The surge cell a row's ratios divide by, or a stop: a row without one has no column to read. */
function referenceOf(name, byLibrary, half) {
	const reference = byLibrary.get(BASELINE)?.get(half);
	if (reference === undefined) {
		console.error(`\n${name} reported no ${BASELINE} ${half} row, so its column has nothing to divide by.`);
		process.exit(1);
	}
	return reference;
}

function markdownTable(header, rows) {
	return [
		`| ${header.join(" | ")} |`,
		`| ${header.map(() => "---").join(" | ")} |`,
		...rows.map((row) => `| ${row.join(" | ")} |`),
	];
}

/**
 * The columns with a cell in `half` on some row, in `libraries` order. A column the suite times on
 * one half only, such as `surge (readChecks)`, would be a column of empty cells in the other.
 */
function librariesIn(cells, half) {
	return libraries.filter((library) => [...cells.values()].some((byLibrary) => byLibrary.get(library)?.has(half)));
}

/** Every column's throughput, with its spread, marked where the cell is noisy. */
function throughputTable(cells, half) {
	const columns = librariesIn(cells, half);
	const rows = [];
	for (const [name, byLibrary] of cells) {
		referenceOf(name, byLibrary, half);
		const row = [name];
		for (const library of columns) {
			const cell = byLibrary.get(library)?.get(half);
			if (cell === undefined) {
				row.push(EMPTY);
				continue;
			}
			// Per cell rather than per row: the noise here is concentrated in a few
			// measurements, and a row-wide figure would put their doubt on cells that
			// do not carry it.
			row.push(`${formatRate(cell.median)} ±${formatSpread(cell.spread)}${cell.noisy ? FLAG : ""}`);
		}
		rows.push(row);
	}
	return markdownTable(["Fixture", ...columns], rows);
}

/** Every column's time per value: the throughput table again, as microseconds per call. */
function timeTable(cells, half) {
	const columns = librariesIn(cells, half);
	const rows = [];
	for (const [name, byLibrary] of cells) {
		const row = [name];
		for (const library of columns) {
			const cell = byLibrary.get(library)?.get(half);
			row.push(cell === undefined ? EMPTY : `${formatMicroseconds(cell.median)}${cell.noisy ? FLAG : ""}`);
		}
		rows.push(row);
	}
	return markdownTable(["Fixture", ...columns], rows);
}

/** Every other column against surge, marked where either side of the ratio is noisy. */
function ratioTable(cells, half) {
	const others = librariesIn(cells, half).filter((library) => library !== BASELINE);
	const rows = [];
	for (const [name, byLibrary] of cells) {
		const reference = referenceOf(name, byLibrary, half);
		const columns = [name];
		for (const library of others) {
			const cell = byLibrary.get(library)?.get(half);
			if (cell === undefined) {
				columns.push(EMPTY);
				continue;
			}
			columns.push(`${formatRatio(cell.median / reference.median)}${cell.noisy || reference.noisy ? FLAG : ""}`);
		}
		rows.push(columns);
	}
	return markdownTable(["Fixture", ...others], rows);
}

/** How many rows the hand-written codec has a cell on, which its note above the tables states. */
function baselineRows(cells) {
	return [...cells.values()].filter((byLibrary) => byLibrary.has("baseline")).length;
}

/**
 * One figure per library and half: the geometric mean of its ratios against surge over the rows
 * both have a cell in and neither cell is noisy. Geometric, because ratios multiply: a column
 * twice as fast on one row and half as fast on another means 1.00×, not 1.25×. The count says how
 * many rows the figure stands on.
 */
function summaryTable(cells) {
	const others = libraries.filter((library) => library !== BASELINE);
	const rows = [];
	for (const library of others) {
		const columns = [library];
		for (const half of ["encode", "decode"]) {
			const logs = [];
			let shared = 0;
			for (const [name, byLibrary] of cells) {
				const cell = byLibrary.get(library)?.get(half);
				if (cell === undefined) continue;
				shared += 1;
				const reference = referenceOf(name, byLibrary, half);
				if (cell.noisy || reference.noisy) continue;
				logs.push(Math.log(cell.median / reference.median));
			}
			if (logs.length === 0) {
				columns.push(EMPTY);
				continue;
			}
			const mean = Math.exp(logs.reduce((sum, value) => sum + value, 0) / logs.length);
			columns.push(`${formatRatio(mean)} over ${logs.length} of ${shared} rows`);
		}
		rows.push(columns);
	}
	return markdownTable(["Library", "Encode", "Decode"], rows);
}

/**
 * How far cells moved between runs: the largest drift any cell showed, and the drift nine cells in
 * ten stayed under. A difference between two files narrower than these is not a result.
 */
function driftFacts(cells) {
	const drifts = [];
	for (const byLibrary of cells.values()) {
		for (const perHalf of byLibrary.values()) {
			for (const cell of perHalf.values()) drifts.push(cell.drift);
		}
	}
	drifts.sort((left, right) => left - right);
	return { largest: drifts[drifts.length - 1], ninthDecile: drifts[Math.floor(drifts.length * 0.9)] };
}

/**
 * The sentences of the generated file are written out by hand at this width, and this folds the
 * sentences that carry a value from the run to the same width, so that the file passes the
 * repository's line-length rule whatever the suite says about its method.
 */
function wrap(sentence, width = 72) {
	const lines = [];
	let line = "";
	for (const word of sentence.split(" ")) {
		if (line !== "" && line.length + 1 + word.length > width) {
			lines.push(line);
			line = word;
			continue;
		}
		line = line === "" ? word : `${line} ${word}`;
	}
	lines.push(line);
	return lines;
}

/** The facts of a run as a Markdown list, folded to the repository's line length of 100. */
function factList(facts) {
	return facts.flatMap(([label, value]) =>
		wrap(`- ${label}: ${value}`, 98).map((line, index) => (index === 0 ? line : `  ${line}`)),
	);
}

function halfSection(cells, half) {
	const title = half === "encode" ? "Encode" : "Decode";
	return [
		`## ${title} throughput`,
		"",
		...throughputTable(cells, half),
		"",
		`## ${title} time per value`,
		"",
		...timeTable(cells, half),
		"",
		`## ${title} against surge`,
		"",
		...ratioTable(cells, half),
	];
}

/** What a scoped run measured, in one sentence: its rows, its columns, its halves and its runs. */
function scopeDescription(cells) {
	const rows = `${cells.size} ${cells.size === 1 ? "row" : "rows"}`;
	const selectedBy = patterns.length === 0 ? "" : ` by the patterns ${patterns.join(", ")}`;
	const kept = columns === undefined ? "every column" : `surge, the baseline and ${columns.join(", ")}`;
	return `Scoped to ${rows}${selectedBy}, with ${kept}, timing ${halves.join(" and ")}, in ${runs === 1 ? "one run" : `${runs} runs back to back`}.`;
}

/**
 * What a scoped run leaves behind: the same tables the file would carry, in the same format, for
 * the halves it timed. They are read against another scoped run of the same scope, though, and
 * not against speed.md: a scoped run is a run of its own, and the results file says a column is
 * read against the other columns of the same run and never against a number from another file.
 * speed.md is not written -- the prose of that file describes the whole catalog, and a speed.md
 * holding a few of its rows would read as a result about all of them. With `out=`, the tables and
 * the trials go into that directory instead, for a paper to be read from. The tables are formatted
 * there, so that one written under docs/ passes the root's `format:check`.
 */
function report(facts) {
	const cells = summaries();
	const sections = halves.flatMap((half, index) => [...(index === 0 ? [] : [""]), ...halfSection(cells, half)]);
	console.log(`\n${scopeDescription(cells)} ${OUTPUT_PATH} was not rewritten.`);
	console.log(`The code was ${code}. ${codeEvidence(codeRatios)}`);
	console.log(["", ...sections].join("\n"));
	if (outDirectory === undefined) {
		return;
	}

	const drift = driftFacts(cells);
	const output = join(outDirectory, SCOPED_OUTPUT_NAME);
	const lines = [
		"# Scoped speed run",
		"",
		"Written by `mise run bench:speed:only`; do not edit by hand.",
		"",
		...wrap(scopeDescription(cells)),
		...(runs === 1
			? []
			: [
					"",
					...wrap(
						`Between the runs, no cell moved by more than ${formatSpread(drift.largest)} and nine in ten by under ${formatSpread(drift.ninthDecile)}.`,
					),
				]),
		"",
		"The run:",
		"",
		...factList(facts),
		"",
		...sections,
		"",
	];
	mkdirSync(outDirectory, { recursive: true });
	writeFileSync(output, lines.join("\n"), "utf8");
	execFileSync(process.execPath, [PRETTIER_PATH, "--write", output], { cwd: REPOSITORY_ROOT, stdio: "inherit" });
	console.log(`\nwrote ${output}`);
	writeTrials([...facts, ["Scope", scopeDescription(cells)]], join(outDirectory, SCOPED_TRIALS_NAME), output);
}

/**
 * Every trial of every run, one line each, tab-separated because it is read by whatever is at
 * hand rather than by a person. It repeats the table's provenance lines, and the suite's method,
 * so that a pair of files measured together can be told from a pair that was not and so that
 * `--render` can write the table again. A scoped run writes its own beside its own tables.
 */
function writeTrials(facts, path = TRIALS_PATH, table = OUTPUT_PATH) {
	const task = scoped ? "mise run bench:speed:only" : "mise run bench:speed";
	const lines = [
		`# Trials behind ${table.split(/[\\/]/).pop()}. Written by \`${task}\`; do not edit by hand.`,
		...facts.map(([label, value]) => `# ${label}: ${value}`),
		`# ${METHOD_LABEL}: ${environment.get("method") ?? "unknown"}`,
		["fixture", "library", "half", "run", "trial", "rate"].join("\t"),
	];
	let count = 0;
	for (const [name, byLibrary] of fixtures) {
		for (const library of libraries) {
			const halves = byLibrary.get(library);
			if (halves === undefined) continue;
			for (const [half, perRun] of halves) {
				perRun.forEach((rates, runIndex) => {
					rates.forEach((rate, trialIndex) => {
						lines.push([name, library, half, runIndex + 1, trialIndex + 1, rate].join("\t"));
						count += 1;
					});
				});
			}
		}
	}

	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${lines.join("\n")}\n`, "utf8");
	console.log(`wrote ${path} (${count} trials)`);
}

function write(facts) {
	const cells = summaries();
	const drift = driftFacts(cells);
	const lines = [
		"# Benchmark results: values per second",
		"",
		"Generated by `mise run bench:speed`; do not edit by hand.",
		"",
		...summaryTable(cells),
		"",
		"Each figure is the geometric mean of that library's throughput against",
		"surge's over the rows both have: above 1.00× is faster than surge.",
		"",
		...wrap(
			`Each cell below is a median throughput over ${runs === 1 ? "one run" : `${runs} runs back to back`}. \`±\` is the middle half of its trials, as a fraction of the median.${runs === 1 ? "" : ` Between the runs, no cell moved by more than ${formatSpread(drift.largest)} and nine in ten by under ${formatSpread(drift.ninthDecile)}; a difference narrower than that is noise.`} A cell marked ${FLAG} spread or moved by more than ${formatSpread(NOISY)} and is left out of the summary.`,
		),
		"",
		"Time per value is the same measurement as microseconds per call, which",
		"reads across rows where a rate does not.",
		"",
		...wrap(
			`\`baseline\` is a hand-written codec that writes surge's exact bytes on ${baselineRows(cells)} rows, so its ratio is what surge's generated code costs against hand-written Luau. Zap exposes no encoder to call and has no column. Every column but serio runs with \`--!native\` and \`--!optimize 2\`.`,
		),
		"",
		"`flamework2` is the experimental Flamework 2's `Flamework.createSerializer`.",
		"On every call, its `deserialize` checks each count against the bytes left,",
		"raises on a union tag it does not know, and raises unless it read the whole",
		"buffer; surge's examines its buffer only under `readChecks`, and raises the",
		"blob channel's two errors without it.",
		"",
		"`surge (cursor)` is surge's cursor codec, writing every value into one",
		"`Cursor` it reuses.",
		"`surge (readChecks)` is surge's codec with `readChecks: true`, timed on",
		"decode only, since its encode is surge's: the encode tables have no column",
		"for it.",
		"",
		"Each number is one shape in a warm loop, on one machine on one day, not",
		"an application profile; compare columns within this file only.",
		// Root-absolute, so that a copy of this file kept under docs/research/data/ still links.
		"[size.md](/docs/benchmarks/size.md) gives each row's bytes, and",
		"[specs/benchmark-harness.md](/docs/specs/benchmark-harness.md) says how the suite measures.",
		"",
		"The run:",
		"",
		...factList(facts),
		"",
		...halfSection(cells, "encode"),
		"",
		...halfSection(cells, "decode"),
		"",
	];

	mkdirSync(dirname(OUTPUT_PATH), { recursive: true });
	writeFileSync(OUTPUT_PATH, lines.join("\n"), "utf8");
	console.log(`\nwrote ${OUTPUT_PATH} (${cells.size} fixtures × ${libraries.length} libraries)`);
	if (!rendering) writeTrials(facts);
}
