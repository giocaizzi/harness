export function defined(value) {
    if (value === undefined || value === null)
        throw new Error("Missing parsed command value");
    return value;
}
// Harness payloads may contain malformed scalar fields; retain JavaScript String coercion.
export const inputText = String;
export const bare = (skill) => skill.split(":").pop();
