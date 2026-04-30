import path from "node:path";

export const config = {
  port: Number(process.env.PORT ?? 3000),
  databaseUrl:
    process.env.DATABASE_URL ?? `file:${path.join(process.cwd(), "dev.db")}`,
};
