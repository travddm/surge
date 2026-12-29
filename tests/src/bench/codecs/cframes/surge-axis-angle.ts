//!native
//!optimize 2
import { createCodec } from "@rbxts/surge";

import type { AxisAngleTransforms } from "./shapes";

export const axisAngleSerializer = createCodec<AxisAngleTransforms>();
