// @effect-diagnostics nodeBuiltinImport:off globalTimers:off
// The persistent request/reply protocol uses a single duplex child with a per-request deadline.
import * as NodeChildProcess from "node:child_process";

import type { DesktopMacTextCorrectionInput } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as DesktopEnvironment from "../app/DesktopEnvironment.ts";

export class MacTextCorrection extends Context.Service<
  MacTextCorrection,
  {
    readonly correct: (input: DesktopMacTextCorrectionInput) => Effect.Effect<string | null>;
  }
>()("@t3tools/desktop/textCorrection/MacTextCorrection") {}

const REQUEST_DEADLINE_MS = 600;
const WORD = /^[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*$/u;

const make = Effect.gen(function* () {
  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const binary = environment.isPackaged
    ? environment.path.join(
        environment.resourcesPath,
        "mac-text-correction",
        "t3-mac-text-correction",
      )
    : environment.path.join(
        environment.rootDir,
        "native",
        "mac-text-correction",
        "build",
        environment.processArch,
        "t3-mac-text-correction",
      );
  const available =
    environment.platform === "darwin" &&
    (yield* fs.exists(binary).pipe(Effect.orElseSucceed(() => false)));

  type Child = NodeChildProcess.ChildProcessByStdio<
    NonNullable<NodeChildProcess.ChildProcess["stdin"]>,
    NonNullable<NodeChildProcess.ChildProcess["stdout"]>,
    null
  >;
  let child: Child | undefined;
  let pending: ((replacement: string | null) => void) | undefined;
  let output = "";

  function stop(worker: Child) {
    if (child !== worker) return;
    child = undefined;
    output = "";
    pending?.(null);
    worker.kill("SIGKILL");
  }

  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      if (child) stop(child);
    }),
  );

  const correct = (input: DesktopMacTextCorrectionInput) =>
    Effect.promise(async () => {
      const word = input.text.slice(-1 - input.wordLength, -1);
      if (
        !available ||
        pending ||
        !input.text.endsWith(" ") ||
        word.length !== input.wordLength ||
        !WORD.test(word)
      )
        return null;
      return new Promise<string | null>((resolve) => {
        try {
          if (!child) {
            const worker = NodeChildProcess.spawn(binary, [], {
              stdio: ["pipe", "pipe", "ignore"],
            });
            child = worker;
            worker.on("error", () => stop(worker));
            worker.on("close", () => stop(worker));
            worker.stdin.on("error", () => stop(worker));
            worker.stdout.on("error", () => stop(worker));
            worker.stdout.setEncoding("utf8").on("data", (chunk: string) => {
              if (child !== worker) return;
              output += chunk;
              if (!pending || output.length > 512) return stop(worker);
              const newline = output.indexOf("\n");
              if (newline < 0) return;
              if (newline !== output.length - 1) return stop(worker);
              try {
                const result: unknown = JSON.parse(output);
                output = "";
                pending(
                  typeof result === "string" && result.length <= 64 && WORD.test(result)
                    ? result
                    : null,
                );
              } catch {
                stop(worker);
              }
            });
          }
          const worker = child;
          const timer = setTimeout(() => stop(worker), REQUEST_DEADLINE_MS);
          pending = (result) => {
            clearTimeout(timer);
            pending = undefined;
            resolve(result === word ? null : result);
          };
          worker.stdin.write(JSON.stringify(input) + "\n");
        } catch {
          if (child) stop(child);
          resolve(null);
        }
      });
    });

  return MacTextCorrection.of({ correct });
});

export const layer = Layer.effect(MacTextCorrection, make);
