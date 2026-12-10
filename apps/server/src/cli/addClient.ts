import '../config/env.js';
import { ScannerDb } from '../db/database.js';
import { resolveDbPath } from '../config/paths.js';

function main() {
  const clientName = process.argv[2]?.trim();
  if (!clientName) {
    console.error('Usage: npm run client:add -- <client_name>');
    process.exit(1);
  }

  const dbPath = resolveDbPath();
  const db = new ScannerDb(dbPath);
  try {
    const { client, token } = db.addClient(clientName);
    console.log(`\nCreated OCR companion client: ${client.client_name} (id=${client.id})`);
    console.log(`Bearer Token (save now — only shown once!):\n\n  ${token}\n`);
  } catch (err) {
    console.error(`Failed to add client "${clientName}":`, err instanceof Error ? err.message : err);
    process.exit(1);
  } finally {
    db.close();
  }
}

main();
