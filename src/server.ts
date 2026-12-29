import os from "os";
import express from "express";
import cors from "cors";
import cookieParser from "cookie-parser";
import { env } from "./config/env";
import * as repo from "./repositories/assetRepository";
import * as poRepo from "./repositories/purchaseOrderRepository";
import * as vendorRepo from "./repositories/vendorRepository";
import * as storeRepo from "./repositories/storeRepository";
import * as gatePassRepo from "./repositories/gatePassRepository";
import assetRoutes from "./routes/assetRoutes";
import purchaseOrderRoutes from "./routes/purchaseOrderRoutes";
import vendorRoutes from "./routes/vendorRoutes";
import storeRoutes from "./routes/storeRoutes";
import gatePassRoutes from "./routes/gatePassRoutes";
import * as indentRepo from "./repositories/indentRepository";
import indentRoutes from "./routes/indentRoutes";
import * as grnRepo from "./repositories/grnRepository";
import grnRoutes from "./routes/grnRoutes";
import authRoutes from "./routes/authRoutes";
import { requireAuth } from "./middleware/auth";
import { errorHandler, notFound } from "./middleware/errorHandler";

const app = express();

// Render (and most hosts) terminate TLS at a proxy, so the app sees plain http.
// Without this, req.secure and req.ip report the proxy's view rather than the
// client's.
app.set("trust proxy", 1);

app.use(
  cors({
    origin: env.corsOrigins,
    credentials: true,
  })
);
app.use(express.json({ limit: "2mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());

app.get("/api/health", async (_req, res) => {
  // The two tables are probed separately: purchase orders can be missing while
  // the asset register is perfectly healthy, and the difference is the first
  // thing worth knowing.
  const probe = async (ping: () => Promise<boolean>): Promise<string> => {
    try {
      await ping();
      return "connected";
    } catch (err) {
      return `unavailable: ${(err as Error).name}`;
    }
  };

  const [
    database,
    poDatabase,
    vendorDatabase,
    storeDatabase,
    gatePassDatabase,
    indentDatabase,
    grnDatabase,
  ] = await Promise.all([
    probe(repo.ping),
    probe(poRepo.ping),
    probe(vendorRepo.ping),
    probe(storeRepo.ping),
    probe(gatePassRepo.ping),
    probe(indentRepo.ping),
    probe(grnRepo.ping),
  ]);

  res.json({
    success: true,
    service: "accounts-dashboard-api",
    env: env.nodeEnv,
    store: "dynamodb",
    table: env.aws.table,
    poTable: env.aws.poTable,
    vendorTable: env.aws.vendorTable,
    storeItemTable: env.aws.storeItemTable,
    gatePassTable: env.aws.gatePassTable,
    indentTable: env.aws.indentTable,
    grnTable: env.aws.grnTable,
    region: env.aws.region,
    database,
    poDatabase,
    vendorDatabase,
    storeDatabase,
    gatePassDatabase,
    indentDatabase,
    grnDatabase,
  });
});

app.use("/api/auth", authRoutes);

// Everything below the login wall. Without this the login screen would only be
// a curtain — the API would still answer anyone who called it directly.
app.use("/api/assets", requireAuth, assetRoutes);
app.use("/api/purchase-orders", requireAuth, purchaseOrderRoutes);
app.use("/api/vendors", requireAuth, vendorRoutes);
app.use("/api/store", requireAuth, storeRoutes);
app.use("/api/gate-passes", requireAuth, gatePassRoutes);
app.use("/api/indents", requireAuth, indentRoutes);
app.use("/api/grns", requireAuth, grnRoutes);

app.use(notFound);
app.use(errorHandler);

/** This machine's IPv4 addresses, for opening the API from another device. */
function networkUrls(port: number): string[] {
  return Object.values(os.networkInterfaces())
    .flatMap((list) => list ?? [])
    .filter((a) => a.family === "IPv4" && !a.internal && !a.address.startsWith("169.254."))
    .map((a) => `http://${a.address}:${port}`);
}

/**
 * DynamoDB needs no connection to hold open, so the server just listens. The
 * first read verifies credentials; a bad key or missing table surfaces per
 * request as a clean 503 rather than stopping the process from starting.
 */
async function start(): Promise<void> {
  app.listen(env.port, () => {
    console.log(`[api] Local:   http://localhost:${env.port}`);
    for (const url of networkUrls(env.port)) console.log(`[api] Network: ${url}`);
    console.log(`[ddb] table "${env.aws.table}" in ${env.aws.region}`);
  });

  try {
    await repo.ping();
    console.log(`[ddb] table "${env.aws.table}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(`[ddb] hint: no table named "${env.aws.table}" in ${env.aws.region}`);
    }
    if (e.name === "UnrecognizedClientException" || e.name === "InvalidSignatureException") {
      console.error("[ddb] hint: check AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY");
    }
    if (e.name === "AccessDeniedException") {
      console.error("[ddb] hint: the IAM user needs dynamodb Get/Put/Delete/Scan on this table");
    }
  }

  try {
    await poRepo.ping();
    console.log(`[ddb] table "${env.aws.poTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] purchase order table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create a table named "${env.aws.poTable}" with partition key "entity" (String) and sort key "poNumber" (String), or set DYNAMODB_PO_TABLE`
      );
    }
  }

  try {
    await vendorRepo.ping();
    console.log(`[ddb] table "${env.aws.vendorTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] vendor table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create a table named "${env.aws.vendorTable}" with partition key "id" (String), or set DYNAMODB_VENDOR_TABLE`
      );
    }
  }

  try {
    await storeRepo.ping();
    console.log(`[ddb] table "${env.aws.storeItemTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] store table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create "${env.aws.storeItemTable}" with partition key "entity" (String) and sort key "itemCode" (String), and "${env.aws.stockMovementTable}" with partition key "entity" (String) and sort key "id" (String)`
      );
    }
  }

  try {
    await gatePassRepo.ping();
    console.log(`[ddb] table "${env.aws.gatePassTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] gate pass table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create "${env.aws.gatePassTable}" with partition key "entity" (String) and sort key "passNumber" (String), or set DYNAMODB_GATE_PASS_TABLE`
      );
    }
  }

  try {
    await indentRepo.ping();
    console.log(`[ddb] table "${env.aws.indentTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] indent table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create "${env.aws.indentTable}" with partition key "id" (String), or set DYNAMODB_INDENT_TABLE`
      );
    }
  }

  try {
    await grnRepo.ping();
    console.log(`[ddb] table "${env.aws.grnTable}" reachable`);
  } catch (err) {
    const e = err as { name?: string; message?: string };
    console.error(`[ddb] GRN table unreachable: ${e.name} - ${e.message}`);
    if (e.name === "ResourceNotFoundException") {
      console.error(
        `[ddb] hint: create "${env.aws.grnTable}" with partition key "id" (String) - run npm run setup:grns - or set DYNAMODB_GRN_TABLE`
      );
    }
  }
}

void start();
