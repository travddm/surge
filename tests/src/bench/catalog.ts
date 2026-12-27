//!optimize 2
import type { Fixture } from "./adapter";
import { blinkBooleans, blinkEntities } from "./fixtures/blink-benches";
import {
	cframeArray,
	cframeArrayAxisAngle,
	cframeArrayPackedAligned,
	cframeArrayPackedArbitrary,
	cframeArrayQuantized,
} from "./fixtures/cframes";
import { enumHeavy } from "./fixtures/enum-heavy";
import { guardedUnion } from "./fixtures/guarded-union";
import { idSet } from "./fixtures/id-set";
import { instanceRefs } from "./fixtures/instance-refs";
import { largeArray } from "./fixtures/large-array";
import { largeRecord } from "./fixtures/large-record";
import { layout } from "./fixtures/layout";
import { leaderboard } from "./fixtures/leaderboard";
import { nestedArrays } from "./fixtures/nested-arrays";
import { nestedObject } from "./fixtures/nested-object";
import { packedStruct, unpackedStruct } from "./fixtures/packed-struct";
import { sequences } from "./fixtures/sequences";
import { smallFlatStruct } from "./fixtures/small-flat-struct";
import { sparseUpdates } from "./fixtures/sparse-updates";
import { stringHeavy } from "./fixtures/string-heavy";
import { taggedUnion } from "./fixtures/tagged-union";
import { tree } from "./fixtures/tree";
import { tupleRest } from "./fixtures/tuple-rest";
import { tuples } from "./fixtures/tuples";
import { wideStruct } from "./fixtures/wide-struct";

/**
 * The one fixture catalog both benchmark tiers read: the size run under Lune
 * (size.ts) and the speed run under real Roblox (speed.spec.ts). The rows are
 * section 3 of docs/specs/benchmark-harness.md. Each library's adapter
 * drives this same catalog, so a size delta between two libraries is a format
 * difference and nothing else.
 */
export const CATALOG: ReadonlyArray<Fixture> = [
	smallFlatStruct,
	nestedObject,
	wideStruct,
	largeArray,
	nestedArrays,
	tuples,
	tupleRest,
	largeRecord,
	idSet,
	stringHeavy,
	leaderboard,
	sparseUpdates,
	enumHeavy,
	taggedUnion,
	guardedUnion,
	tree,
	instanceRefs,
	unpackedStruct,
	packedStruct,
	cframeArray,
	cframeArrayPackedAligned,
	cframeArrayPackedArbitrary,
	cframeArrayAxisAngle,
	cframeArrayQuantized,
	layout,
	sequences,
	blinkBooleans,
	blinkEntities,
];
