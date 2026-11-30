// One land-many run from its first read to its exit code, over injected gh, clock and output.
import { isRecord, parseJson, text } from "../../ci-watch/core/model.mjs";
import { Hung, makeCall } from "../../ci-watch/runtime/call.mjs";
import type { Call, Ctx, Deps } from "../../ci-watch/runtime/ports.mjs";
import { requiredChecks } from "../../ci-watch/runtime/prchecks.mjs";
import type { Config } from "../core/args.mjs";
import { exitLine, timeoutWhat } from "../core/lines.mjs";
import { round } from "./round.mjs";
import { Land } from "./state.mjs";
import { waitRound } from "./wait.mjs";

/** The repo gh names (GH_REPO selects another): `<owner>/<name>` and its default branch. */
async function repoView(
  call: Call,
): Promise<{ slug: string; branch: string } | undefined> {
  const r = await call("gh repo view", [
    "repo",
    "view",
    "--json",
    "nameWithOwner,defaultBranchRef",
  ]);
  const v = r.code === 0 ? parseJson(r.stdout) : undefined;
  const slug = isRecord(v) ? text(v.nameWithOwner) : "";
  const ref = isRecord(v) ? v.defaultBranchRef : undefined;
  const branch = isRecord(ref) ? text(ref.name) : "";
  return slug === "" || branch === "" ? undefined : { slug, branch };
}

const never = (): Promise<never> =>
  new Promise<never>(() => {
    // a halted run never makes another call
  });

export class LandMany {
  private land: Land | undefined;
  private halted = false;
  private readonly start: number;
  private readonly deadline: number;
  /** A gh call that never throws: one killed past its limit is a failure, which strikes like any other. */
  private readonly safe: Call;

  constructor(
    private readonly deps: Deps,
    private readonly config: Config,
  ) {
    this.start = deps.clock.now();
    this.deadline = this.start + config.timeout * 1000;
    const call = makeCall(deps, this.deadline);
    this.safe = async (label, args) => {
      try {
        return await call(label, args);
      } catch (e) {
        if (!(e instanceof Hung)) throw e;
        return {
          kind: "done",
          code: 1,
          stdout: "",
          stderr: `${label} did not return`,
        };
      }
    };
  }

  /** The exit code: 0 when every PR merged, 1 otherwise. */
  async run(): Promise<number> {
    const { deps, config } = this;
    const view = await repoView(this.safe);
    if (!view) {
      deps.err(`${deps.label}: gh repo view failed`);
      return 1;
    }
    const call: Ctx["call"] = async (label, args) =>
      this.halted ? never() : this.safe(label, args);
    // land-many's calls never end the run on a hang (a hang is a strike), so the after-outcome calls use the same one.
    const ctx: Ctx = {
      ...deps,
      start: this.start,
      deadline: this.deadline,
      call,
      extra: call,
    };
    const land = new Land(ctx, config, view.slug, view.branch);
    this.land = land;
    const required = requiredChecks(ctx.call, view.slug);
    for (;;) {
      await round(land, required);
      if (land.left === 0) return land.status;
      const left = Math.ceil((this.deadline - deps.clock.now()) / 1000);
      if (left <= 0) {
        for (const e of land.entries) {
          if (!e.done)
            await land.finish(e, timeoutWhat(config.timeout, e.last));
        }
        return land.status;
      }
      await waitRound(land, Math.min(config.interval, left));
    }
  }

  /**
   * Ends the run's calls and disarms every stack still armed for a PR not done, so it cannot land after the run
   * ended: one stderr line each.
   */
  async abort(): Promise<void> {
    this.halted = true;
    const land = this.land;
    if (!land) return;
    for (const e of land.entries) {
      if (e.done || e.sarm !== 2) continue;
      this.deps.err(exitLine(e.tgt, await land.disarm(e, this.safe)));
    }
  }
}
