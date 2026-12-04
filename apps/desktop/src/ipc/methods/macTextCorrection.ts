import { DesktopMacTextCorrectionInputSchema } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as MacTextCorrection from "../../textCorrection/MacTextCorrection.ts";
import * as IpcChannels from "../channels.ts";
import type { DesktopIpcMethod } from "../DesktopIpc.ts";

const decodeInput = Schema.decodeUnknownOption(DesktopMacTextCorrectionInputSchema);

export const macTextCorrection: DesktopIpcMethod<never, MacTextCorrection.MacTextCorrection> = {
  channel: IpcChannels.MAC_TEXT_CORRECTION_CHANNEL,
  handler: Effect.fn("desktop.ipc.macTextCorrection")(function* (raw) {
    // Do not surface schema errors that could contain a snippet of the draft.
    const input = decodeInput(raw);
    if (Option.isNone(input)) return null;
    return yield* (yield* MacTextCorrection.MacTextCorrection).correct(input.value);
  }),
};
