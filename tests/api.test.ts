import { BetStatus, LedgerType, PrismaClient } from "@prisma/client";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createApp } from "../src/app";
import { createPrismaClient } from "../src/lib/prisma";

const prisma = createPrismaClient(process.env.DATABASE_URL);
const app = createApp(prisma as PrismaClient);

async function resetDatabase() {
  await prisma.ledgerEntry.deleteMany();
  await prisma.idempotencyKey.deleteMany();
  await prisma.bet.deleteMany();
  await prisma.user.deleteMany();

  await prisma.user.createMany({
    data: [
      { id: 1, username: "alice", balance: 0 },
      { id: 2, username: "bob", balance: 0 },
      { id: 3, username: "carol", balance: 0 },
    ],
  });
}

describe("forecasting ledger api", () => {
  beforeAll(async () => {
    await prisma.$connect();
  });

  beforeEach(async () => {
    await resetDatabase();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it("increases balance after a successful deposit", async () => {
    const response = await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-success")
      .send({ amount: 100 });

    expect(response.status).toBe(200);
    expect(response.body.balance).toBe(100);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 1 } });
    const ledger = await prisma.ledgerEntry.findMany({ where: { userId: 1 } });

    expect(user.balance).toBe(100);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.type).toBe(LedgerType.DEPOSIT);
    expect(ledger[0]?.amount).toBe(100);
  });

  it("applies deposit idempotency and only credits once", async () => {
    const first = await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-repeat")
      .send({ amount: 120 });

    const second = await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-repeat")
      .send({ amount: 120 });

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(second.body).toEqual(first.body);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 1 } });
    const ledger = await prisma.ledgerEntry.findMany({ where: { userId: 1 } });

    expect(user.balance).toBe(120);
    expect(ledger).toHaveLength(1);
  });

  it("rejects deposit idempotency conflicts when payload changes", async () => {
    await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-conflict")
      .send({ amount: 100 });

    const response = await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-conflict")
      .send({ amount: 150 });

    expect(response.status).toBe(409);
  });

  it("fails to place a bet when balance is insufficient", async () => {
    const response = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-insufficient")
      .send({ userId: 1, gameId: "game-1", amount: 50 });

    expect(response.status).toBe(409);
    expect(response.body.message).toContain("Insufficient");
  });

  it("applies bet idempotency and only debits once", async () => {
    await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-for-bet")
      .send({ amount: 200 });

    const first = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-repeat")
      .send({ userId: 1, gameId: "game-1", amount: 50 });

    const second = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-repeat")
      .send({ userId: 1, gameId: "game-1", amount: 50 });

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 1 } });
    const bets = await prisma.bet.findMany({ where: { userId: 1 } });
    const ledger = await prisma.ledgerEntry.findMany({
      where: { userId: 1, type: LedgerType.BET_DEBIT },
    });

    expect(user.balance).toBe(150);
    expect(bets).toHaveLength(1);
    expect(ledger).toHaveLength(1);
    expect(ledger[0]?.amount).toBe(-50);
  });

  it("credits the correct balance when a bet settles as WIN", async () => {
    await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-win")
      .send({ amount: 100 });

    const bet = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-win")
      .send({ userId: 1, gameId: "game-1", amount: 40 });

    const settle = await request(app)
      .post(`/api/bets/${bet.body.betId}/settle`)
      .send({ result: "WIN" });

    expect(settle.status).toBe(200);
    expect(settle.body.balance).toBe(140);

    const user = await prisma.user.findUniqueOrThrow({ where: { id: 1 } });
    const credit = await prisma.ledgerEntry.findFirstOrThrow({
      where: {
        betId: bet.body.betId,
        type: LedgerType.BET_CREDIT,
      },
    });

    expect(user.balance).toBe(140);
    expect(credit.amount).toBe(80);
  });

  it("does not allow a settled bet to be settled again", async () => {
    await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-double-settle")
      .send({ amount: 100 });

    const bet = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-double-settle")
      .send({ userId: 1, gameId: "game-1", amount: 20 });

    await request(app)
      .post(`/api/bets/${bet.body.betId}/settle`)
      .send({ result: "LOSE" });

    const repeat = await request(app)
      .post(`/api/bets/${bet.body.betId}/settle`)
      .send({ result: "WIN" });

    expect(repeat.status).toBe(409);

    const storedBet = await prisma.bet.findUniqueOrThrow({
      where: { id: bet.body.betId },
    });

    expect(storedBet.status).toBe(BetStatus.SETTLED);
    expect(storedBet.settledResult).toBe("LOSE");
  });

  it("refunds a placed bet on cancel and reports a clean reconciliation result", async () => {
    await request(app)
      .post("/api/users/1/deposit")
      .set("Idempotency-Key", "dep-cancel")
      .send({ amount: 100 });

    const bet = await request(app)
      .post("/api/bets")
      .set("Idempotency-Key", "bet-cancel")
      .send({ userId: 1, gameId: "game-2", amount: 30 });

    const cancel = await request(app).post(`/api/bets/${bet.body.betId}/cancel`);
    const reconcile = await request(app).get("/api/admin/reconcile").query({ userId: 1 });

    expect(cancel.status).toBe(200);
    expect(cancel.body.balance).toBe(100);
    expect(reconcile.status).toBe(200);
    expect(reconcile.body.recordedBalance).toBe(100);
    expect(reconcile.body.computedBalance).toBe(100);
    expect(reconcile.body.anomalies).toEqual([]);
  });
});
