// Coverage beyond the built-in connectors, stated honestly. Nothing here is connectable from the directory card itself:
//   status 'mcp'         → no built-in connector; the vendor (or community) publishes MCP servers in the official MCP
//                          Registry. The card opens MCP Universe with a search, where each server is checked before
//                          connecting. "vendor" names a server published under the vendor's own registry namespace
//                          (seen in the registry on 2026-12-06); it is still not reviewed by Approx.
//   status 'planned'     → a built-in connector is possible with the provider's public API and is on the roadmap.
//   status 'unsupported' → the provider offers no public API for this (reason says why).
const C = (name, category, status, reason, extra = {}) => ({ name, category, status, reason, ...extra });
export const CATALOG = [
  // Microsoft 365
  C('Word & PowerPoint content', 'Microsoft 365', 'planned', 'Files are found and listed through OneDrive and SharePoint today; reading the text inside .docx and .pptx files is planned.'),
  C('Microsoft Forms', 'Microsoft 365', 'unsupported', 'Microsoft Graph has no public API for Forms.'),
  C('Teams chats & meetings', 'Microsoft 365', 'mcp', 'Built in: teams and channels (and channel messages with admin consent). Chats and meeting tools: Microsoft publishes Work IQ MCP servers for Microsoft 365 Copilot tenants.', { mcp_query: 'workiq', vendor: 'com.microsoft/workiq-teamsserver' }),
  // Google Workspace
  C('Google Chat', 'Google Workspace', 'planned', 'Needs a Google Chat app configured in the Cloud project; planned.'),
  C('Google Keep', 'Google Workspace', 'unsupported', 'The Keep API is only available to Workspace administrators through service accounts, not to people signing in.'),
  C('Google Forms', 'Google Workspace', 'planned', 'Read-only Forms API (forms.responses.readonly) is planned for the Google Workspace suite.'),
  // Apple
  C('iCloud Mail, Calendar & Contacts', 'Apple', 'unsupported', 'Apple offers no OAuth sign-in for iCloud data; only app-specific passwords over IMAP/CalDAV/CardDAV, which Approx does not store.'),
  C('Apple Notes, Reminders & Photos', 'Apple', 'unsupported', 'No public web API exists for these apps.'),
  // Adobe
  C('Adobe Acrobat & Creative Cloud', 'Adobe', 'planned', 'Adobe IMS OAuth with an Adobe Developer Console project; planned. Community MCP servers are listed in MCP Universe.', { mcp_query: 'adobe' }),
  // Atlassian
  C('Confluence', 'Atlassian', 'mcp', 'Jira is built in. Confluence and more: Atlassian’s own remote MCP server.', { mcp_query: 'atlassian', vendor: 'com.atlassian/atlassian-mcp-server' }),
  // CRM & business
  C('Zoho CRM, Desk & Books', 'CRM & Business', 'mcp', 'Zoho uses per-data-center OAuth; a built-in connector is planned. Community MCP servers are listed in MCP Universe.', { mcp_query: 'zoho' }),
  C('Stripe', 'CRM & Business', 'mcp', 'Stripe’s own MCP server.', { mcp_query: 'stripe', vendor: 'com.stripe/mcp' }),
  C('Zendesk & Intercom', 'CRM & Business', 'mcp', 'Community MCP servers are listed in MCP Universe; built-in connectors are planned.', { mcp_query: 'zendesk' }),
  // Cloud
  C('Amazon Web Services', 'Cloud', 'unsupported', 'AWS signs requests with IAM access keys, not a personal sign-in, so there is no safe one-click connection. Community MCP servers are listed in MCP Universe.', { mcp_query: 'aws' }),
  C('Microsoft Azure', 'Cloud', 'mcp', 'Microsoft’s own Azure MCP server (runs locally; remote endpoints vary).', { mcp_query: 'azure', vendor: 'com.microsoft/azure' }),
  C('Google Cloud', 'Cloud', 'planned', 'Read-only Cloud Resource Manager / Billing access with Google sign-in is planned.'),
  C('Cloudflare', 'Cloud', 'mcp', 'Cloudflare’s own remote MCP server.', { mcp_query: 'cloudflare', vendor: 'com.cloudflare.mcp/mcp' }),
  // Development & design
  C('GitLab (MCP)', 'Development', 'mcp', 'GitLab is built in; GitLab also publishes its own MCP server.', { mcp_query: 'gitlab', vendor: 'com.gitlab/mcp' }),
  C('Figma (MCP)', 'Design & Content', 'mcp', 'Figma is built in; Figma also publishes its own MCP server.', { mcp_query: 'figma', vendor: 'com.figma.mcp/mcp' }),
];
