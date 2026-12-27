// Adds one environment switch per probe to a copy of the built transformer.
const fs = require("fs"),
	path = require("path");
const lib = process.argv[2];
function edit(file, pairs) {
	const p = path.join(lib, file);
	let s = fs.readFileSync(p, "utf8");
	for (const [a, b] of pairs) {
		if (s.split(a).length !== 2) throw new Error(`${file}: not exactly one match for ${a.slice(0, 60)}`);
		s = s.replace(a, () => b);
	}
	fs.writeFileSync(p, s);
}
edit("emit/constants.js", [
	["exports.LOCALS_BUDGET = 120;", "exports.LOCALS_BUDGET = Number(process.env.PROBE_BUDGET || 120);"],
]);
edit("emit/fold.js", [
	[
		"const body = t.isBlock(kept) ? kept : f.createBlock([kept], true);",
		"const body = process.env.PROBE_FOLD ? this.branch(statement.statement, undefined) : t.isBlock(kept) ? kept : f.createBlock([kept], true);",
	],
	[
		"const kept = this.substitute(statement.statement, unknown, false);",
		"const kept = process.env.PROBE_FOLD ? undefined : this.substitute(statement.statement, unknown, false);",
	],
]);
edit("emit/write.js", [
	[
		"    const count = writeCount(ctx, field.length, (_b = bound",
		`    if (process.env.PROBE_INDEX) {
        const len = (bound && bound.len) || bindLocal(ctx, "len", ctx.sizeOf(arr), out);
        writeCount(ctx, field.length, len, out);
        const i = ctx.fresh("i");
        const item = ctx.fresh("item");
        const read = f.createElementAccessExpression(arr, f.createBinaryExpression(i, ctx.ts_.SyntaxKind.MinusToken, ctx.num(1)));
        const body = [ctx.constStatement(item, ctx.castTo(read, (0, types_1.fieldToTypeNode)(ctx, field.element)))];
        writeElement(ctx, field.element, item, len, out, body);
        out.push(ctx.countedLoop(i, len, body));
        return;
    }
    const count = writeCount(ctx, field.length, (_b = bound`,
	],
]);
