export type Parity = { tool: string } | { excluded: string };

const ownerAccount = "Owner-session only: the owner's sign-in credentials and sessions are managed from the dashboard, never by a delegated client.";

const browserOnly = "Browser-only: tied to a device or a login session, which an MCP client has no equivalent of.";

const mcpServers =
  "Owner-session only: an MCP server entry holds the owner's credentials for another system and decides what unattended ingest may call there, so a delegated client must not add, widen, or read one.";

const integrationLogin =
  "Owner-session only: signing in to Microsoft 365, Google, or GitHub happens in the owner's browser, and the resulting tokens grant mailbox, Drive, or repository access that a delegated client must not start or redirect.";

export const SERVER_FN_PARITY: Record<string, Parity> = {
  getToolsStatusFn: { excluded: mcpServers },
  createMcpServerFn: { excluded: mcpServers },
  startMcpLoginFn: { excluded: mcpServers },
  inspectMcpServerFn: { excluded: mcpServers },
  updateMcpServerFn: { excluded: mcpServers },
  deleteMcpServerFn: { excluded: mcpServers },
  getAccountFn: { excluded: `${ownerAccount} It lists passkeys and signed-in devices.` },
  updateNameFn: { excluded: `${ownerAccount} The display name belongs to the sign-in account.` },
  renamePasskeyFn: { excluded: `${ownerAccount} A passkey is a sign-in credential.` },
  deletePasskeyFn: { excluded: `${ownerAccount} A client that could delete passkeys could lock the owner out.` },
  revokeSessionFn: { excluded: `${ownerAccount} A client must not be able to sign the owner out of a device.` },
  revokeOtherSessionsFn: { excluded: `${ownerAccount} A client must not be able to sign the owner out of every other device.` },
  getBriefFn: { tool: "brief" },
  listDreamProposalsFn: { tool: "list_proposals" },
  runDreamsFn: { tool: "run_dreams" },
  resolveDreamProposalFn: { tool: "resolve_proposal" },
  listConnectionsFn: { excluded: "Owner-session only: OAuth connections are managed from the owner's dashboard session, never by a delegated client, like access tokens." },
  revokeConnectionFn: { excluded: "Owner-session only: a delegated client must not be able to disconnect other agents or itself." },
  importBrainFn: { tool: "import_brain" },
  listIntegrationsFn: { tool: "list_integrations" },
  createIntegrationFn: { tool: "create_integration" },
  updateIntegrationFn: { tool: "update_integration" },
  syncIntegrationFn: { tool: "sync_integration" },
  pauseIntegrationFn: { tool: "set_integration_paused" },
  deleteIntegrationFn: { tool: "delete_integration" },
  startIntegrationLoginFn: { excluded: integrationLogin },
  listGithubOwnersFn: { tool: "list_github_owners" },
  startAccountLoginFn: { excluded: integrationLogin },
  disconnectAccountFn: { excluded: integrationLogin },
  listAccountsFn: { excluded: "Owner-session only: the account page's view of the owner's sign-ins. list_integrations shows each connection's account and whether it waits for sign-in." },
  getInboundSettingsFn: { tool: "get_inbound_email" },
  saveInboundSettingsFn: { tool: "set_inbound_email" },
  listNotesFn: { tool: "list_recent" },
  listMentionNotesFn: {
    excluded: "Dashboard-only: it feeds the `@` menu on every keystroke. An MCP client is itself a model and finds notes with recall.",
  },
  getNoteFn: { tool: "get" },
  captureNoteFn: { tool: "remember" },
  updateNoteFn: { tool: "update" },
  reconcileNoteFn: {
    excluded: "An MCP client is itself a model: it reconciles the note and calls update directly, so a tool that wraps a second model call adds nothing.",
  },
  moveNoteFn: { tool: "move" },
  resolveNoteFn: { tool: "resolve" },
  trashNoteFn: { tool: "forget" },
  restoreNoteFn: { tool: "restore" },
  undoNoteFn: { tool: "undo" },
  noteHistoryFn: { tool: "history" },
  linkNotesFn: { tool: "link" },
  unlinkNotesFn: { tool: "unlink" },
  listWorkspacesFn: { tool: "list_workspaces" },
  createWorkspaceFn: { tool: "create_workspace" },
  updateWorkspaceFn: { tool: "update_workspace" },
  listContainersFn: { tool: "list_containers" },
  getContainerFn: { tool: "get_container" },
  createContainerFn: { tool: "create_container" },
  updateContainerFn: { tool: "update_container" },
  acceptSuggestionFn: { tool: "accept_suggestion" },
  instructNoteFn: {
    excluded: "An MCP client is itself a model: it reads the note and calls create_container and move directly, so a tool that wraps a second model call adds nothing.",
  },
  rewriteDraftFn: {
    excluded: "An MCP client is itself a model: it rewrites the fields and calls update or update_container directly, so a tool that wraps a second model call adds nothing.",
  },
  getPushConfigFn: { excluded: `${browserOnly} It exists to hand the browser the VAPID public key and subscription count.` },
  subscribePushFn: { excluded: `${browserOnly} A push subscription is created by a browser's service worker.` },
  unsubscribePushFn: { excluded: `${browserOnly} A push subscription is removed by the browser that owns it.` },
  sendTestPushFn: { tool: "notify" },
  recallFn: { tool: "recall" },
  listReviewsFn: { tool: "weekly_review" },
  generateReviewFn: { tool: "generate_weekly_review" },
  getSession: { excluded: `${browserOnly} MCP clients authenticate with OAuth or an access token.` },
  logout: { excluded: `${browserOnly} It clears the dashboard cookie.` },
  listTokensFn: { tool: "list_tokens" },
  createTokenFn: { tool: "create_token" },
  revokeTokenFn: { tool: "revoke_token" },
  listAskThreadsFn: {
    excluded: "Owner-session only: the thread list indexes the owner's dashboard conversations, and an MCP `ask` call is ephemeral with no thread of its own.",
  },
  deleteAskThreadFn: {
    excluded: "Owner-session only: deleting a conversation would reach into the owner's dashboard transcripts, which no delegated client owns.",
  },
};

export const API_ROUTE_PARITY: Record<string, Parity> = {
  chat: { tool: "ask" },
  export: { tool: "export_brain" },
  "mcp-oauth.client-metadata": { excluded: "Public CIMD JSON that remote OAuth servers fetch; it carries no data from the brain." },
  "integration-oauth.callback": { excluded: "Browser-only: the OAuth redirect that finishes the owner's Microsoft 365, Google, or GitHub sign-in." },
  "mcp-oauth.callback": { excluded: "Browser-only: the OAuth redirect that finishes the owner's sign-in to a remote MCP server." },
};

export const MCP_EXTRAS: Record<string, string> = {
  connections: "Links of one note; the dashboard shows them inside the note detail.",
  pin: "The dashboard pins through updateNoteFn.",
  set_summary: "The dashboard edits summary and highlights through updateNoteFn.",
  redistill: "Re-runs distillation; the dashboard only runs it on capture.",
  set_status: "The dashboard sets status through updateNoteFn.",
  append: "The dashboard folds new text into a note with reconcileNoteFn instead of appending it raw.",
};
