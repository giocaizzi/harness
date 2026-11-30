// The engine's view mode, from the `viewMode` setting. In `focus` the engine draws a whole turn as one ToolGroup
// summary line (`Edited 2 files +11 -5 · 1 failed`), so hud's ToolGroup hooks leave every group to it.
export const isFocusView = (viewMode: unknown): boolean => viewMode === "focus";
