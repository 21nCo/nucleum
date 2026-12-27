import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import type { AuthFnSession } from "authfn";
import { createSyncServer, type SyncServer } from "../datafn/server.js";

/** Starts the sync server on a new memory database, signed in as `actorId`. */
export function startMemorySyncServer(actorId: string): Promise<SyncServer> {
  const subject = { actorType: "user", actorId } as const;
  const session: AuthFnSession = {
    ...subject,
    subject,
    id: "test-session",
    type: "session",
    methods: [],
    scopes: ["*"]
  };
  return createSyncServer({
    database: memoryAdapter({ debug: false }),
    auth: {
      authenticate: () => session,
      authorizeMutation: async () => session
    },
    rateLimit: false
  });
}
