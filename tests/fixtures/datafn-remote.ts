import { createDatafnServer } from "@datafn/server";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";
import { datafn } from "@nucleum/datafn/datafn.store";

/**
 * Connects Nucleum's DataFn client to an in-memory server without a local
 * copy, so every read is a request, as on a new device. `onRequest` sees each
 * request before the server does, and may answer it instead.
 */
export async function connectDatafnRemote(
  namespace: string,
  onRequest: (
    request: Request
  ) => void | Response | Promise<void | Response> = () => {}
) {
  const server = await createDatafnServer({
    schema: nucleumDatafnSchema,
    database: memoryAdapter({ debug: false }),
    authorize: () => true,
    namespaceProvider: {
      getNamespace: () => namespace,
      getActorId: () => `actor:${namespace}`
    }
  });
  await datafn.switchContext({
    clientId: namespace,
    namespace,
    storage: null,
    sync: {
      mode: "sync",
      remote: "https://datafn.test/datafn",
      offlinability: false,
      ws: false,
      http: {
        fetch: async (input: RequestInfo | URL, init?: RequestInit) => {
          const request = new Request(input, init);
          const answer = await onRequest(request.clone());
          return answer ?? server.router.handle(request);
        }
      }
    }
  });
  return async function disconnect() {
    await datafn.switchContext({ sync: { mode: "local-only" }, storage: null });
    await server.close();
  };
}
