// Clickable web links for oh-my-pi. A terminal mouse click carries no Cmd bit, so a Cmd+click on a hyperlink reaches
// OMP as a plain click, and OMP opens only links whose scheme an extension claimed. hud claims `hud-open`, points the
// web links of a drawn reply at it (after its own reply rewrite, so its issue, PR and commit links are clickable too)
// and opens the URL behind a clicked one with the system opener, after validating it again.
import { execFile } from "node:child_process";
import {
  clickableMarkdown,
  hrefUrl,
  urlKey,
  webUrls,
  openCommand,
} from "../core/links/clickable.mjs";
import type { SettingHandle } from "./omp-focus.mjs";

export const LINK_SCHEME = "hud-open";
const MOUSE = "tui.mouse";
const OPEN_TIMEOUT_MS = 10_000;

export interface LinksUi {
  notify?: (message: string, type?: string) => void;
  getLinkClicksAvailable?: () => boolean;
}

export interface LinksContext {
  ui?: LinksUi;
}

/** Runs `file` with `args`, no shell; resolves when the opener exits. */
export type Exec = (file: string, args: string[]) => Promise<void>;

export interface LinksHost {
  registerLinkScheme?: (scheme: string) => void;
  /** OMP's `tui.mouse` setting handle, and the host's settings it is read in. */
  mouse?: SettingHandle;
  scope?: unknown;
  exec?: Exec;
  platform?: string;
}

/** The host packages' exports hud reads settings handles from. */
export interface HostSettings {
  cfgTuiMouse?: SettingHandle;
  cfgExtensionTranscriptPresenters?: SettingHandle;
}

const isHandle = (h: unknown): h is SettingHandle & { id?: unknown } => {
  if (!h || typeof h !== "object") return false;
  const r = h as Record<string, unknown>;
  return ["get", "isConfigured", "override", "clearOverride"].every(
    (k) => typeof r[k] === "function",
  );
};

/**
 * OMP's `tui.mouse` handle. OMP 19 exports no handle for it, only the transcript presenter one, so this builds one with
 * that handle's class: reads and runtime overrides address the setting by its id, which is all hud needs. A handle
 * built this way is not the one OMP listens on, so an override takes effect only before the interactive UI starts
 * (hud sets it while it loads); `cfgTuiMouse`, if a later OMP exports it, is used as it is.
 */
export function mouseSetting(pi?: HostSettings): SettingHandle | undefined {
  if (isHandle(pi?.cfgTuiMouse)) return pi.cfgTuiMouse;
  const known = pi?.cfgExtensionTranscriptPresenters;
  if (!known || typeof known !== "object") return undefined;
  const Ctor: unknown = known.constructor;
  if (typeof Ctor !== "function" || Ctor === Object) return undefined;
  try {
    const handle: unknown = new (Ctor as new (definition: unknown) => unknown)({
      id: MOUSE,
      type: "boolean",
      default: false,
    });
    return isHandle(handle) && handle.id === MOUSE ? handle : undefined;
  } catch {
    return undefined;
  }
}

const defaultExec: Exec = (file, args) =>
  new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { timeout: OPEN_TIMEOUT_MS, windowsHide: true, shell: false },
      (error) => {
        if (error) reject(new Error(error.message));
        else resolve();
      },
    );
  });

export function ompLinks(host: LinksHost) {
  const claimed = (() => {
    if (typeof host.registerLinkScheme !== "function") return false;
    try {
      host.registerLinkScheme(LINK_SCHEME);
      return true;
    } catch {
      return false;
    }
  })();
  let ui: LinksUi | undefined;
  let mouseOff = false;
  let told = false;

  return {
    claimed,
    /** At load, before the interactive UI reads it: `tui.mouse` on for this process when the user left it unset. */
    load(enabled: boolean): void {
      const { mouse, scope } = host;
      if (!claimed || !enabled || !mouse) return;
      try {
        if (mouse.get(scope) === true) return;
        if (mouse.isConfigured(scope)) {
          mouseOff = true;
          return;
        }
        mouse.override(scope, true);
      } catch {
        // clicks stay off; the link-hint key still picks links
      }
    },
    sessionStart(ctx: LinksContext, hasUI: boolean, enabled: boolean): void {
      ui = hasUI ? ctx.ui : undefined;
      if (!claimed || !enabled || !mouseOff || told) return;
      told = true;
      ui?.notify?.(
        `hud: ${MOUSE} is off, so links open on a click only in fullscreen; for inline too: omp config set ${MOUSE} true (the link-hint key, Alt+O, picks them either way).`,
        "info",
      );
    },
    /**
     * A drawn reply with its web links on hud's scheme, while OMP can route a pick of one; `original` is the text
     * before hud's rewrite: a URL the model wrote stays visible after the label hud or the model gave it, a link hud
     * made itself (`#3`, a commit) shows only its label.
     */
    render(drawn: string, original: string, enabled: boolean): string {
      if (!claimed || !enabled || ui?.getLinkClicksAvailable?.() !== true)
        return drawn;
      const written = webUrls(original);
      return clickableMarkdown(drawn, LINK_SCHEME, {
        showUrl: (url) => written.has(urlKey(url)),
      });
    },
    /** `link_activate`: opens the URL a hud-open link carries, validated again; anything else is ignored. */
    async activate(
      e: Record<string, unknown>,
      ctx: LinksContext,
    ): Promise<void> {
      const url =
        claimed && typeof e.url === "string"
          ? hrefUrl(LINK_SCHEME, e.url)
          : null;
      if (!url) return;
      const cmd = openCommand(host.platform ?? process.platform, url);
      const notify = ctx.ui?.notify ?? ui?.notify;
      if (!cmd) {
        notify?.(
          `hud: no system opener known on ${host.platform ?? process.platform}; open ${url} yourself.`,
          "warning",
        );
        return;
      }
      try {
        await (host.exec ?? defaultExec)(cmd.file, cmd.args);
      } catch (error) {
        notify?.(
          `hud: could not open ${url}: ${error instanceof Error ? error.message : String(error)}`,
          "error",
        );
      }
    },
  };
}
