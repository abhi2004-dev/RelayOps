import { z } from "zod";

export const DependencyStatusSchema = z.enum(["up", "down"]);
export type DependencyStatus = z.infer<typeof DependencyStatusSchema>;

export const ServiceHealthStatusSchema = z.enum(["ok", "degraded"]);
export type ServiceHealthStatus = z.infer<typeof ServiceHealthStatusSchema>;

export const HealthResponseSchema = z.object({
  service: z.literal("relayops-api"),
  status: ServiceHealthStatusSchema,
  db: DependencyStatusSchema,
  redis: DependencyStatusSchema,
  timestamp: z.string().datetime(),
});

export type HealthResponse = z.infer<typeof HealthResponseSchema>;
