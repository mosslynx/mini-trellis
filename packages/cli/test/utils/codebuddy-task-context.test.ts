import { expect, it } from "vitest";
import { mergeCodeBuddySettings } from "../../src/utils/codebuddy-settings.js";

it("updates a plain interpreter command once without changing caller data or user hooks", () => {
  const old = {hooks: {SessionStart: [{matcher: "startup", hooks: [
    {type: "command", command: "python3 .codebuddy/hooks/session-start.py"},
    {type: "command", command: "echo custom"},
  ]}]}};
  const desired = {hooks: {SessionStart: [{matcher: "startup", hooks: [
    {type: "command", command: "python .codebuddy/hooks/session-start.py"},
  ]}]}};
  const original = JSON.stringify(old);
  const once = mergeCodeBuddySettings(old, desired);
  expect(once).toEqual({hooks: {SessionStart: [{matcher: "startup", hooks: [
    {type: "command", command: "python .codebuddy/hooks/session-start.py"},
    {type: "command", command: "echo custom"},
  ]}]}});
  expect(mergeCodeBuddySettings(once, desired)).toEqual(once);
  expect(JSON.stringify(old)).toBe(original);
});
