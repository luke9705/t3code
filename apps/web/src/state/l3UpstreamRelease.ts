import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import { FetchHttpClient, HttpClient } from "effect/http";
import { Atom } from "effect/reactivity";

export const T3_UPSTREAM_REPOSITORY = "https://github.com/pingdotgg/t3code";
// Last upstream release covered by L3’s review and port; the commit is the next review’s starting point.
export const L3_UPSTREAM_BASELINE = {
  version: "v0.1.13",
  commit: "bc0f04da94f64b5e487c598761a43b4cf06b2ac9",
};

const checkUpstreamRelease = Effect.gen(function* () {
  const response = yield* HttpClient.get(
    "https://api.github.com/repos/pingdotgg/t3code/releases/latest",
  );
  if (response.status !== 200) return undefined;
  const release = yield* response.json;
  if (
    typeof release !== "object" ||
    release === null ||
    !("tag_name" in release) ||
    typeof release.tag_name !== "string" ||
    !/^v\d+\.\d+\.\d+$/.test(release.tag_name)
  ) {
    return undefined;
  }
  return compareSemverVersions(release.tag_name, L3_UPSTREAM_BASELINE.version) > 0
    ? release.tag_name
    : null;
}).pipe(
  Effect.provideService(FetchHttpClient.RequestInit, { credentials: "omit" }),
  // GitHub's CORS policy does not allow trace headers on renderer requests.
  Effect.provideService(HttpClient.TracerPropagationEnabled, false),
  Effect.provide(FetchHttpClient.layer),
  Effect.timeout("10 seconds"),
  Effect.orElseSucceed(() => undefined),
);

export const l3UpstreamReleaseAtom = Atom.make(
  Stream.fromEffectSchedule(checkUpstreamRelease, Schedule.spaced("1 hour")).pipe(
    Stream.filter((release) => release !== undefined),
  ),
  { initialValue: null },
).pipe(Atom.keepAlive, Atom.withLabel("l3:upstream-release"));
