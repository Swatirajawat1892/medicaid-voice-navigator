// Writes docs/examples/cost-report-example.txt from invented numbers. Needs no server, key or network.
import { writeFileSync } from "node:fs";
import { exampleReport } from "../../src/cost/example";

writeFileSync("docs/examples/cost-report-example.txt", `${exampleReport()}\n`);
