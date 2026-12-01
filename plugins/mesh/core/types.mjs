// The mesh's shared vocabulary: the two file schemas (a registry entry and a message) and the policy limits.
// Pure data; nothing here touches the machine.
export const SCHEMA_VERSION = 1;
export const INBOUND_MODES = ["accept", "hold", "refuse"];
export const DEFAULT_LIMITS = {
    maxTextChars: 4000,
    maxInbox: 50,
    maxPerSender: 10,
    rateWindowMs: 60_000,
    maxDeliverMessages: 10,
    maxDeliverChars: 8000,
};
export const DEFAULT_WAKE_CAPS = {
    maxPerHour: 6,
    maxPerPeer: 3,
    minGapMs: 60_000,
};
