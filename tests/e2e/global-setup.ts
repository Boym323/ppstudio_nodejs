import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { assertE2eDatabaseIdentity } from "./helpers/database-safety";

export default async function globalSetup() {
  if (process.env.PLAYWRIGHT_INSTANCE_DIR) {
    await mkdir(process.env.PLAYWRIGHT_INSTANCE_DIR, { recursive: true });
    await writeFile(path.join(process.env.PLAYWRIGHT_INSTANCE_DIR, "global-setup-started.json"), JSON.stringify({ timestamp: Date.now() }));
  }
  const identity = await assertE2eDatabaseIdentity();
  console.info(
    `E2E DB ověřena: ${identity.serverAddress ?? "local socket"}:${identity.serverPort ?? "n/a"}/${identity.database}/${identity.schema}`,
  );
}
