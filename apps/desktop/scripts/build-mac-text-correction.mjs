import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

// oxlint-disable-next-line t3code/no-global-process-runtime -- The native bootstrap uses the host architecture by default.
const hostArch = process.arch;
// oxlint-disable-next-line t3code/no-global-process-runtime -- AppKit is available only on macOS.
const hostPlatform = process.platform;
const { values } = NodeUtil.parseArgs({
  options: { output: { type: "string" }, arch: { type: "string", default: hostArch } },
});

if (hostPlatform !== "darwin") {
  if (values.output !== undefined)
    throw new Error("The text correction helper must be built on macOS.");
} else {
  const targets = { arm64: ["arm64"], x64: ["x86_64"], universal: ["arm64", "x86_64"] }[
    values.arch
  ];
  if (targets === undefined) throw new Error(`Unsupported macOS architecture: ${values.arch}`);
  const root = NodeURL.fileURLToPath(
    new URL("../../../native/mac-text-correction/", import.meta.url),
  );
  const source = NodePath.join(root, "MacTextCorrection.swift");
  const output =
    values.output ?? NodePath.join(root, "build", values.arch, "t3-mac-text-correction");
  const current = NodeFS.statSync(output, { throwIfNoEntry: false });
  const modified = Math.max(
    NodeFS.statSync(source).mtimeMs,
    NodeFS.statSync(import.meta.filename).mtimeMs,
  );
  if (!current || current.mtimeMs < modified) {
    NodeFS.mkdirSync(NodePath.dirname(output), { recursive: true });
    const temporary = `${output}.${process.pid}.tmp`;
    const slices = targets.map((target) => `${temporary}.${target}`);
    try {
      for (const [index, target] of targets.entries()) {
        NodeChildProcess.execFileSync(
          "xcrun",
          [
            "swiftc",
            "-O",
            "-swift-version",
            "5",
            "-parse-as-library",
            // Avoid linking compatibility archives absent from arm64-only host toolchains.
            "-runtime-compatibility-version",
            "none",
            "-target",
            `${target}-apple-macos12.0`,
            source,
            "-o",
            slices[index],
          ],
          { stdio: "inherit" },
        );
      }
      NodeChildProcess.execFileSync("xcrun", ["lipo", "-create", ...slices, "-output", temporary], {
        stdio: "inherit",
      });
      NodeFS.renameSync(temporary, output);
    } catch (cause) {
      if (values.output !== undefined)
        throw new Error("Could not build the macOS text correction helper.", { cause });
      console.warn(
        "Skipping the macOS text correction helper; composer autocorrect is unavailable in this build.",
      );
    } finally {
      for (const file of [temporary, ...slices]) NodeFS.rmSync(file, { force: true });
    }
  }
}
