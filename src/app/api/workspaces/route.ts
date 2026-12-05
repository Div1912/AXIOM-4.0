import { jsonBody, ok, route } from "@/lib/server/api";
import { requireUser } from "@/lib/server/auth";
import { importLocalWorkspace, restorableWorkspaces, type LocalWorkspaceExport } from "@/lib/server/store";

/** Workspaces the signed-in user is a member of, in the browser's workspace shape. */
export const GET = route(async (req) => {
  const { db, userId } = await requireUser(req);
  return ok(await restorableWorkspaces(db, userId));
});

/** Creates (or idempotently retrieves) the genuine workspace from onboarding; requires a verified settlement wallet. */
export const POST = route(async (req) => {
  const { db, userId } = await requireUser(req);
  return ok(await importLocalWorkspace(db, userId, (await jsonBody(req)) as unknown as LocalWorkspaceExport));
});
