// Explicit release entry point. Never loads development environment files.
if (process.env.NODE_ENV !== "production") {
  process.stderr.write("production:start requires NODE_ENV=production.\n");
  process.exitCode = 1;
} else {
  // Render's start command alone does not prove that Node reached this entry.
  if (
    process.env.BUDOGRAPH_DEPLOYMENT_ENV === "staging" &&
    process.env.RENDER === "true"
  )
    process.stdout.write("[D3-S01]\n");
  // DP-04R maintenance artifact only. Never import main, even on restart.
  const { assertMaintenanceDeployment } = await import("./staging/deployment.ts");
  assertMaintenanceDeployment();
  const { default: fastify } = await import("fastify");
  const { registerMaintenanceGate } = await import("./operations/maintenance.ts");
  const app = fastify({ logger: false });
  registerMaintenanceGate(app, true);
  // Only process health. No runtime, pool, business routes or workers.
  app.get("/api/health/live", async () => ({ status: "ok" }));
  app.get("/api/health/ready", async () => ({ status: "ok" }));
  await app.listen({ host: "0.0.0.0", port: 10000 });
  process.stdout.write("[D3-M01]\n");
  process.once("SIGTERM", () => void app.close());
}
