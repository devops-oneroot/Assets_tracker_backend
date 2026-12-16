/**
 * Creates the DynamoDB table behind "Indent", if it does not exist yet.
 *
 *   npm run setup:indents
 *
 * Partition key "id" (String), on-demand billing - the same shape as the vendor
 * table. Safe to run twice: an existing table is left alone.
 */
import {
  CreateTableCommand,
  DescribeTableCommand,
  DynamoDBClient,
  ResourceNotFoundException,
  waitUntilTableExists,
} from "@aws-sdk/client-dynamodb";
import { env } from "../src/config/env";

const TableName = env.aws.indentTable;

async function main(): Promise<void> {
  const client = new DynamoDBClient({
    region: env.aws.region,
    credentials: {
      accessKeyId: env.aws.accessKeyId,
      secretAccessKey: env.aws.secretAccessKey,
    },
  });

  try {
    await client.send(new DescribeTableCommand({ TableName }));
    console.log(`Table "${TableName}" already exists in ${env.aws.region} - nothing to do.`);
    return;
  } catch (err) {
    if (!(err instanceof ResourceNotFoundException)) throw err;
  }

  console.log(`Creating table "${TableName}" in ${env.aws.region}...`);
  await client.send(
    new CreateTableCommand({
      TableName,
      AttributeDefinitions: [{ AttributeName: "id", AttributeType: "S" }],
      KeySchema: [{ AttributeName: "id", KeyType: "HASH" }],
      BillingMode: "PAY_PER_REQUEST",
    })
  );
  await waitUntilTableExists({ client, maxWaitTime: 120 }, { TableName });
  console.log(`Table "${TableName}" is ready.`);
}

main().catch((err) => {
  console.error(`Could not create "${TableName}": ${(err as Error).name} - ${(err as Error).message}`);
  process.exit(1);
});
