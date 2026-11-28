export function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null)
    throw new Error("Missing parsed command value");
  return value;
}
// Harness payloads may contain malformed scalar fields; retain JavaScript String coercion.
export const inputText: (value: unknown) => string = String;

export const bare = (skill: string) => skill.split(":").pop();
