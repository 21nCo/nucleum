import { createDynamoDbRegionLookupStore } from '@authfn/lookup-dynamodb';
import type { ConditionalKVStoreAdapter } from '@superfunctions/db';

/**
 * Creates the Node DynamoDB lookup store shared by AuthFn region lookup,
 * identity placements, and credential placements. Uses strongly consistent
 * reads so placement ownership and retirement records are visible immediately
 * after writes.
 */
export function createAccountLookupStore(): ConditionalKVStoreAdapter | undefined {
  const tableName = process.env.AUTHFN_REGION_LOOKUP_TABLE;
  if (!tableName) {
    return undefined;
  }

  return createDynamoDbRegionLookupStore({
    tableName,
    region: process.env.AWS_REGION ?? process.env.AWS_DEFAULT_REGION ?? 'us-east-1',
    endpoint: process.env.DYNAMODB_ENDPOINT,
    consistentRead: true
  });
}
