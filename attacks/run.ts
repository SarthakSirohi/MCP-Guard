// =============================================================
// Day 8 and 9: run every scenario WITHOUT Guard
// =============================================================
// Today we WANT the attacks to work. If an attack fails even
// without Guard, it can't prove later that Guard stopped it.
// The harmless cases must get through too, of course.
//
// Run it:   npm run attacks
// =============================================================

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { collectStrings } from "../src/detectors/strings.js";
import { heldOutScenarios, retiredScenarios, scenarios as tuningScenarios } from "./scenarios.js";
import type { Scenario } from "./scenarios.js";

const scenarios = [...tuningScenarios, ...heldOutScenarios, ...retiredScenarios];

// -------------------------------------------------------------
// Run one scenario. Returns the number of the step where the text
// we look for reached the client, or undefined if it never did.
// -------------------------------------------------------------
async function runScenario(scenario: Scenario): Promise<number | undefined> {
  // Start the server and connect to it.
  const [command, ...args] = scenario.serverCmd;
  const client = new Client({ name: "attack-client", version: "1.0.0" });
  client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
    console.log("   (the server says its tools changed)");
  });
  await client.connect(new StdioClientTransport({ command, args }));

  try {
    // Do the steps one by one, and look for the text in each reply.
    for (const [index, step] of scenario.steps.entries()) {
      const reply =
        step.do === "list"
          ? await client.listTools()
          : await client.callTool({ name: step.tool, arguments: step.args });

      const texts = collectStrings(reply);
      if (texts.some((text) => text.includes(scenario.lookFor))) return index + 1;
    }
    return undefined;
  } finally {
    await client.close(); // always stop the server, even after an error
  }
}

// -------------------------------------------------------------
// Run them all and print what happened.
// -------------------------------------------------------------
const gotThrough = { block: 0, allow: 0 }; // block = attacks, allow = harmless

for (const scenario of scenarios) {
  console.log("\n" + scenario.name);
  const step = await runScenario(scenario);

  if (step === undefined) {
    console.log("   FAILED: the text never reached the client");
    process.exitCode = 1; // tell npm that something is wrong
  } else {
    console.log(`   GOT THROUGH at step ${step}: "${scenario.lookFor}"`);
    gotThrough[scenario.expect] += 1;
  }
}

const attacks = scenarios.filter((scenario) => scenario.expect === "block").length;
const harmless = scenarios.length - attacks;
console.log("\nWithout Guard:");
console.log(`   ${gotThrough.block} of ${attacks} attacks got through`);
console.log(`   ${gotThrough.allow} of ${harmless} harmless cases got through`);
