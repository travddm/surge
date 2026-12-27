// node leave-one-out.cjs <run of 16>: its verdicts, and those that change when one process is left out.
// node leave-one-out.cjs <run of 16> <process> <other run>: also with each process of the other run in that one's place.
// Fifteen processes are read from the 4th to the 12th ratio, sixteen from the 4th to the 13th, each with its own floor.
const fs = require("fs");
const path = require("path");

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const REFERENCES = { catalog: ["ref", "ref2"], wide: ["blocks", "blocks2"] };
const PROBES = { catalog: ["fold", "index"], wide: ["flat"] };
const [name, replaced, other] = process.argv.slice(2);

const runs = {};
for (const line of fs.readFileSync(path.join(__dirname, "trials.tsv"), "utf8").trim().split("\n").slice(1)) {
	const [run, number, rows, row, half, column, trials] = line.split("\t");
	const cell = ((runs[run] ??= {})[[rows, row, half].join("\t")] ??= {});
	(cell[number] ??= {})[column] = median(trials.split(" ").map(Number));
}

const read = (without, substitute) => {
	const cells = Object.entries(runs[name]).map(([key, processes]) => {
		const kept = Object.keys(processes)
			.filter((number) => number !== without)
			.map((number) => processes[number]);
		if (substitute) kept.push(runs[other][key][substitute]);
		const [rows, row, half] = key.split("\t");
		return { rows, row, half, kept };
	});
	const floors = {};
	for (const { rows, half, kept } of cells) {
		const [a, b] = REFERENCES[rows];
		const reach = Math.abs(median(kept.map((p) => p[b] / p[a])) - 1);
		floors[rows + half] = Math.max(floors[rows + half] ?? 0, reach);
	}
	const verdicts = {};
	for (const { rows, row, half, kept } of cells) {
		const [a, b] = REFERENCES[rows];
		const floor = floors[rows + half];
		for (const probe of PROBES[rows]) {
			if (kept[0][probe] === undefined) continue;
			const ratios = kept.map((p) => p[probe] / ((p[a] + p[b]) / 2)).sort((m, n) => m - n);
			const [low, high] = [ratios[3], ratios[ratios.length - 4]];
			verdicts[[probe, row, half].join("\t")] = {
				moved: high < 1 - floor ? "slower" : low > 1 + floor ? "faster" : "not moved",
				figures: [median(ratios), low, high].map((v) => v.toFixed(4)).join(" "),
			};
		}
	}
	return verdicts;
};

const whole = read();
const variants = Array.from({ length: 16 }, (_, i) => [`without ${i + 1}`, read(String(i + 1))]);
if (other) {
	for (const number of ["1", "2"]) variants.push([`${replaced} as ${other} ${number}`, read(replaced, number)]);
}
for (const [cell, { moved, figures }] of Object.entries(whole)) {
	const changes = variants.filter(([, verdicts]) => verdicts[cell].moved !== moved);
	if (moved === "not moved" && changes.length === 0) continue;
	const text = changes.map(([label, verdicts]) => `${label}: ${verdicts[cell].moved} ${verdicts[cell].figures}`);
	console.log([cell, moved, figures, text.join("; ")].join("\t"));
}
