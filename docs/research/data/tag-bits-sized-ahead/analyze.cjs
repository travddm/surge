// Prints, for each set of trials.tsv, each packed surge cell's change over
// its reference: the ratio of the medians of the processes' medians, each
// process's median in millions a second, whether every process of one build is
// outside the range of the other's, and the same cell over the unpacked shape's.
// Then the largest shift of a cell whose code is the same in both builds.
const fs = require("fs");
const path = require("path");

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const sets = {};
for (const line of fs.readFileSync(path.join(__dirname, "trials.tsv"), "utf8").trim().split("\n").slice(1)) {
	const [set, build, process_, fixture, library, half, , rate] = line.split("\t");
	const cell = `${half} | ${fixture} | ${library}`;
	const builds = ((sets[set] ??= {})[cell] ??= { reference: {}, change: {} });
	(builds[build][process_] ??= []).push(Number(rate));
}
for (const [set, cells] of Object.entries(sets)) {
	console.log(`\n${set}`);
	const medians = (cell, build) => Object.values(cells[cell][build]).map(median);
	let control = 0;
	for (const cell of Object.keys(cells)) {
		const reference = medians(cell, "reference");
		const change = medians(cell, "change");
		const ratio = median(change) / median(reference);
		if (!/\(packed\) \| surge$/.test(cell) || cell.includes("variant")) {
			control = Math.max(control, Math.abs(Math.log(ratio)));
			continue;
		}
		const apart = Math.min(...change) > Math.max(...reference) || Math.max(...change) < Math.min(...reference);
		const plain = cell.replace("(packed)", "(plain)");
		const over = (build) => (median(medians(cell, build)) / median(medians(plain, build))).toFixed(3);
		const show = (values) => values.map((value) => (value / 1e6).toFixed(3)).join(" ");
		console.log(
			`${cell}: ${ratio.toFixed(3)}${apart ? " apart" : ""}; reference ${show(reference)}; ` +
				`change ${show(change)}; over unpacked ${over("reference")} to ${over("change")}`,
		);
	}
	console.log(`largest shift of unchanged code: ${Math.exp(control).toFixed(3)}`);
}
