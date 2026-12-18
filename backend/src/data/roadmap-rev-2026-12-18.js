// Roadmap review of 18 Dec 2026, made from the code itself (applied once, see featurecatalog.js).
// * done: proposals the app already has, with where they live. Implementation is set to done; approval, tests and
//   the production decision stay with the owner.
// * started: proposals partly built.
// * added: new proposals found while reading the code and comparing with current AI assistants. All start "proposed".
// * order: the new order for proposals nobody has touched yet (still proposed and not started). They are placed on
//   the release calendar from the first slot after today, one per Tuesday/Friday, in this order; every untouched
//   proposal not named here follows in its old order. Proposals the owner already approved, rejected or started keep
//   their slot.
export const REVISION = '2026-12-18';
export const done = {
  D4: 'Code blocks show their language and a Copy button (web/js/md.js).',
  D7: 'Pinned chats section in the new sidebar (web/js/sidebar.js).',
  D53: 'Welcome tour on first sign-in (web/js/sidebar.js).',
  D55: 'Library page for files and documents (web/js/sidebar.js).',
  D84: 'Mic transcribes in pieces while you talk, with thinking off for speech (web/js/app.js, backend/src/stt.js).',
  D92: 'Your own sidebar sections; drag chats into them (web/js/sidebar.js).',
};
export const started = {
  D1: 'Edit a sent message in place and re-run from it is built (web/js/app.js, POST /api/chats/:id/messages/:mid/edit); keeping the earlier branch and an edited marker are still to do.\n'.trim(),
  D74: 'Word (.docx) export of documents and chats is built; PowerPoint export is still to do.',
  D161: 'Live model status is checked on the server (backend/src/routes/platform.js); the selector does not show it yet.',
};
export const added = [
  { id: 'R1', name: 'Nightly database backup with a restore drill', category: 'Security and privacy', priority: 'critical',
    description: 'A copy of the production database every night, kept off the main database, and a monthly test restore.',
    acceptance: ['A backup runs every night and its row counts match the live tables.', 'A restore into a spare database is tested once a month and the result is shown in Admin.'] },
  { id: 'R2', name: 'Alert monitor on a 5-minute outside scheduler', category: 'Performance and scalability', priority: 'high',
    description: 'Health checks and alert emails run every 5 minutes from an outside scheduler, not only from delayed GitHub jobs.',
    acceptance: ['Admin Alerts shows a check younger than 10 minutes.', 'A drill alert reaches the owner inbox within 10 minutes.'] },
  { id: 'R3', name: 'Extended thinking switch with a short reasoning summary', category: 'AI models and routing', priority: 'medium',
    description: 'Turn deeper thinking on for hard questions and see a short summary of how the answer was reached.',
    acceptance: ['The composer has a thinking switch where the model supports it.', 'Usage counts the extra thinking honestly.'] },
  { id: 'R4', name: 'Sign-in apps for GitHub, Slack and Microsoft connectors', category: 'Connectors and integrations', priority: 'high',
    description: 'Register server sign-in apps so people connect with one click instead of pasting a personal token.',
    acceptance: ['Each connector passes its connection test after a real sign-in.', 'Personal tokens keep working as a fallback.'] },
  { id: 'R5', name: 'Live words while you speak', category: 'Voice and meetings', priority: 'medium',
    description: 'Show the words on screen while you are still speaking, then fix them when you stop.',
    acceptance: ['Words appear within 2 seconds of speaking.', 'The final text matches the server transcript.'] },
  { id: 'R6', name: 'Project memory', category: 'Productivity and automation', priority: 'medium',
    description: 'Each project keeps its own memory, separate from personal memory.',
    acceptance: ['Facts saved in a project are only used in that project.', 'Project memory can be viewed and deleted.'] },
  { id: 'R7', name: 'Create Excel and PowerPoint files from chat', category: 'Productivity and automation', priority: 'medium',
    description: 'Ask for a spreadsheet or a slide deck and download a real .xlsx or .pptx file.',
    acceptance: ['Files open in Excel/LibreOffice and PowerPoint/LibreOffice without repair.', 'Formulas in spreadsheets calculate.'] },
  { id: 'R8', name: 'Approx Bot signed downloads with checksums', category: 'Security and privacy', priority: 'high',
    description: 'Android and Windows builds of Approx Bot are signed, and the download page shows version, size and SHA-256.',
    acceptance: ['The landing page shows a download only when its signed file and checksum are configured.', 'Windows SmartScreen and Android Play Protect do not warn on the release build.'] },
  { id: 'R9', name: 'Monthly release review in Admin', category: 'Admin and HR tools', priority: 'medium',
    description: 'On the first day of each month Admin shows that month\'s planned features with their test and approval status.',
    acceptance: ['The month view lists every feature planned for the month.', 'Each feature links to its tests and approval.'] },
];
export const order = ['R1', 'R2', 'D30', 'D1', 'D2', 'D40', 'D62', 'D42', 'D3', 'R4', 'R8', 'D181', 'R3', 'R5', 'R6', 'R7', 'D5', 'D107', 'R9'];
