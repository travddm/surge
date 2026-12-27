// node analyze.cjs <run>...: reads trials.tsv beside it by the rules of readings.txt.
// A run of 16 processes is read by the interval of its median, any other by the band of its reference copies.
const fs = require("fs");
const path = require("path");

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	const middle = sorted.length >> 1;
	return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const REFERENCES = { catalog: ["ref", "ref2"], wide: ["blocks", "blocks2"] };
const PROBES = { catalog: ["fold", "index"], wide: ["flat"] };

const runs = {};
for (const line of fs.readFileSync(path.join(__dirname, "trials.tsv"), "utf8").trim().split("\n").slice(1)) {
	const [run, process, rows, row, half, column, trials] = line.split("\t");
	const cell = ((runs[run] ??= {})[[rows, row, half].join("\t")] ??= []);
	(cell[process - 1] ??= {})[column] = median(trials.split(" ").map(Number));
}

for (const name of process.argv.slice(2)) {
	const cells = Object.entries(runs[name]).map(([key, processes]) => {
		const [rows, row, half] = key.split("\t");
		const [a, b] = REFERENCES[rows];
		return {
			rows,
			row,
			half,
			processes,
			copies: processes.map((p) => p[b] / p[a]),
			reference: processes.map((p) => (p[a] + p[b]) / 2),
		};
	});
	const count = cells[0].processes.length;
	const byMedian = count === 16;
	console.log(`# ${name}, ${count} processes`);
	const bounds = {};
	for (const group of new Set(cells.map((c) => `${c.rows} ${c.half}`))) {
		const members = cells.filter((c) => `${c.rows} ${c.half}` === group);
		const values = members.flatMap((c) => (byMedian ? [median(c.copies)] : c.copies));
		const reach = Math.max(...values.map((v) => Math.abs(v - 1)));
		bounds[group] = byMedian ? [1 - reach, 1 + reach] : [Math.min(...values), Math.max(...values)];
		console.log(`copies\t${group}\t${bounds[group].map((v) => v.toFixed(3)).join("\t")}\tcells ${members.length}`);
	}
	const drift = cells[0].processes.map((_, i) =>
		cells.flatMap((c) =>
			Object.keys(c.processes[i])
				.filter((column) => !REFERENCES[c.rows].includes(column) && !PROBES[c.rows].includes(column))
				.map((column) => c.processes[i][column] / median(c.processes.map((p) => p[column]))),
		),
	);
	console.log(
		`controls, median for each process\t${drift.map((d) => median(d).toFixed(3)).join(" ")}\tcells ${drift[0].length}`,
	);
	const controlCells = drift.flat().sort((a, b) => a - b);
	console.log(
		`controls, quartiles over cells and processes\t${[0.25, 0.75].map((q) => controlCells[Math.floor(q * controlCells.length)].toFixed(3)).join(" ")}`,
	);
	console.log("probe\trow\thalf\treference/s\tmedian\tlow\thigh\tmoved");
	for (const c of cells) {
		for (const probe of PROBES[c.rows]) {
			if (c.processes[0][probe] === undefined) continue;
			const ratios = c.processes.map((p, i) => p[probe] / c.reference[i]).sort((a, b) => a - b);
			const [low, high] = byMedian ? [ratios[3], ratios[12]] : [ratios[0], ratios[count - 1]];
			const [bottom, top] = bounds[`${c.rows} ${c.half}`];
			const moved = high < bottom ? "slower" : low > top ? "faster" : "";
			console.log(
				[
					probe,
					c.row,
					c.half,
					Math.round(median(c.reference)),
					...[median(ratios), low, high].map((v) => v.toFixed(3)),
					moved,
				].join("\t"),
			);
		}
	}
}
