# Nucleum SDK

Install with `npm install @nucleum/sdk`. The TypeScript client runs on Node.js 18+
and in environments with Fetch API support.

```ts
import { NucleumClient } from "@nucleum/sdk";

const client = new NucleumClient({
  credentials: { personalAccessToken: process.env.PERSONAL_ACCESS_TOKEN }
});
const page = await client.listCollections({ limit: 10 });
```

The default base URL is `https://api.nucleum.app`. Set `baseUrl` in the
client options to use a different server. The client adds `/v1/nucleum` from
the generated operation paths. The personal access token needs the scope
required by each operation.
