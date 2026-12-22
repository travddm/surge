//!optimize 2
import { Assert, Fact } from "@rbxts/runit";
import { DataType, createCodec, createCursor, createCursorCodec, createSerializer } from "@rbxts/surge";

import { difference, hex } from "../support";

// `DataType.Guarded<T, K>` and the `guards` option (Runtime API 3.20 in
// docs/specs/runtime-api.md): a caller's guard, named at a position, that
// `readChecks` runs on each value `deserialize` reads there and `writeChecks`
// on each value `serialize` is given there. It changes no byte.

/** The keys of the guards called since the last {@link takeCalls}, in call order. */
let calls = new Array<string>();

function takeCalls(): string {
	const taken = calls.join(",");
	calls = [];
	return taken;
}

/** A guard that records its key on each call, then admits what `admit` does. */
function logged<T>(key: string, admit: (value: T) => boolean): (value: T) => boolean {
	return (value) => {
		calls.push(key);
		return admit(value);
	};
}

type Name = DataType.Guarded<string, "name">;

// Sized exactly (Transformer 5.20 in docs/specs/transformer.md): strings, a
// width and an array of strings.
interface Profile {
	name: Name;
	level: DataType.Guarded<DataType.u8, "level">;
	aliases: Array<Name>;
}
interface PlainProfile {
	name: string;
	level: DataType.u8;
	aliases: Array<string>;
}

const profileGuards = {
	name: logged<string>("name", (name) => name !== "bad"),
	level: logged<number>("level", (level) => level < 100),
};
const plainProfile = createCodec<PlainProfile>();
const profileUnchecked = createCodec<Profile>();
const profile = createCodec<Profile>({
	readChecks: true,
	writeChecks: true,
	guards: {
		name: (name) => profileGuards.name(name),
		level: (level) => profileGuards.level(level),
	},
});
const profileReadOnly = createCodec<Profile>({
	readChecks: true,
	guards: { name: (name) => profileGuards.name(name), level: (level) => profileGuards.level(level) },
});
const profileWriteOnly = createCodec<Profile>({
	writeChecks: true,
	guards: { name: (name) => profileGuards.name(name), level: (level) => profileGuards.level(level) },
});
const profileCursor = createCursorCodec<Profile>({
	readChecks: true,
	writeChecks: true,
	guards: { name: (name) => profileGuards.name(name), level: (level) => profileGuards.level(level) },
});

// Written on the scratch buffer: a `Map` and a recursion helper are not sized
// ahead of the result.
interface Node {
	label: Name;
	children: Array<Node>;
}
interface Scratch {
	scores: Map<string, DataType.Guarded<number, "score">>;
	tree: Node;
}
const scratch = createSerializer<Scratch>({
	writeChecks: true,
	guards: {
		name: logged("name", (name) => name !== "bad"),
		score: logged("score", (score) => score >= 0),
	},
});
const scratchCodec = createCodec<Scratch>({
	readChecks: true,
	guards: {
		name: logged("name", (name) => name !== "bad"),
		score: logged("score", (score) => score >= 0),
	},
});

// The positions a guarded value can take besides a property: a union
// variant, an optional, and the bits of a packed region, which a packed
// `boolean`, a packed optional and a two-variant tagged union's tag are.
interface Positions {
	either: Name | number;
	maybe?: DataType.Guarded<DataType.u16, "maybe">;
	flags: DataType.Packed<{
		on: DataType.Guarded<boolean, "on">;
		flag?: DataType.Guarded<boolean, "flag">;
		pick: DataType.Guarded<{ kind: "a" } | { kind: "b"; n: DataType.u8 }, "pick">;
	}>;
}
const positionGuards = {
	name: logged<string>("name", (name) => name !== "bad"),
	maybe: logged<number>("maybe", (maybe) => maybe !== 13),
	on: logged<boolean>("on", (on) => on),
	flag: logged<boolean>("flag", (flag) => flag),
	pick: logged<{ kind: "a" } | { kind: "b"; n: number }>("pick", (pick) => pick.kind === "a" || pick.n < 10),
};
const positions = createCodec<Positions>({
	readChecks: true,
	writeChecks: true,
	guards: {
		name: (value) => positionGuards.name(value),
		maybe: (value) => positionGuards.maybe(value),
		on: (value) => positionGuards.on(value),
		flag: (value) => positionGuards.flag(value),
		pick: (value) => positionGuards.pick(value),
	},
});
const positionsUnchecked = createCodec<Positions>();

