# Pointron

[Pointron](https://pointron.app) helps you track tasks, work toward goals, and
manage your time. Use this package to work with your Pointron records from
TypeScript, JavaScript, and, once the CLI ships, your terminal.

## Install and use the SDK

```sh
npm i pointron
```

```ts
import { PointronClient } from "pointron";

const client = new PointronClient({
  credentials: { personalAccessToken: process.env.POINTRON_TOKEN }
});
const page = await client.listTasks({ isChecked: false, limit: 10 });
console.log(page.data);
```

Use a Pointron personal access token with the scopes required by the operations
you call. Set `POINTRON_TOKEN` in your application environment for the example
above. Set `baseUrl` in the client options to target a different server. The
default is `https://api.pointron.app`, and the client adds the `/v1/pointron`
paths. The SDK uses Fetch and supports Node.js 18 and later.

Use HTTPS or loopback HTTP for overrides. SDK methods return the body. Pass a `fetch` option to read response headers.

```ts
fetch: async (url, init) => {
  const response = await fetch(url, init);
  if (response.ok) console.log(response.headers.get("Location"), response.headers.get("Idempotent-Replayed"));
  return response;
}
```

## Command line

Once the CLI ships in this package, use `npx pointron --help` to find its
commands and configuration options.

## Documentation

- [Pointron website](https://pointron.app)
- [Pointron OpenAPI specification](https://github.com/21nCo/nucleum/blob/dev/services/account/openapi/pointron.json)

## Packages

- `@pointron/sdk` contains the generated TypeScript client re-exported here.
