import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertApproved, decideApproval, hashPayload, requestApproval } from "@/lib/approvals";
import { migrate, setPool } from "@/lib/db";

describe("hashPayload", () => {
  it("ignores key order but not content", () => {
    expect(hashPayload({ a: 1, b: "x" })).toBe(hashPayload({ b: "x", a: 1 }));
    expect(hashPayload({ a: 1, b: "x" })).not.toBe(hashPayload({ a: 1, b: "y" }));
  });
});

const url = process.env.TEST_DATABASE_URL;
describe.skipIf(!url)("approval gate (database)", () => {
  let pool: Pool;
  beforeAll(async () => {
    pool = new Pool({ connectionString: url });
    setPool(pool);
    await migrate();
  });
  afterAll(async () => {
    setPool(null);
    await pool.end();
  });

  const email = { to: "rfq@supplier.example", subject: "RFQ W911S2-27-Q-0001", body: "Please quote 500 cases." };

  it("blocks until approved, and blocks again if the content changes", async () => {
    const id = await requestApproval("send_email", "RFQ to supplier", email, null);
    await expect(assertApproved(id, email)).rejects.toThrow(/Not approved/);
    await decideApproval(id, true);
    await expect(assertApproved(id, email)).resolves.toBeUndefined();
    await expect(assertApproved(id, { ...email, body: "Please quote 5000 cases." })).rejects.toThrow(/changed after it was approved/);
    await expect(decideApproval(id, false)).rejects.toThrow(/not pending/);
  });

  it("a rejected action can never run", async () => {
    const id = await requestApproval("place_order", "Order paper towels", { total: 1000 }, null);
    await decideApproval(id, false);
    await expect(assertApproved(id, { total: 1000 })).rejects.toThrow(/Not approved/);
  });
});
