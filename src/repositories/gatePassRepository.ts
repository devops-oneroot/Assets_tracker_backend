import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
} from "@aws-sdk/lib-dynamodb";
import { ddb, GATE_PASS_TABLE } from "../config/dynamo";
import { normalizeGatePass, toItem, type GatePassRaw } from "../models/GatePass";

/**
 * All DynamoDB access for the gate book.
 *
 * Keyed on (entity, passNumber) like the other registers. Lines live on the
 * pass itself: a pass carries a handful of items and is written once, so
 * there is no risk of outgrowing the item limit the way a stock movement log
 * would.
 */

const MAX_ITEMS = 10000;

export interface GatePassKey {
  entity: string;
  passNumber: string;
}

export async function getAll(entity?: string): Promise<GatePassRaw[]> {
  const rows: Record<string, unknown>[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    const res = entity
      ? await ddb.send(
          new QueryCommand({
            TableName: GATE_PASS_TABLE,
            KeyConditionExpression: "#e = :e",
            ExpressionAttributeNames: { "#e": "entity" },
            ExpressionAttributeValues: { ":e": entity },
            ExclusiveStartKey: lastKey,
          })
        )
      : await ddb.send(
          new ScanCommand({ TableName: GATE_PASS_TABLE, ExclusiveStartKey: lastKey })
        );

    rows.push(...((res.Items ?? []) as Record<string, unknown>[]));
    lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;

    if (rows.length >= MAX_ITEMS) {
      console.warn(`[ddb] gate pass read stopped at ${MAX_ITEMS} rows`);
      break;
    }
  } while (lastKey);

  return rows.map(normalizeGatePass);
}

export async function getByKey(key: GatePassKey): Promise<GatePassRaw | null> {
  if (!key.entity || !key.passNumber) return null;
  const res = await ddb.send(
    new GetCommand({
      TableName: GATE_PASS_TABLE,
      Key: { entity: key.entity, passNumber: key.passNumber },
    })
  );
  return res.Item ? normalizeGatePass(res.Item as Record<string, unknown>) : null;
}

export async function exists(key: GatePassKey): Promise<boolean> {
  if (!key.entity || !key.passNumber) return false;
  const res = await ddb.send(
    new GetCommand({
      TableName: GATE_PASS_TABLE,
      Key: { entity: key.entity, passNumber: key.passNumber },
      ProjectionExpression: "passNumber",
    })
  );
  return !!res.Item;
}

export class DuplicatePassNumberError extends Error {
  constructor(entity: string, passNumber: string) {
    super(`Gate pass ${passNumber} already exists for ${entity}`);
    this.name = "DuplicatePassNumberError";
  }
}

export async function create(pass: GatePassRaw): Promise<GatePassRaw> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: GATE_PASS_TABLE,
        Item: toItem(pass),
        ConditionExpression: "attribute_not_exists(#e)",
        ExpressionAttributeNames: { "#e": "entity" },
      })
    );
  } catch (err) {
    if ((err as { name?: string }).name === "ConditionalCheckFailedException") {
      throw new DuplicatePassNumberError(pass.entity, pass.passNumber);
    }
    throw err;
  }
  return pass;
}

export async function replace(pass: GatePassRaw): Promise<GatePassRaw> {
  await ddb.send(
    new PutCommand({
      TableName: GATE_PASS_TABLE,
      Item: toItem(pass),
      ConditionExpression: "attribute_exists(#e)",
      ExpressionAttributeNames: { "#e": "entity" },
    })
  );
  return pass;
}

export async function remove(key: GatePassKey): Promise<void> {
  await ddb.send(
    new DeleteCommand({
      TableName: GATE_PASS_TABLE,
      Key: { entity: key.entity, passNumber: key.passNumber },
    })
  );
}

export async function ping(): Promise<boolean> {
  await ddb.send(
    new ScanCommand({ TableName: GATE_PASS_TABLE, Limit: 1, ProjectionExpression: "passNumber" })
  );
  return true;
}
