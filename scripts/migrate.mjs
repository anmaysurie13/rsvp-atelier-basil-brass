// Applies migrations/001_init.sql to DATABASE_URL. Usage: node scripts/migrate.mjs
import fs from "fs";
import pg from "pg";
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL missing"); process.exit(1); }
const sql = fs.readFileSync(new URL("../migrations/001_init.sql", import.meta.url), "utf8");
const client = new pg.Client({ connectionString: url });
await client.connect();
await client.query(sql);
await client.end();
console.log("Migration applied.");
