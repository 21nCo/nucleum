import { createDatafnServer } from "@datafn/server";
import { memoryAdapter } from "@superfunctions/db/adapters/memory";
import { nucleumDatafnSchema } from "@nucleum/schema/datafn";
import { datafn } from "@nucleum/datafn/datafn.store";

/**
 * Connects Nucleum's DataFn client to an in-memory server without a local
 * copy, so every read is a request, as on a new device. `onRequest` sees each
 * request before the server does, and may answer it instead. `beforeAnswer`
 * runs once the server has handled a request, and holds its answer back.
 */
export async function connectDatafnRemote(
  namespace: string,
  onRequest: (
    request: Request
  ) => void | Response | Promise<void | Response> = () => {},
  beforeAnswer: () => void | Promise<void> = () => {}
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
          if (answer) return answer;
          const handled = await server.router.handle(request);
          await beforeAnswer();
          return handled;
        }
      }
    }
  });
  return async function disconnect() {
    await datafn.switchContext({ sync: { mode: "local-only" }, storage: null });
    await server.close();
  };
}
