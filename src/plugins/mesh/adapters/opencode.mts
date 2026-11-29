// opencode 2 plugin: joins the mesh when the plugin loads (opencode has no session-quit event, so the process exit
// removes the entry) and hands peer mail to the model: the `prompt` hook puts it ahead of the user's text (persisted
// with the message), the `context` hook appends mail that arrives mid-turn to the next model request as a message (a system part was
// delivered but the model did not read it). One entry per
// opencode process; subagent sessions share it. opencode 2 reads the default export's `id` and `setup(ctx)`; opencode 1
// plugins do not load there and this one does not load on opencode 1 (the harness's opencode support is version 2).

import { InProcessSession, type InProcessDeps } from "./inprocess.mjs";

export interface PromptEvent {
  prompt: { text: string };
}

export interface ContextEvent {
  messages: { role: string; content: { type: "text"; text: string }[] }[];
}

/** What opencode hands `setup`: only the parts this plugin uses. */
export interface SetupContext {
  location: { directory: string };
  session: {
    hook(
      name: "prompt",
      callback: (event: PromptEvent) => void,
    ): Promise<unknown>;
    hook(
      name: "context",
      callback: (event: ContextEvent) => void,
    ): Promise<unknown>;
  };
}

export interface MeshDefinition {
  id: string;
  setup(ctx: SetupContext): Promise<void>;
}

/** The opencode mesh plugin definition. */
export const meshDefinition = (deps: InProcessDeps = {}): MeshDefinition => ({
  id: "giocaizzi.mesh",
  async setup(ctx) {
    const session = new InProcessSession("opencode", deps);
    session.start(ctx.location.directory);
    await ctx.session.hook("prompt", (event) => {
      const mail = session.receive("prompt");
      if (mail !== "") event.prompt.text = `${mail}\n\n${event.prompt.text}`;
    });
    await ctx.session.hook("context", (event) => {
      const mail = session.receive("tool");
      if (mail !== "") {
        event.messages.push({
          role: "user",
          content: [{ type: "text", text: mail }],
        });
      }
    });
  },
});
