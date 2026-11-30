// The one record guard the look features share: a plain object read by key, never an array.
export const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
