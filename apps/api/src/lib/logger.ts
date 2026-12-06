import pino from "pino";

export const logger = pino({
  name: "relayops-api",
  level: process.env.LOG_LEVEL ?? "info",
});
