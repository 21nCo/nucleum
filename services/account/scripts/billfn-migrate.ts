import config from "../drizzle.billfn.config";
import { migrateAccountHistory } from "./account-migrate";

/** Applies the BillFn migration history (`drizzle/billfn`) to the regional account database; see `migrateAccountHistory`. */
await migrateAccountHistory("BillFn", config);
