// Word-level marks for a lone removed line followed by a lone added line: the tokens both share at the start and at
// the end stay plain, the middle is what changed.
export interface Segment {
  readonly text: string;
  readonly marked: boolean;
}

const TOKEN = /[\p{L}\p{N}_]+| +|[\s\S]/gu;

const tokens = (text: string): string[] => text.match(TOKEN) ?? [];

function segments(
  all: readonly string[],
  head: number,
  tail: number,
): Segment[] {
  const parts: Segment[] = [
    { text: all.slice(0, head).join(""), marked: false },
    { text: all.slice(head, all.length - tail).join(""), marked: true },
    { text: all.slice(all.length - tail).join(""), marked: false },
  ];
  return parts.filter((p) => p.text !== "");
}

// The removed and the added line as plain/marked segments; one plain segment each when the change is the whole line
// or nothing.
export function wordSegments(
  removed: string,
  added: string,
): { readonly removed: Segment[]; readonly added: Segment[] } {
  const a = tokens(removed);
  const b = tokens(added);
  const limit = Math.min(a.length, b.length);
  let head = 0;
  while (head < limit && a[head] === b[head]) head++;
  let tail = 0;
  while (
    tail < limit - head &&
    a[a.length - 1 - tail] === b[b.length - 1 - tail]
  )
    tail++;
  const same = head + tail === a.length && head + tail === b.length;
  if ((head === 0 && tail === 0) || same) {
    return {
      removed: [{ text: removed, marked: false }],
      added: [{ text: added, marked: false }],
    };
  }
  return { removed: segments(a, head, tail), added: segments(b, head, tail) };
}
