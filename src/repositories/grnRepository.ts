import { DeleteCommand, GetCommand, PutCommand, ScanCommand } from "@aws-sdk/lib-dynamodb";
import { ddb, GRN_TABLE } from "../config/dynamo";
import { normalizeGrn, toItem, type GoodsReceiptRaw } from "../models/GoodsReceipt";

/**
 * All DynamoDB access for goods receipt notes.
 *
 * Keyed on a single generated `id`. Lists are a full Scan filtered in Node -
 * a few thousand GRNs a year is well within what that handles comfortably.
 */

const MAX_ITEMS = 20000;

export async function getAll(): Promise<GoodsReceiptRaw[]> {
  const items: Record<string, unknown>[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new ScanCommand({ TableName: GRN_TABLE, ExclusiveStartKey: lastKey })
    );
    items.push(...((res.Items ?? []) as Record<string, unknown>[]));
    lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;

    if (items.length >= MAX_ITEMS) {
      console.warn(`[ddb] GRN scan stopped at ${MAX_ITEMS} items`);
      break;
    }
  } while (lastKey);

  return items.map(normalizeGrn);
}

/** Every GRN raised against one purchase order. */
export async function getForPo(entity: string, poNumber: string): Promise<GoodsReceiptRaw[]> {
  return (await getAll()).filter((g) => g.entity === entity && g.poNumber === poNumber);
}

export async function getById(id: string): Promise<GoodsReceiptRaw | null> {
  if (!id) return null;
  const res = await ddb.send(new GetCommand({ TableName: GRN_TABLE, Key: { id } }));
  return res.Item ? normalizeGrn(res.Item as Record<string, unknown>) : null;
}

export async function create(grn: GoodsReceiptRaw): Promise<GoodsReceiptRaw> {
  await ddb.send(
    new PutCommand({
      TableName: GRN_TABLE,
      Item: toItem(grn),
      ConditionExpression: "attribute_not_exists(id)",
    })
  );
  return grn;
}

/** Replaces an existing GRN in place; fails if it has since been deleted. */
export async function replace(grn: GoodsReceiptRaw): Promise<GoodsReceiptRaw> {
  await ddb.send(
    new PutCommand({
      TableName: GRN_TABLE,
      Item: toItem(grn),
      ConditionExpression: "attribute_exists(id)",
    })
  );
  return grn;
}

export async function remove(id: string): Promise<void> {
  await ddb.send(new DeleteCommand({ TableName: GRN_TABLE, Key: { id } }));
}

/** Cheap liveness probe used by /api/health. */
export async function ping(): Promise<boolean> {
  await ddb.send(new ScanCommand({ TableName: GRN_TABLE, Limit: 1, ProjectionExpression: "id" }));
  return true;
}