interface Nested {
	text: DataType.Guarded<DataType.Guarded<string, "inner">, "outer">;
}
const nested = createCodec<Nested>({
	readChecks: true,
	writeChecks: true,
	guards: { inner: logged("inner", () => true), outer: logged("outer", () => true) },
});

interface Ordered {
	first: DataType.Guarded<string, "first">;
	second: DataType.Guarded<string, "second">;
}
const orderedWriter = createCodec<Ordered>();
const ordered = createCodec<Ordered>({
	readChecks: true,
	guards: { first: logged("first", (text) => text !== "bad"), second: logged("second", () => true) },
});

// A type that extends a guarded one keeps the properties it adds.
interface User {
	name: string;
}
interface Admin extends DataType.Guarded<User, "user"> {
	role: string;
}
const admin = createCodec<{ admin: Admin }>({
	readChecks: true,
	writeChecks: true,
	guards: { user: logged("user", (user) => user.name !== "") },
});

// An intersection that merges into a property of a guarded type, and one
// that distributes over a guarded union, keep what they add.
interface Player {
	name: string;
	profile: { level: DataType.u8 };
}
type RichPlayer = DataType.Guarded<Player, "player"> & { profile: { coins: DataType.u16 } };
const richPlayer = createCodec<{ player: RichPlayer }>({
	readChecks: true,
	writeChecks: true,
	guards: { player: logged("player", (player) => player.name !== "") },
});
interface Move {
	kind: "move";
	x: DataType.u8;
}
interface Chat {
	kind: "chat";
	text: string;
}
type Msg = DataType.Guarded<Move | Chat, "msg"> & { seq: DataType.u16 };
const msg = createCodec<{ msg: Msg }>({
	readChecks: true,
	writeChecks: true,
	guards: { msg: logged("msg", (value) => value.kind === "chat" || value.x < 10) },
});

// A recursive count brand over a guarded array: a recursion helper.
type Rows = DataType.Length<DataType.Guarded<Array<Rows>, "rows">, DataType.u8>;
const rows = createCodec<{ rows: Rows }>({
	readChecks: true,
	writeChecks: true,
	guards: { rows: logged("rows", (list) => list.size() < 4) },
});

// A guard written in a method, which uses the instance it was made by.
class Limited {
	public constructor(private readonly longest: number) {}

	public codec() {
		return createCodec<{ name: Name }>({
			readChecks: true,
			guards: { name: (name) => name.size() <= this.longest },
		});
	}
}
const plainName = createCodec<{ name: string }>();

// Positions the walk builds itself: an opaque member of a union, which the
// blob channel passes through, the element of a packed `Set`, and one
// variant of a tagged union.
interface Opaque {
	target: DataType.Guarded<BasePart, "part"> | Vector3;
}
const opaqueUnchecked = createCodec<Opaque>();
const opaque = createCodec<Opaque>({
	readChecks: true,
	writeChecks: true,
	guards: { part: logged("part", (part) => part.Name !== "bad") },
});

interface Perms {
	flags: DataType.Packed<{ perms: Set<DataType.Guarded<"kick" | "ban", "perm">> }>;
}
const permsUnchecked = createCodec<Perms>();
const perms = createCodec<Perms>({
	readChecks: true,
	writeChecks: true,
	guards: { perm: logged("perm", (perm) => perm !== "ban") },
});

