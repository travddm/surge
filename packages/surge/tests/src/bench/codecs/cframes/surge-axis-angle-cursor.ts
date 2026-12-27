//!native
//!optimize 2
import { createCursorCodec } from "@rbxts/surge";

import type { AxisAngleTransforms } from "./shapes";

export const cursorAxisAngleSerializer = createCursorCodec<AxisAngleTransforms>();
