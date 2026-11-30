// The notices feature's setting: `notices`, on unless set to false.
export function noticeSettings(options) {
    return { enabled: options.notices !== false };
}
