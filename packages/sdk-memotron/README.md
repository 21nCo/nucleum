# Memotron SDK

Install with `npm install @memotron/sdk`. The TypeScript client runs on Node.js 18+
and in environments with Fetch API support.

```ts
import { MemotronClient } from "@memotron/sdk";

const client = new MemotronClient({
  credentials: { personalAccessToken: process.env.PERSONAL_ACCESS_TOKEN }
});
const page = await client.listCollections({ limit: 10 });
```

The default base URL is `https://api.memotron.app`. Set `baseUrl` in the
client options to use a different server. The client adds `/v1/memotron` from
the generated operation paths. The personal access token needs the scope
required by each operation.

Use HTTPS or loopback HTTP for overrides. SDK methods return the body. Pass a `fetch` option to read response headers.

```ts
fetch: async (url, init) => {
  const response = await fetch(url, init);
  if (response.ok) console.log(response.headers.get("Location"), response.headers.get("Idempotent-Replayed"));
  return response;
}
```
