import { APP_ROUTES, type AppPath } from "../routes.ts";
const primaryPaths: readonly AppPath[] = [
  "/",
  "/tasks",
  "/calendar",
  "/seminar-operations",
];
const managementPaths: readonly AppPath[] = ["/team", "/changes", "/templates"];
export function workspaceDestinations(seminarAvailable: boolean) {
  return {
    primary: primaryPaths.flatMap((path) =>
      APP_ROUTES.filter(
        (r) =>
          r.path === path &&
          (path !== "/seminar-operations" || seminarAvailable),
      ),
    ),
    management: managementPaths.flatMap((path) =>
      APP_ROUTES.filter((r) => r.path === path),
    ),
  };
}
