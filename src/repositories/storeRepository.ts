import {
  DeleteCommand,
  GetCommand,
  PutCommand,
  QueryCommand,
  ScanCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { ddb, STOCK_MOVEMENT_TABLE, STORE_ITEM_TABLE } from "../config/dynamo";
import { normalizeStoreItem, toItem, type StoreItemRaw } from "../models/StoreItem";
import {
  normalizeMovement,
  toItem as movementToItem,
  type StockMovementRaw,
} from "../models/StockMovement";

/**
 * All DynamoDB access for the store.
 *
 * Two tables: the stock register, keyed on (entity, itemCode) like the asset
 * and purchase registers, and the movement log, keyed on (entity, id) where
 * the id leads with a timestamp so a company's history comes back in order
 * from a single Query.
 */

const MAX_ITEMS = 10000;

export interface StoreItemKey {
  entity: string;
  itemCode: string;
}

/* ------------------------------------------------------------------ */
/* Stock register                                                      */
/* ------------------------------------------------------------------ */

export async function getAllItems(entity?: string): Promise<StoreItemRaw[]> {
  const rows: Record<string, unknown>[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    // One company is a Query on the partition key; everything else is a Scan.
    const res = entity
      ? await ddb.send(
          new QueryCommand({
            TableName: STORE_ITEM_TABLE,
            KeyConditionExpression: "#e = :e",
            ExpressionAttributeNames: { "#e": "entity" },
            ExpressionAttributeValues: { ":e": entity },
            ExclusiveStartKey: lastKey,
          })
        )
      : await ddb.send(
          new ScanCommand({ TableName: STORE_ITEM_TABLE, ExclusiveStartKey: lastKey })
        );

    rows.push(...((res.Items ?? []) as Record<string, unknown>[]));
    lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;

    if (rows.length >= MAX_ITEMS) {
      console.warn(`[ddb] store read stopped at ${MAX_ITEMS} items`);
      break;
    }
  } while (lastKey);

  return rows.map(normalizeStoreItem);
}

export async function getItem(key: StoreItemKey): Promise<StoreItemRaw | null> {
  if (!key.entity || !key.itemCode) return null;
  const res = await ddb.send(
    new GetCommand({
      TableName: STORE_ITEM_TABLE,
      Key: { entity: key.entity, itemCode: key.itemCode },
    })
  );
  return res.Item ? normalizeStoreItem(res.Item as Record<string, unknown>) : null;
}

export async function itemExists(key: StoreItemKey): Promise<boolean> {
  if (!key.entity || !key.itemCode) return false;
  const res = await ddb.send(
    new GetCommand({
      TableName: STORE_ITEM_TABLE,
      Key: { entity: key.entity, itemCode: key.itemCode },
      ProjectionExpression: "itemCode",
    })
  );
  return !!res.Item;
}

export class DuplicateItemCodeError extends Error {
  constructor(entity: string, itemCode: string) {
    super(`Item code ${itemCode} is already in use for ${entity}`);
    this.name = "DuplicateItemCodeError";
  }
}

/** Writes a new line, letting DynamoDB enforce the code is free for that company. */
export async function createItem(item: StoreItemRaw): Promise<StoreItemRaw> {
  try {
    await ddb.send(
      new PutCommand({
        TableName: STORE_ITEM_TABLE,
        Item: toItem(item),
        ConditionExpression: "attribute_not_exists(#e)",
        ExpressionAttributeNames: { "#e": "entity" },
      })
    );
  } catch (err) {
    if ((err as { name?: string }).name === "ConditionalCheckFailedException") {
      throw new DuplicateItemCodeError(item.entity, item.itemCode);
    }
    throw err;
  }
  return item;
}

export async function replaceItem(item: StoreItemRaw): Promise<StoreItemRaw> {
  await ddb.send(
    new PutCommand({
      TableName: STORE_ITEM_TABLE,
      Item: toItem(item),
      ConditionExpression: "attribute_exists(#e)",
      ExpressionAttributeNames: { "#e": "entity" },
    })
  );
  return item;
}

export async function removeItem(key: StoreItemKey): Promise<void> {
  await ddb.send(
    new DeleteCommand({
      TableName: STORE_ITEM_TABLE,
      Key: { entity: key.entity, itemCode: key.itemCode },
    })
  );
}

/**
 * Moves the stock on hand by `delta` and returns the new balance.
 *
 * An atomic ADD rather than read-modify-write: two people receiving against
 * the same item at the same moment would otherwise each write a total based
 * on the figure they read, and one delivery would vanish. DynamoDB applies
 * the increments one after the other and hands back the real result.
 *
 * The condition keeps it from quietly creating a line for an item code that
 * does not exist.
 */
export async function adjustStock(
  key: StoreItemKey,
  delta: number,
  rate?: number
): Promise<number> {
  const setRate = rate !== undefined && rate > 0;

  const res = await ddb.send(
    new UpdateCommand({
      TableName: STORE_ITEM_TABLE,
      Key: { entity: key.entity, itemCode: key.itemCode },
      UpdateExpression: setRate
        ? "ADD currentStock :d SET #r = :rate, updatedAt = :now"
        : "ADD currentStock :d SET updatedAt = :now",
      ConditionExpression: "attribute_exists(#e)",
      ExpressionAttributeNames: setRate
        ? { "#e": "entity", "#r": "rate" }
        : { "#e": "entity" },
      ExpressionAttributeValues: setRate
        ? { ":d": delta, ":rate": rate, ":now": new Date().toISOString() }
        : { ":d": delta, ":now": new Date().toISOString() },
      ReturnValues: "UPDATED_NEW",
    })
  );

  return Number((res.Attributes as { currentStock?: number } | undefined)?.currentStock ?? 0);
}

/* ------------------------------------------------------------------ */
/* Movement log                                                        */
/* ------------------------------------------------------------------ */

export async function addMovement(movement: StockMovementRaw): Promise<StockMovementRaw> {
  await ddb.send(
    new PutCommand({ TableName: STOCK_MOVEMENT_TABLE, Item: movementToItem(movement) })
  );
  return movement;
}

/**
 * A company's movements, oldest first.
 *
 * `itemCode` filters in DynamoDB rather than in Node, so a single item's
 * history does not drag the whole company's log over the wire.
 */
export async function getMovements(
  entity: string,
  itemCode?: string
): Promise<StockMovementRaw[]> {
  if (!entity) return [];

  const rows: Record<string, unknown>[] = [];
  let lastKey: Record<string, unknown> | undefined;

  do {
    const res = await ddb.send(
      new QueryCommand({
        TableName: STOCK_MOVEMENT_TABLE,
        KeyConditionExpression: "#e = :e",
        ExpressionAttributeNames: {
          "#e": "entity",
          ...(itemCode ? { "#i": "itemCode" } : {}),
        },
        ExpressionAttributeValues: {
          ":e": entity,
          ...(itemCode ? { ":i": itemCode } : {}),
        },
        ...(itemCode ? { FilterExpression: "#i = :i" } : {}),
        ExclusiveStartKey: lastKey,
      })
    );

    rows.push(...((res.Items ?? []) as Record<string, unknown>[]));
    lastKey = res.LastEvaluatedKey as Record<string, unknown> | undefined;

    if (rows.length >= MAX_ITEMS) {
      console.warn(`[ddb] movement read stopped at ${MAX_ITEMS} rows`);
      break;
    }
  } while (lastKey);

  return rows.map(normalizeMovement);
}

/** Cheap liveness probe used by /api/health. */
export async function ping(): Promise<boolean> {
  await ddb.send(
    new ScanCommand({ TableName: STORE_ITEM_TABLE, Limit: 1, ProjectionExpression: "itemCode" })
  );
  return true;
}
