import { DeleteCommand, GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, INDENT_TABLE } from "../config/dynamo";
import {
  normalizeIndent,
  toItem,
  type IndentRaw,
} from "../models/Indent";

/**
 * All DynamoDB access for the indent register.
 *
 * Keyed on a single generated `id`. Lists are a full Scan filtered in Node -
 * see the model for why that is the right trade at this volume.
 */

const MAX_ITEMS = 20000;

export async function getAll(): Promise<IndentRaw[]> {
  const items: Record<string, unknown>[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new ScanCommand({ TableName: INDENT_TABLE, ExclusiveStartKey: lastKey })
    );
    items.push(...((res.Items ?? []) as Record<string, unknown>[]));
    lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;

    if (items.length >= MAX_ITEMS) {
      console.warn(`[ddb] indent scan stopped at ${MAX_ITEMS} items`);
      break;
    }
  } while (lastKey);

  return items.map(normalizeIndent);
}

export async function getById(id: string): Promise<IndentRaw | null> {
  if (!id) return null;
  const res = await ddb.send(new GetCommand({ TableName: INDENT_TABLE, Key: { id } }));
  return res.Item ? normalizeIndent(res.Item as Record<string, unknown>) : null;
}

export async function create(entry: IndentRaw): Promise<IndentRaw> {
  await ddb.send(
    new PutCommand({
      TableName: INDENT_TABLE,
      Item: toItem(entry),
      ConditionExpression: "attribute_not_exists(id)",
    })
  );
  return entry;
}

/** Replaces an existing entry in place; fails if it has since been deleted. */
export async function replace(entry: IndentRaw): Promise<IndentRaw> {
  await ddb.send(
    new PutCommand({
      TableName: INDENT_TABLE,
      Item: toItem(entry),
      ConditionExpression: "attribute_exists(id)",
    })
  );
  return entry;
}

export async function remove(id: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: INDENT_TABLE, Key: { id } }));
}

/** Cheap liveness probe used by /api/health. */
export async function ping(): Promise<boolean> {
  await ddb.send(
    new ScanCommand({ TableName: INDENT_TABLE, Limit: 1, ProjectionExpression: "id" })
  );
  return true;
}