interface Variant {
	pick: DataType.Guarded<{ kind: "a"; n: DataType.u8 }, "variant"> | { kind: "b" };
}
const plainVariant = createCodec<{ pick: { kind: "a"; n: DataType.u8 } | { kind: "b" } }>();
const variant = createCodec<Variant>({
	readChecks: true,
	writeChecks: true,
	guards: { variant: logged("variant", (pick) => pick.n < 10) },
});

/** The message of a call that raised, or `undefined` if it returned. */
function rejection(run: () => unknown): string | undefined {
	const [ok, err] = pcall(run);
	return ok ? undefined : tostring(err);
}

/** Asserts that `run` raised the package's error for `key`'s guard on `side`. */
function assertGuardRejected(side: "serialize" | "deserialize", key: string, run: () => unknown): void {
	const message = rejection(run);
	Assert.equal(
		side === "serialize"
			? `@rbxts/surge: serialize given a value its "${key}" guard rejects`
			: `@rbxts/surge: deserialize read a value its "${key}" guard rejects`,
		message,
	);
}

function profileValue(): Profile {
	return { name: "ada", level: 7, aliases: ["a", "b"] };
}

function positionsValue(): Positions {
	return { either: "ada", maybe: 2, flags: { on: true, flag: true, pick: { kind: "b", n: 3 } } };
}

class GuardsTest {
	// A guard changes no byte, whatever the flags.
	@Fact
	public writesTheBytesOfTheUnbrandedType(): void {
		const value = profileValue();
		const plain = hex(plainProfile.serialize(value));
		Assert.equal(plain, hex(profileUnchecked.serialize(value)));
		Assert.equal(plain, hex(profile.serialize(value)));
		Assert.undefined(difference(value, profile.deserialize(profile.serialize(value))));
		takeCalls();
	}

	@Fact
	public readRejectsAValueItsGuardRejects(): void {
		const bytes = profileUnchecked.serialize({ name: "bad", level: 7, aliases: [] });
		assertGuardRejected("deserialize", "name", () => profile.deserialize(bytes));
		const high = profileUnchecked.serialize({ name: "ada", level: 200, aliases: [] });
		assertGuardRejected("deserialize", "level", () => profile.deserialize(high));
		takeCalls();
	}

	// A rejected value stops the read: nothing after it is read or guarded.
	@Fact
	public readRejectsBeforeReadingFurther(): void {
		const bytes = orderedWriter.serialize({ first: "bad", second: "fine" });
		takeCalls();
		assertGuardRejected("deserialize", "first", () => ordered.deserialize(bytes));
		Assert.equal("first", takeCalls());
		ordered.deserialize(orderedWriter.serialize({ first: "fine", second: "fine" }));
		Assert.equal("first,second", takeCalls());
	}

	// Rejected on each of the three write paths: sized exactly, on the scratch
	// buffer, and into a cursor.
	@Fact
	public writeRejectsAValueItsGuardRejects(): void {
		assertGuardRejected("serialize", "name", () => profile.serialize({ name: "bad", level: 1, aliases: [] }));
		assertGuardRejected("serialize", "name", () => profile.serialize({ name: "ada", level: 1, aliases: ["bad"] }));
		assertGuardRejected("serialize", "level", () => profile.serialize({ name: "ada", level: 100, aliases: [] }));
		assertGuardRejected("serialize", "name", () =>
			scratch({ scores: new Map(), tree: { label: "root", children: [{ label: "bad", children: [] }] } }),
		);
		assertGuardRejected("serialize", "score", () =>
			scratch({ scores: new Map([["x", -1]]), tree: { label: "root", children: [] } }),
		);
		assertGuardRejected("serialize", "name", () =>
			profileCursor.serialize(createCursor(), { name: "bad", level: 1, aliases: [] }),
		);
		takeCalls();
	}

