// The notices feature's setting: `notices`, on unless set to false.
export function noticeSettings(options: Readonly<Record<string, unknown>>): {
  readonly enabled: boolean;
} {
  return { enabled: options.notices !== false };
}
