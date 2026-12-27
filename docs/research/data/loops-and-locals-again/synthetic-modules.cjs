// synthetic-modules.cjs <out dir>: the written modules of synthetic-limits.tsv.
const fs = require("fs"),
	d = process.argv[2] + "/";
const w = (n, b) => fs.writeFileSync(d + n + ".luau", "--!optimize 2\nreturn function(f, t)\n" + b + "\nend\n");
const R = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join("\n");
const J = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(", ");
for (const n of [150, 190, 195, 196, 197, 198, 199, 200, 201, 205, 220, 250, 300])
	w(
		"live_" + n,
		R(n, (i) => `local a${i} = f(${i})`) +
			`\nt[1] = { ${J(n, (i) => `a${i}`)} }\nt[2] = { ${J(n, (i) => `a${i}`)} }`,
	);
for (const n of [150, 199, 201, 250, 300, 1000, 3000])
	w(
		"dead_" + n,
		R(n, (i) => `local a${i} = f(${i})\nt[${i + 1}] = a${i}`),
	);
for (const n of [150, 199, 201, 250, 300, 1000, 3000])
	w(
		"const_" + n,
		R(n, (i) => `local a${i} = ${i}`) +
			`\nt[1] = f(${J(Math.min(n, 100), (i) => `a${i}`)})\n` +
			R(n, (i) => `t[f(${i})] = a${i}`),
	);
for (const n of [150, 200, 240, 245, 250, 251, 252, 253, 254, 255, 256, 300])
	w("args_" + n, `t[1] = f(${J(n, (i) => `f(${i})`)})`);
// N live locals and a call of K arguments on top: the registers a function needs beyond its locals
for (const k of [30, 40, 50, 55, 56, 60, 70])
	w(
		"live190args_" + k,
		R(190, (i) => `local a${i} = f(${i})`) +
			`\nt[1] = f(${J(k, (i) => `f(${i})`)})\nt[2] = { ${J(190, (i) => `a${i}`)} }`,
	);
