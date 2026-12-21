import { APP_ROUTES, PARTICIPANTS_ROUTE, type AppPath } from "../routes.ts";
const primaryPaths: readonly AppPath[] = [
  "/",
  "/tasks",
  "/calendar",
  "/seminar-operations",
  "/participant-management",
];
const managementPaths: readonly AppPath[] = ["/team", "/changes", "/templates"];
export function workspaceDestinations(seminarAvailable: boolean, participantsAvailable = false) {
  return {
    primary: primaryPaths.flatMap((path) =>
      [...APP_ROUTES, PARTICIPANTS_ROUTE].filter(
        (r) =>
          r.path === path &&
          (path !== "/seminar-operations" || seminarAvailable) &&
          (path !== "/participant-management" || participantsAvailable),
      ),
    ),
    management: managementPaths.flatMap((path) =>
      APP_ROUTES.filter((r) => r.path === path),
    ),
  };
}
