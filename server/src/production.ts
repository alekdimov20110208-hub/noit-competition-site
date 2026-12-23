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
  await import("./main.ts");
}
