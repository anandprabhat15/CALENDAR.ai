// The scheduling engine: pure functions for time math. No I/O and no clock reads, so every
// result depends only on the inputs. The AI layer calls these instead of reasoning about dates.
export * from "./intervals.js";
export * from "./workingHours.js";
export * from "./slots.js";
export * from "./rank.js";
export * from "./events.js";
export * from "./categories.js";
export * from "./day.js";
export * from "./insights.js";
