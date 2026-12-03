// opencode 2 TUI plugin: sounds' turn and context alerts on opencode's events (https://opencode.ai/docs/build/plugins/cli/).
// It runs in the terminal client, which owns the terminal and the toasts; the server has neither. When a turn ends it
// plays the default clip for how it ended (macOS only) and shows the notices as toasts; a permission prompt, a question
// form and a finished main turn ring the terminal bell. The context is the last step's tokens over the model's context
// limit. scripts/install.mjs writes a `tui.js` stub that re-exports the definition; `opencode run` has no TUI, so no
// sounds.
import { type AlertLevels, CLIPS, settle } from "../core/alerts.mjs";
import { afplay, bell as ring } from "./play.mjs";
import type {
  OpencodeDependencies,
  OpencodeEventData,
  OpencodeTuiContext,
} from "./types.mjs";

export interface SoundsDefinition {
  id: string;
  setup(context: OpencodeTuiContext): () => void;
}

/** The opencode sounds TUI plugin definition. */
export const soundsDefinition = (
  deps: OpencodeDependencies = {},
): SoundsDefinition => ({
  id: "giocaizzi.sounds",
  setup(context) {
    const play = deps.play ?? afplay;
    const bell = deps.bell ?? ring;
    const now = deps.now ?? Date.now;
    const started = new Map<string, number>(); // sessionID -> when its turn started
    const last = new Map<string, OpencodeEventData>(); // sessionID -> its last step's model and tokens
    const models = new Map<string, OpencodeEventData["model"]>(); // sessionID -> the model of its running step
    const levels = new Map<string, AlertLevels>(); // sessionID -> context levels raised so far
    const children = new Set<string>(); // subagent sessions
    const location = context.location ?? context.data.location.default();
    let synced: Promise<unknown> | undefined;
    const limitOf = async (
      model: OpencodeEventData["model"],
    ): Promise<number | undefined> => {
      synced ??= context.data.location.model.sync(location).catch(() => null);
      await synced;
      return (context.data.location.model.list(location) ?? []).find(
        (m) => m.providerID === model?.providerID && m.id === model.id,
      )?.limit?.context;
    };

    const needsInput = (): void => {
      const clip = CLIPS.soundNeedsInput;
      if (clip !== null) play(clip);
      bell();
    };
    const end = async (
      id: string,
      how: { aborted?: boolean; error?: boolean },
    ): Promise<void> => {
      const step = last.get(id);
      const t = step?.tokens;
      const limit = step ? await limitOf(step.model) : undefined;
      const used = t
        ? t.input + t.output + t.reasoning + t.cache.read + t.cache.write
        : 0;
      const result = settle({
        durationMs: now() - (started.get(id) ?? now()),
        aborted: how.aborted === true,
        error: how.error === true,
        agentId: children.has(id) ? id : undefined,
        pct: limit ? Math.round((used / limit) * 100) : null,
        before: levels.get(id) ?? {},
      });
      levels.set(id, result.now);
      for (const clip of result.clips) play(clip);
      if (!children.has(id) && !how.aborted) bell();
      for (const message of result.notices) {
        try {
          context.ui.toast.show({ message, variant: "info" });
        } catch {
          // a toast that fails never stops the sounds
        }
      }
    };

    const handlers: Record<string, (d: OpencodeEventData) => unknown> = {
      "permission.asked": needsInput,
      "form.created": needsInput,
      "session.created": (d) => {
        if (d.parentID && d.sessionID) children.add(d.sessionID);
      },
      "session.execution.started": (d) => {
        if (d.sessionID) started.set(d.sessionID, now());
      },
      "session.step.started": (d) => {
        if (d.sessionID) models.set(d.sessionID, d.model);
      },
      "session.step.ended": (d) => {
        if (d.sessionID)
          last.set(d.sessionID, { ...d, model: models.get(d.sessionID) });
      },
      "session.execution.succeeded": (d) => d.sessionID && end(d.sessionID, {}),
      "session.execution.failed": (d) =>
        d.sessionID && end(d.sessionID, { error: true }),
      "session.execution.interrupted": (d) =>
        d.sessionID && end(d.sessionID, { aborted: true }),
    };
    const offs = Object.entries(handlers).map(([type, handle]) =>
      context.data.on(type, (event) => {
        void Promise.resolve()
          .then(() => handle(event.data ?? {}))
          .catch(() => {
            // a sound never fails the client
          });
      }),
    );
    return () => {
      for (const off of offs) off();
    };
  },
});
