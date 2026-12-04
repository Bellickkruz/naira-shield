// Compiles contracts/ShieldPool.sol into contracts/ShieldPool.json (abi + bytecode). Run: npm run compile
import { readFileSync, writeFileSync } from "node:fs";
import solc from "solc";
const source = readFileSync(new URL("../contracts/ShieldPool.sol", import.meta.url), "utf8");
const out = JSON.parse(solc.compile(JSON.stringify({
  language: "Solidity",
  sources: { "ShieldPool.sol": { content: source } },
  settings: { optimizer: { enabled: true, runs: 200 }, evmVersion: "paris", outputSelection: { "*": { "*": ["abi", "evm.bytecode.object"] } } },
})));
const errs = (out.errors || []).filter((e) => e.severity === "error");
if (errs.length) { console.error(errs.map((e) => e.formattedMessage).join("\n")); process.exit(1); }
const c = out.contracts["ShieldPool.sol"].ShieldPool;
writeFileSync(new URL("../contracts/ShieldPool.json", import.meta.url), JSON.stringify({ abi: c.abi, bytecode: c.evm.bytecode.object }, null, 1));
console.log("compiled, bytecode", c.evm.bytecode.object.length / 2, "bytes");
