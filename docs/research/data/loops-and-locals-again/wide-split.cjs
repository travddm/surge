// split.cjs <blocks probe dir> <flat probe dir> <out dir>: for each shape, a module whose serialize (w_) or
// deserialize (r_) is the flat build's and whose other function is the blocks build's.
const fs = require("fs"),
	path = require("path");
const [, , blocks, flat, out] = process.argv;
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
const cut = (s) => {
	const at = s.indexOf("\n\tdeserialize = function");
	const end = s.lastIndexOf("\n}\nreturn");
	if (at < 0 || end < 0) throw new Error("shape of module");
	const w = s.indexOf("\n\tserialize = function");
	return [s.slice(0, w), s.slice(w, at), s.slice(at, end), s.slice(end)];
};
for (const f of fs.readdirSync(flat)) {
	const b = cut(fs.readFileSync(path.join(blocks, f), "utf8")),
		a = cut(fs.readFileSync(path.join(flat, f), "utf8"));
	fs.writeFileSync(path.join(out, "w_" + f), a[0] + a[1] + b[2] + a[3]);
	fs.writeFileSync(path.join(out, "r_" + f), a[0] + b[1] + a[2] + a[3]);
}
