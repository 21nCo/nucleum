import config from "../drizzle.authfn.config";
import { migrateAccountHistory } from "./account-migrate";

/** Applies the AuthFn migration history (`drizzle/authfn`) to the regional account database; see `migrateAccountHistory`. */
await migrateAccountHistory("AuthFn", config);
