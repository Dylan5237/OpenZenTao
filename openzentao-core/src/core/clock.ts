export type Clock = () => number;
export const clock: Clock = () => Date.now();
export const today = (now: number) => new Date(now + 8 * 3600000).toISOString().slice(0,10);
export const iso = (now: number) => new Date(now).toISOString();
