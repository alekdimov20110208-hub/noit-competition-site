import { fileURLToPath } from "node:url";
import { readProductionContract } from "../src/db/production-contract.ts";
const directory=fileURLToPath(new URL("../migrations/",import.meta.url));
const contract=await readProductionContract(directory);
console.info(`Verified ${contract.files.length} canonical migration pins and complete catalog references; no database I/O.`);
