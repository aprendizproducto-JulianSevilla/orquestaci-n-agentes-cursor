import assert from "node:assert/strict";
import test from "node:test";
import { exigirNode, versionNodeValida } from "../bot/lib/version-node";

test("version_node_rechaza_anteriores_a_22_13_0", () => {
  assert.equal(versionNodeValida("v20.18.0"), false);
  assert.equal(versionNodeValida("v22.12.0"), false);
  assert.equal(versionNodeValida("v22.12.9"), false);
  assert.equal(versionNodeValida("v22.13.0"), true);
  assert.equal(versionNodeValida("v22.14.1"), true);
  assert.equal(versionNodeValida("v26.7.0"), true);
  assert.throws(() => exigirNode("v20.18.0"), /22\.13\.0/);
  assert.throws(() => exigirNode("v22.12.0"), /22\.13\.0/);
  assert.doesNotThrow(() => exigirNode("v22.13.0"));
});
