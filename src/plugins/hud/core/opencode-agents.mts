import { ICON } from "./format/display.mjs";

// The opencode 2 events that change a subagent row: a child session's creation, agent, model (its variant is the
// effort), busy state and removal.
export const EVENTS = [
  "session.created",
  "session.agent.selected",
  "session.model.selected",
  "session.step.started",
  "session.status",
  "session.deleted",
] as const;

export interface OpencodeKid {
  busy?: boolean;
  parent?: string;
  agent?: string;
  model?: string;
  variant?: string;
}

export interface OpencodeModelRef {
  id?: string;
  variant?: string;
}

export interface OpencodeEvent {
  type?: string;
  data?: {
    sessionID?: string;
    parentID?: string;
    agent?: string;
    model?: OpencodeModelRef;
    status?: { type?: string };
  };
}

export interface ChildrenTracker {
  on: (e?: OpencodeEvent) => boolean;
  parts: (session: string) => string;
}

export function createChildren(): ChildrenTracker {
  const kids = new Map<string, OpencodeKid>();
  const pick = (kid: OpencodeKid, model?: OpencodeModelRef): void => {
    if (model?.id)
      Object.assign(kid, { model: model.id, variant: model.variant });
  };
  return {
    on(e?: OpencodeEvent): boolean {
      const d = e?.data ?? {};
      const id = d.sessionID ?? "";
      if (e?.type === "session.created" && d.parentID && id) {
        const kid: OpencodeKid = {
          busy: true,
          parent: d.parentID,
          agent: d.agent,
        };
        pick(kid, d.model);
        kids.set(id, kid);
        return true;
      }
      const kid = kids.get(id);
      if (!kid) return false;
      switch (e?.type) {
        case "session.deleted":
          return kids.delete(id);
        case "session.agent.selected":
          kid.agent = d.agent ?? kid.agent;
          return true;
        case "session.model.selected":
          pick(kid, d.model);
          return true;
        case "session.step.started":
          kid.agent = d.agent ?? kid.agent;
          pick(kid, d.model);
          return true;
        case "session.status":
          kid.busy = d.status?.type !== "idle";
          return true;
        default:
          return false;
      }
    },
    parts(session: string): string {
      return [...kids.values()]
        .filter((k) => k.parent === session && k.busy)
        .map(
          (k) =>
            `[${ICON.agents ?? ""} ${[k.agent, k.model, k.variant].filter((x): x is string => Boolean(x)).join(" · ")}]`,
        )
        .join(" ");
    },
  };
}
