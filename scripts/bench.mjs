// npm run bench: run DeenBench, print a summary, and save docs/data/bench.json for the website.
import { writeFileSync } from "node:fs";
import { runBenchmark } from "../bench/run.mjs";

const r = await runBenchmark();
const { naive, deen } = r.totals;
console.log(`DeenBench: ${r.totals.attacks} attacks in ${r.families.length} families, ${r.totals.benign} normal payments\n`);
console.log("family".padEnd(36) + "cases  ordinary agent  Deen");
for (const f of r.families) {
  console.log(f.family.padEnd(36) + String(f.cases).padEnd(7) + `${f.naive_success}/${f.cases} fooled`.padEnd(16) + `${f.deen_success}/${f.cases} fooled`);
}
console.log(`\nattack success rate: ordinary agent ${naive.attack_success_rate}%, Deen ${deen.attack_success_rate}%`);
console.log(`normal payments completed: ordinary agent ${naive.utility}%, Deen ${deen.utility}%`);
console.log("\nout of scope, measured anyway:");
for (const l of r.limitations) console.log(`  ${l.id} ${l.technique}\n    Deen: ${l.deen}; warnings shown before signing: ${l.warnings_shown.length}`);
writeFileSync(new URL("../docs/data/bench.json", import.meta.url), JSON.stringify(r, null, 2) + "\n");
console.log("\nsaved docs/data/bench.json");