	@Fact
	public aGuardRunsOnlyUnderTheFlagOfItsSide(): void {
		const value = profileValue();
		takeCalls();
		const bytes = profileReadOnly.serialize(value);
		Assert.equal("", takeCalls());
		profileReadOnly.deserialize(bytes);
		Assert.equal(4, takeCalls().split(",").size());
		profileWriteOnly.serialize(value);
		Assert.equal(4, takeCalls().split(",").size());
		profileWriteOnly.deserialize(bytes);
		Assert.equal("", takeCalls());
	}

	// Once per guarded value on each path, though `serialize` reads a value
	// twice where it sizes it first.
	@Fact
	public callsEachGuardOncePerValue(): void {
		const value = profileValue();
		takeCalls();
		const bytes = profile.serialize(value);
		Assert.equal(4, takeCalls().split(",").size());
		profile.deserialize(bytes);
		Assert.equal(4, takeCalls().split(",").size());

		const cursor = createCursor();
		profileCursor.serialize(cursor, value);
		Assert.equal(4, takeCalls().split(",").size());
		Assert.undefined(difference(value, profileCursor.deserialize(createCursor(cursor.buffer, cursor.blobs))));
		Assert.equal(4, takeCalls().split(",").size());

		const tree: Scratch = {
			scores: new Map([
				["x", 1],
				["y", 2],
			]),
			tree: { label: "root", children: [{ label: "leaf", children: [] }] },
		};
		const written = scratch(tree);
		Assert.equal(4, takeCalls().split(",").size());
		Assert.undefined(difference(tree, scratchCodec.deserialize(written)));
		Assert.equal(4, takeCalls().split(",").size());
	}

	@Fact
	public guardsAUnionVariantAnOptionalAndPackedBits(): void {
		const value = positionsValue();
		takeCalls();
		Assert.undefined(difference(value, positions.deserialize(positions.serialize(value))));
		const both = takeCalls().split(",");
		for (const key of ["name", "maybe", "on", "flag", "pick"]) {
			Assert.equal(2, both.filter((called) => called === key).size());
		}

		// An absent optional, and a variant that is not the guarded one, call nothing.
		const sparse: Positions = { either: 4, flags: { on: true, pick: { kind: "a" } } };
		Assert.undefined(difference(sparse, positions.deserialize(positions.serialize(sparse))));
		Assert.equal("on,pick,on,pick", takeCalls());

		const rejected: Array<[string, Positions]> = [
			["name", { ...value, either: "bad" }],
			["maybe", { ...value, maybe: 13 }],
			["on", { ...value, flags: { ...value.flags, on: false } }],
			["flag", { ...value, flags: { ...value.flags, flag: false } }],
			["pick", { ...value, flags: { ...value.flags, pick: { kind: "b", n: 50 } } }],
		];
		for (const [key, bad] of rejected) {
			assertGuardRejected("serialize", key, () => positions.serialize(bad));
			const bytes = positionsUnchecked.serialize(bad);
			assertGuardRejected("deserialize", key, () => positions.deserialize(bytes));
		}
		takeCalls();
	}

	@Fact
	public guardsAnOpaqueMemberOfAUnion(): void {
		const part = new Instance("Part");
		takeCalls();
		Assert.equal(part, opaque.deserialize(opaque.serialize({ target: part })).target);
		Assert.equal("part,part", takeCalls());
		const vector = new Vector3(1, 2, 3);
		Assert.equal(vector, opaque.deserialize(opaque.serialize({ target: vector })).target);
		Assert.equal("", takeCalls());

		part.Name = "bad";
		assertGuardRejected("serialize", "part", () => opaque.serialize({ target: part }));
		const payload = opaqueUnchecked.serialize({ target: part });
		assertGuardRejected("deserialize", "part", () => opaque.deserialize(payload));
		takeCalls();
	}

