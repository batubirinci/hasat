// Native FileChooser.setFiles returns before the component's asynchronous File.text() and parse.
// Locator.press sends a key without waiting for an enabled button. Require evidence that THIS
// file was accepted, then the actual enabled button; never sleep, substitute a stale result or
// auto-retry a failing scenario. Shared by the real browser gate and deterministic regression.
export async function waitForAttachedSample(panel,check,filename) {
 const escaped=filename.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
 await panel.getByRole("status").filter({hasText:new RegExp("^"+escaped+" · ")}).waitFor();
 await check.and(panel.locator("button:enabled")).waitFor();
}