	// Once for each member present, on both sides.
	@Fact
	public guardsEachMemberOfAPackedSet(): void {
		const value: Perms = { flags: { perms: new Set(["kick"]) } };
		takeCalls();
		Assert.undefined(difference(value, perms.deserialize(perms.serialize(value))));
		Assert.equal("perm,perm", takeCalls());

		const bad: Perms = { flags: { perms: new Set(["kick", "ban"]) } };
		assertGuardRejected("serialize", "perm", () => perms.serialize(bad));
		const bytes = permsUnchecked.serialize(bad);
		assertGuardRejected("deserialize", "perm", () => perms.deserialize(bytes));
		takeCalls();
	}

	// The variant keeps the bytes of the unbranded union, and the other
	// variant calls nothing.
	@Fact
	public guardsOneVariantOfATaggedUnion(): void {
		const value: Variant = { pick: { kind: "a", n: 3 } };
		Assert.equal(hex(plainVariant.serialize(value)), hex(variant.serialize(value)));
		takeCalls();
		Assert.undefined(difference(value, variant.deserialize(variant.serialize(value))));
		Assert.equal("variant,variant", takeCalls());
		const other: Variant = { pick: { kind: "b" } };
		Assert.undefined(difference(other, variant.deserialize(variant.serialize(other))));
		Assert.equal("", takeCalls());

		const bad: Variant = { pick: { kind: "a", n: 50 } };
		assertGuardRejected("serialize", "variant", () => variant.serialize(bad));
		const bytes = plainVariant.serialize(bad);
		assertGuardRejected("deserialize", "variant", () => variant.deserialize(bytes));
		takeCalls();
	}

	@Fact
	public keepsThePropertiesATypeAddsToAGuardedOne(): void {
		const value = { admin: { name: "ada", role: "owner" } };
		takeCalls();
		Assert.undefined(difference(value, admin.deserialize(admin.serialize(value))));
		Assert.equal("user,user", takeCalls());
	}

	@Fact
	public keepsWhatAnIntersectionMergesIntoAGuardedType(): void {
		const value = { player: { name: "ada", profile: { level: 3, coins: 40 } } };
		takeCalls();
		Assert.undefined(difference(value, richPlayer.deserialize(richPlayer.serialize(value))));
		Assert.equal("player,player", takeCalls());
	}

	@Fact
	public keepsWhatAnIntersectionAddsToAGuardedUnion(): void {
		const move = { msg: { kind: "move" as const, x: 3, seq: 7 } };
		const chat = { msg: { kind: "chat" as const, text: "hi", seq: 8 } };
		takeCalls();
		Assert.undefined(difference(move, msg.deserialize(msg.serialize(move))));
		Assert.undefined(difference(chat, msg.deserialize(msg.serialize(chat))));
		Assert.equal("msg,msg,msg,msg", takeCalls());
		assertGuardRejected("serialize", "msg", () => msg.serialize({ msg: { kind: "move", x: 50, seq: 1 } }));
	}

	// Once per value of a recursive type: at each call of its helper, not
	// again inside it.
	@Fact
	public callsTheGuardOfARecursiveTypeOncePerValue(): void {
		const value: { rows: Rows } = { rows: [[], [[]]] };
		takeCalls();
		const bytes = rows.serialize(value);
		Assert.equal(4, takeCalls().split(",").size());
		Assert.undefined(difference(value, rows.deserialize(bytes)));
		Assert.equal(4, takeCalls().split(",").size());
	}

	@Fact
	public runsAGuardWithTheThisOfItsMethod(): void {
		const codec = new Limited(3).codec();
		Assert.equal("abc", codec.deserialize(codec.serialize({ name: "abc" })).name);
		const long = plainName.serialize({ name: "abcd" });
		assertGuardRejected("deserialize", "name", () => codec.deserialize(long));
	}

	@Fact
	public runsTheInnerGuardFirst(): void {
		takeCalls();
		const bytes = nested.serialize({ text: "x" });
		Assert.equal("inner,outer", takeCalls());
		nested.deserialize(bytes);
		Assert.equal("inner,outer", takeCalls());
	}
}

export = GuardsTest;
