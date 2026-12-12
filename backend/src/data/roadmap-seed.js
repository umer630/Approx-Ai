// Generated from docs/roadmap/updates.json: the first proposals in the Feature Catalogue (status: proposed).
export default [
{
"id": "D1",
"name": "Edit a sent message and re-run from there",
"description": "Fix a typo or change a question without starting over.",
"category": "Chat",
"acceptance": [
"Editing a user message re-runs the reply from that point and keeps the earlier branch reachable.",
"Edited messages show an \"edited\" marker."
]
},
{
"id": "D2",
"name": "Conversation search inside a chat",
"description": "Find a past answer in a long conversation quickly.",
"category": "Chat",
"acceptance": [
"Ctrl/Cmd+F style search highlights matches and jumps between them.",
"Works on phone with a search button in the session menu."
]
},
{
"id": "D3",
"name": "Lazy-load older messages",
"description": "Long chats open instantly.",
"category": "Performance",
"acceptance": [
"Chats with 200+ messages render the latest 40 first and load older ones on scroll up.",
"Time to first paint of a 500-message chat under 1 s on a mid-range phone."
]
},
{
"id": "D4",
"name": "Copy code block with language label",
"description": "Make code easy to reuse.",
"category": "Chat",
"acceptance": [
"Every fenced code block shows its language and a one-tap Copy button.",
"Copy confirms with a toast and works on Android WebView and desktop."
]
},
{
"id": "D5",
"name": "Keyboard shortcuts sheet",
"description": "Let power users work without the mouse.",
"category": "Accessibility",
"acceptance": [
"\"?\" opens a list of shortcuts (new chat, search, focus composer, toggle sidebar).",
"All listed shortcuts work and are announced to screen readers."
]
},
{
"id": "D6",
"name": "Files in this chat: previews",
"description": "See attached images and PDFs without downloading.",
"category": "Files",
"acceptance": [
"Images and PDFs in the Files sheet open an inline preview.",
"Unsupported types fall back to download with a clear label."
]
},
{
"id": "D7",
"name": "Pinned chats section",
"description": "Keep important conversations one tap away.",
"category": "Chat",
"acceptance": [
"Pinned chats get their own \"Pinned\" group in the drawer and History.",
"Drag to reorder pins on desktop",
"order is saved to the account."
]
},
{
"id": "D8",
"name": "Project instructions",
"description": "Give each project its own standing instructions.",
"category": "Projects",
"acceptance": [
"A project can store instructions that apply to all its chats.",
"Instructions are visible and editable from the project page and are applied server-side."
]
},
{
"id": "D9",
"name": "Project knowledge files",
"description": "Ground a project's chats in its own documents.",
"category": "Projects",
"acceptance": [
"Files added to a project are listed on the project page and used as context in its chats.",
"Removing a file stops it being used in new replies."
]
},
{
"id": "D10",
"name": "Empty states with next actions",
"description": "Every empty page tells the person what to do next.",
"category": "UX",
"acceptance": [
"History, Projects, Artifacts, Scheduled and Files each have an empty state with one working action.",
"No empty state contains a dead button."
]
},
{
"id": "D11",
"name": "Service-worker caching of static assets",
"description": "Faster repeat loads and resilience on weak networks.",
"category": "Performance",
"acceptance": [
"JS/CSS/fonts are cached with versioned keys and refreshed on deploy.",
"Maintenance mode and API calls are never served from cache."
]
},
{
"id": "D12",
"name": "Regenerate with a different model",
"description": "Compare answers across models.",
"category": "Chat",
"acceptance": [
"The regenerate menu offers the models the account can use.",
"The answer shows which model produced it."
]
},
{
"id": "D13",
"name": "Text size and density",
"description": "Make reading comfortable on any screen.",
"category": "Settings",
"acceptance": [
"Settings offers Small/Medium/Large text and Comfortable/Compact density.",
"Choice syncs across devices via the account."
]
},
{
"id": "D14",
"name": "Pull to refresh in lists",
"description": "Natural refresh gesture on phones.",
"category": "Mobile",
"acceptance": [
"History, Projects and Artifacts refresh on pull-down on touch devices.",
"Refresh shows a spinner and never duplicates items."
]
},
{
"id": "D15",
"name": "Offline banner and retry queue",
"description": "Clear behaviour when the connection drops.",
"category": "Quality",
"acceptance": [
"An offline banner appears within 2 s of losing connectivity.",
"Messages typed offline are sent once when the connection returns, never twice."
]
},
{
"id": "D16",
"name": "Message timestamps on hover/tap",
"description": "Know when something was said.",
"category": "Chat",
"acceptance": [
"Hover (desktop) or long-press (phone) shows the exact time of a message.",
"Times use the person's local time zone."
]
},
{
"id": "D17",
"name": "Artifact version history",
"description": "Go back to an earlier version of an artifact.",
"category": "Artifacts",
"acceptance": [
"Each save creates a version",
"the artifact page lists versions with time.",
"Restoring a version creates a new version rather than deleting history."
]
},
{
"id": "D18",
"name": "Approx Work task templates",
"description": "Start common tasks faster.",
"category": "Work",
"acceptance": [
"Assign a task offers 6+ templates (summarise, research brief, compare, plan, draft email, checklist).",
"Templates fill the task form and can be edited before starting."
]
},
{
"id": "D19",
"name": "Approx Code: file tree search",
"description": "Find files in large repositories.",
"category": "Code",
"acceptance": [
"The code session file tree has a filter box that matches paths.",
"Results update as you type with no full reload."
]
},
{
"id": "D20",
"name": "Flashcards from a chat",
"description": "Turn explanations into study cards.",
"category": "Education",
"acceptance": [
"\"Make flashcards\" creates a deck from the conversation.",
"Decks support flip, mark known, and shuffle."
]
},
{
"id": "D21",
"name": "Read aloud controls",
"description": "Listen to answers comfortably.",
"category": "Chat",
"acceptance": [
"Read aloud supports pause/resume and speed from Voice settings.",
"Stops automatically when a new message starts."
]
},
{
"id": "D22",
"name": "Command palette",
"description": "Jump anywhere by typing.",
"category": "UX",
"acceptance": [
"Ctrl/Cmd+K opens a palette listing pages, recent chats and actions.",
"Palette is reachable on phone from the drawer search."
]
},
{
"id": "D23",
"name": "Notification preferences per channel",
"description": "Choose email vs in-app for each notification type.",
"category": "Settings",
"acceptance": [
"Each notification type has in-app and email switches.",
"Server respects the choice when sending."
]
},
{
"id": "D24",
"name": "Image upload compression",
"description": "Faster uploads on mobile data.",
"category": "Performance",
"acceptance": [
"Images over 2 MB are resized client-side before upload with quality kept readable.",
"Original upload remains possible via an option."
]
},
{
"id": "D25",
"name": "Drag and drop anywhere",
"description": "Attach files without hunting for the + button.",
"category": "Files",
"acceptance": [
"Dropping files anywhere on the chat page attaches them.",
"A drop overlay explains what will happen."
]
},
{
"id": "D26",
"name": "Suggested follow-ups",
"description": "Help people continue the conversation.",
"category": "Chat",
"acceptance": [
"After a reply, up to 3 follow-up suggestions appear when the model provides them.",
"Tapping a suggestion fills the composer without sending."
]
},
{
"id": "D27",
"name": "Screen reader audit fixes",
"description": "Usable with TalkBack and NVDA.",
"category": "Accessibility",
"acceptance": [
"Every interactive control has an accessible name.",
"Automated axe scan of main pages reports zero serious issues."
]
},
{
"id": "D28",
"name": "Move several chats to a project",
"description": "Organise faster.",
"category": "Projects",
"acceptance": [
"History supports multi-select and \"Move to project\".",
"Moved chats keep their messages and history."
]
},
{
"id": "D29",
"name": "Share artifact as public link",
"description": "Share work with people outside Approx.",
"category": "Artifacts",
"acceptance": [
"An artifact can be shared by link with view-only access.",
"Links can be revoked and stop working immediately."
]
},
{
"id": "D30",
"name": "Session list with sign-out everywhere",
"description": "See and end active sessions.",
"category": "Security",
"acceptance": [
"Account security lists active sessions with device and last activity.",
"Signing out a session invalidates it on the server."
]
},
{
"id": "D31",
"name": "Conversation export to PDF",
"description": "Keep or send a clean copy of a chat.",
"category": "Chat",
"acceptance": [
"Export offers Markdown and PDF.",
"PDF keeps code blocks and maths readable."
]
},
{
"id": "D32",
"name": "Bottom sheet gestures",
"description": "Sheets feel native on phones.",
"category": "Mobile",
"acceptance": [
"Sheets can be dragged down to close.",
"Background content does not scroll while a sheet is open."
]
},
{
"id": "D33",
"name": "Task progress notifications",
"description": "Know when a background task finishes.",
"category": "Work",
"acceptance": [
"Finished or failed tasks create an in-app notification with a link.",
"Optional email when enabled in Notifications."
]
},
{
"id": "D34",
"name": "Approx Code: diff viewer improvements",
"description": "Review proposed changes clearly.",
"category": "Code",
"acceptance": [
"Diffs support unified and split views, with line numbers.",
"Large diffs collapse unchanged regions."
]
},
{
"id": "D35",
"name": "Quiz mode with explanations",
"description": "Practise with feedback.",
"category": "Education",
"acceptance": [
"Quizzes show why an answer is right or wrong after each question.",
"Final score and missed questions are saved to the session."
]
},
{
"id": "D36",
"name": "Faster drawer and recents",
"description": "Instant navigation.",
"category": "Performance",
"acceptance": [
"Recents render from cache instantly and refresh in the background.",
"Drawer opens in under 100 ms on a mid-range phone."
]
},
{
"id": "D37",
"name": "Data export self-service status",
"description": "Know when an export is ready.",
"category": "Settings",
"acceptance": [
"Export requests show status (queued, ready, expired).",
"Ready exports download from Settings for 7 days."
]
},
{
"id": "D38",
"name": "Undo for archive and delete",
"description": "Recover from mistakes.",
"category": "UX",
"acceptance": [
"Archive and move-to-trash show a toast with Undo for 6 seconds.",
"Undo restores the item exactly."
]
},
{
"id": "D39",
"name": "Conversation branching view",
"description": "See and switch between branches.",
"category": "Chat",
"acceptance": [
"Branches made with Copy branch or edits are listed in Session details.",
"Switching branch opens that conversation."
]
},
{
"id": "D40",
"name": "Paste images from clipboard",
"description": "Attach screenshots instantly.",
"category": "Files",
"acceptance": [
"Pasting an image into the composer attaches it.",
"Works on desktop browsers and Android where supported."
]
},
{
"id": "D41",
"name": "Client error reporting",
"description": "Find and fix UI errors quickly.",
"category": "Quality",
"acceptance": [
"Uncaught UI errors are reported to the admin panel without personal message content.",
"Admin can see counts by page and version."
]
},
{
"id": "D42",
"name": "Smart chat titles",
"description": "Find chats by meaningful names.",
"category": "AI",
"acceptance": [
"New chats get a short descriptive title after the first reply.",
"People can still rename",
"manual titles are never overwritten."
]
},
{
"id": "D43",
"name": "Project activity feed",
"description": "See what happened in a project.",
"category": "Projects",
"acceptance": [
"The project page shows recent chats, files and artifacts in time order.",
"Feed is paginated and loads quickly."
]
},
{
"id": "D44",
"name": "Artifact templates gallery",
"description": "Start documents, slides and sheets faster.",
"category": "Artifacts",
"acceptance": [
"Create artifact offers templates by type.",
"Each template creates an editable artifact."
]
},
{
"id": "D45",
"name": "Reduced-motion mode",
"description": "Comfort for motion-sensitive people.",
"category": "Accessibility",
"acceptance": [
"Animations respect the OS reduced-motion setting.",
"A Settings switch can force reduced motion."
]
},
{
"id": "D46",
"name": "Android share target",
"description": "Send text and files from other apps into Approx.",
"category": "Mobile",
"acceptance": [
"Sharing text or a file to Approx opens a new chat with it attached.",
"Works in the installed PWA/Android app."
]
},
{
"id": "D47",
"name": "Message reactions for feedback",
"description": "Quick feedback beyond thumbs.",
"category": "Chat",
"acceptance": [
"Answers can be marked \"Helpful\", \"Needs sources\", \"Too long\".",
"Feedback is stored and visible in admin quality reports."
]
},
{
"id": "D48",
"name": "Scheduled task run history",
"description": "Trust recurring tasks.",
"category": "Work",
"acceptance": [
"Each scheduled task shows its last 20 runs with status and output link.",
"Failed runs show the error message."
]
},
{
"id": "D49",
"name": "Approx Code: run tests button",
"description": "Check changes before applying.",
"category": "Code",
"acceptance": [
"Code sessions with a test command can run it and show output.",
"Long runs stream output and can be cancelled."
]
},
{
"id": "D50",
"name": "Study plan generator",
"description": "Plan learning over weeks.",
"category": "Education",
"acceptance": [
"Education can create a dated study plan from a goal.",
"Plan items can be marked done and appear on the education home."
]
},
{
"id": "D51",
"name": "Bundle splitting for rarely used pages",
"description": "Lighter first load.",
"category": "Performance",
"acceptance": [
"Admin-only, Docs and Code editors load only when opened.",
"Initial JS transferred reduced by at least 20%."
]
},
{
"id": "D52",
"name": "Default model and mode per workspace",
"description": "Fewer clicks for regular work.",
"category": "Settings",
"acceptance": [
"Chat, Code and Education can each have a default model and mode.",
"New sessions use the workspace default."
]
},
{
"id": "D53",
"name": "Onboarding tour for new accounts",
"description": "Help new people find key features.",
"category": "UX",
"acceptance": [
"First sign-in offers a skippable 4-step tour.",
"The tour never repeats once skipped or finished."
]
},
{
"id": "D54",
"name": "Long reply navigation",
"description": "Move through long answers.",
"category": "Chat",
"acceptance": [
"Answers with headings get a mini table of contents.",
"Jump-to-top and jump-to-latest buttons appear in long chats."
]
},
{
"id": "D55",
"name": "File library page",
"description": "One place for all uploaded files.",
"category": "Files",
"acceptance": [
"A Files page lists uploads with type filter and search.",
"Files can be deleted, which removes them from new context."
]
},
{
"id": "D56",
"name": "Two-step verification reminders",
"description": "Encourage account protection.",
"category": "Security",
"acceptance": [
"Accounts without 2-step verification see a dismissible reminder in Settings.",
"Reminder never blocks use of the app."
]
},
{
"id": "D57",
"name": "Summarise this chat",
"description": "Catch up on long conversations.",
"category": "AI",
"acceptance": [
"Session menu offers \"Summarise\" that produces a short summary message.",
"Summary is clearly marked and can be copied."
]
},
{
"id": "D58",
"name": "Project sharing with teammates",
"description": "Collaborate on a project.",
"category": "Projects",
"acceptance": [
"Owners can invite by email with view or edit access.",
"Access can be revoked",
"invitations expire after 14 days."
]
},
{
"id": "D59",
"name": "Artifact comments",
"description": "Discuss changes on an artifact.",
"category": "Artifacts",
"acceptance": [
"People with access can add comments anchored to the artifact.",
"Comment authors and times are shown."
]
},
{
"id": "D60",
"name": "High-contrast theme",
"description": "Readable for low-vision people.",
"category": "Accessibility",
"acceptance": [
"A high-contrast theme meets WCAG AA contrast on all main pages.",
"Theme choice syncs across devices."
]
},
{
"id": "D61",
"name": "Haptic feedback consistency",
"description": "Tactile confirmation on phones.",
"category": "Mobile",
"acceptance": [
"Send, pin, archive and errors use haptics when enabled.",
"Haptics never fire when the setting is off."
]
},
{
"id": "D62",
"name": "Draft persistence per chat",
"description": "Never lose a half-typed message.",
"category": "Chat",
"acceptance": [
"Unsent text is kept per chat across navigation and reloads on the same device.",
"Drafts clear after sending."
]
},
{
"id": "D63",
"name": "Research reports with sources panel",
"description": "Trust research answers.",
"category": "Work",
"acceptance": [
"Research replies show a sources panel with titles and links.",
"Each claim with a citation links to its source."
]
},
{
"id": "D64",
"name": "Approx Code: branch switcher",
"description": "Work on different branches.",
"category": "Code",
"acceptance": [
"Code sessions show the current branch and can switch to existing ones.",
"Switching updates the file tree."
]
},
{
"id": "D65",
"name": "Progress dashboard",
"description": "See learning progress.",
"category": "Education",
"acceptance": [
"Education home shows quizzes taken, scores and streaks.",
"Data comes from saved sessions, not estimates."
]
},
{
"id": "D66",
"name": "API response caching for model list and settings",
"description": "Fewer repeated requests.",
"category": "Performance",
"acceptance": [
"Model list and settings are cached with revalidation.",
"Changes made in another tab appear within 30 s."
]
},
{
"id": "D67",
"name": "Language for the interface",
"description": "Use Approx in English or Urdu.",
"category": "Settings",
"acceptance": [
"Settings switches interface language between English and Urdu.",
"All main pages have complete translations, with no mixed strings."
]
},
{
"id": "D68",
"name": "Toast and error message consistency",
"description": "Clear, consistent messages.",
"category": "UX",
"acceptance": [
"All errors use the same toast style with a plain-language message.",
"No raw error codes are shown to people."
]
},
{
"id": "D69",
"name": "Mention a project or file with @",
"description": "Bring context in quickly.",
"category": "Chat",
"acceptance": [
"Typing @ in the composer lists projects and recent files.",
"Selecting one attaches it as context for that message."
]
},
{
"id": "D70",
"name": "Large file upload progress",
"description": "Know an upload is working.",
"category": "Files",
"acceptance": [
"Uploads show progress and can be cancelled.",
"Failed uploads offer retry."
]
},
{
"id": "D71",
"name": "Login alerts settings",
"description": "Control security emails.",
"category": "Security",
"acceptance": [
"Security notifications can be sent to email and listed in-app.",
"People can see the last 20 sign-ins."
]
},
{
"id": "D72",
"name": "Explain selected text",
"description": "Get help with part of an answer.",
"category": "AI",
"acceptance": [
"Selecting text in an answer offers \"Explain\" and \"Ask about this\".",
"The new question quotes the selection."
]
},
{
"id": "D73",
"name": "Project archive",
"description": "Tidy up finished projects.",
"category": "Projects",
"acceptance": [
"Projects can be archived and restored.",
"Archived projects are hidden from pickers but keep their chats."
]
},
{
"id": "D74",
"name": "Export artifacts to DOCX/PDF/PPTX",
"description": "Use work in other tools.",
"category": "Artifacts",
"acceptance": [
"Documents export to DOCX and PDF",
"slides to PPTX and PDF.",
"Exports keep headings, lists and images."
]
},
{
"id": "D75",
"name": "Focus management audit",
"description": "Keyboard users never get lost.",
"category": "Accessibility",
"acceptance": [
"Opening and closing sheets and dialogs returns focus correctly.",
"Visible focus ring on every control."
]
},
{
"id": "D76",
"name": "Compact composer on small screens",
"description": "More room for the conversation.",
"category": "Mobile",
"acceptance": [
"On screens under 380 px the composer collapses secondary controls into +.",
"All actions remain reachable."
]
},
{
"id": "D77",
"name": "Code block run in sandbox (JS)",
"description": "Try small snippets.",
"category": "Chat",
"acceptance": [
"JavaScript code blocks can be run in an isolated sandbox with output shown.",
"Sandboxed code has no network or storage access."
]
},
{
"id": "D78",
"name": "Task handoff between chat and Work",
"description": "Continue a task where it fits best.",
"category": "Work",
"acceptance": [
"A chat can be turned into a Work task and back.",
"Context and attachments carry over."
]
},
{
"id": "D79",
"name": "Approx Code: inline AI edit",
"description": "Change a selection with an instruction.",
"category": "Code",
"acceptance": [
"Selecting code offers \"Edit with Approx\" producing a diff to accept or reject.",
"Rejected edits leave the file unchanged."
]
},
{
"id": "D80",
"name": "Explain like I'm new mode",
"description": "Adapt explanations.",
"category": "Education",
"acceptance": [
"Education offers explanation levels (simple, standard, exam).",
"The level persists per session."
]
},
{
"id": "D81",
"name": "Image lazy loading and sizing",
"description": "Faster pages with images.",
"category": "Performance",
"acceptance": [
"Images load lazily with fixed dimensions to avoid layout shift.",
"CLS on chat pages below 0.1."
]
},
{
"id": "D82",
"name": "Import settings and memories",
"description": "Move preferences from a file.",
"category": "Settings",
"acceptance": [
"Settings can import a JSON export of instructions and memories.",
"Import previews changes before saving."
]
},
{
"id": "D83",
"name": "Breadcrumbs in deep pages",
"description": "Know where you are.",
"category": "UX",
"acceptance": [
"Settings sub-pages, projects and artifacts show a breadcrumb or back path.",
"Back always returns to the previous logical page."
]
},
{
"id": "D84",
"name": "Voice input improvements",
"description": "Dictate reliably.",
"category": "Chat",
"acceptance": [
"Dictation shows live words and a clear stop control.",
"Dictation language follows Voice settings."
]
},
{
"id": "D85",
"name": "Spreadsheet preview",
"description": "Read CSV/XLSX files in Approx.",
"category": "Files",
"acceptance": [
"CSV and XLSX attachments preview as tables with sticky headers.",
"Large sheets paginate."
]
},
{
"id": "D86",
"name": "Content Security Policy tightening",
"description": "Reduce injection risk.",
"category": "Security",
"acceptance": [
"CSP blocks inline scripts except hashed ones.",
"No page breaks under the new policy."
]
},
{
"id": "D87",
"name": "Memory suggestions",
"description": "Remember useful facts with consent.",
"category": "AI",
"acceptance": [
"Approx can suggest saving a memory",
"nothing is saved without confirmation.",
"Suggestions respect the memory switch."
]
},
{
"id": "D88",
"name": "Project templates",
"description": "Start structured projects.",
"category": "Projects",
"acceptance": [
"New project offers templates (study, product launch, research).",
"Templates create instructions and starter files."
]
},
{
"id": "D89",
"name": "Artifact search",
"description": "Find artifacts quickly.",
"category": "Artifacts",
"acceptance": [
"Artifacts page search matches titles and content.",
"Results highlight matches."
]
},
{
"id": "D90",
"name": "Captions for voice replies",
"description": "Follow voice replies in noisy places.",
"category": "Accessibility",
"acceptance": [
"Voice mode shows live captions of spoken replies.",
"Captions can be turned off in Voice settings."
]
},
{
"id": "D91",
"name": "Landscape layout for tablets",
"description": "Use space well on tablets.",
"category": "Mobile",
"acceptance": [
"At widths 768–1100 px the drawer can stay open beside the chat.",
"No horizontal overflow on any page."
]
},
{
"id": "D92",
"name": "Conversation folders in History",
"description": "Organise without projects.",
"category": "Chat",
"acceptance": [
"History supports simple labels to group chats.",
"Labels can be filtered and renamed."
]
},
{
"id": "D93",
"name": "Approval step for sensitive tasks",
"description": "Stay in control of actions.",
"category": "Work",
"acceptance": [
"Tasks that send email or change files ask for approval first.",
"The approval record is kept with the task."
]
},
{
"id": "D94",
"name": "Approx Code: terminal output viewer",
"description": "Readable command output.",
"category": "Code",
"acceptance": [
"Command output keeps colours and can be searched.",
"Very long output is virtualised."
]
},
{
"id": "D95",
"name": "Practice from your own files",
"description": "Study from your material.",
"category": "Education",
"acceptance": [
"Quizzes and flashcards can be generated from uploaded files.",
"Each question cites where it came from."
]
},
{
"id": "D96",
"name": "Server-side pagination for History",
"description": "History stays fast as it grows.",
"category": "Performance",
"acceptance": [
"History loads 50 items per page with infinite scroll.",
"Search works across all pages server-side."
]
},
{
"id": "D97",
"name": "Per-chat model memory opt-out",
"description": "Keep some chats out of memory.",
"category": "Settings",
"acceptance": [
"A chat can be marked \"Don't use memory\".",
"Replies in that chat ignore saved memories."
]
},
{
"id": "D98",
"name": "Unified search page",
"description": "Search chats, projects, files and artifacts at once.",
"category": "UX",
"acceptance": [
"One search shows grouped results across types.",
"Results open the right page."
]
},
{
"id": "D99",
"name": "Pin messages inside a chat",
"description": "Keep key answers visible.",
"category": "Chat",
"acceptance": [
"Messages can be pinned within a chat and listed in Session details.",
"Unpinning removes them from the list."
]
},
{
"id": "D100",
"name": "Image editing basics",
"description": "Crop and annotate before sending.",
"category": "Files",
"acceptance": [
"Attached images can be cropped and annotated with arrows/text.",
"The edited copy is uploaded",
"the original stays unchanged."
]
},
{
"id": "D101",
"name": "Admin audit log viewer improvements",
"description": "Trace admin actions.",
"category": "Security",
"acceptance": [
"Admin audit log filters by admin, action and date.",
"Entries cannot be edited from the UI."
]
},
{
"id": "D102",
"name": "Tone presets",
"description": "Quickly change writing style.",
"category": "AI",
"acceptance": [
"Composer offers tone presets (concise, formal, friendly, detailed).",
"The preset applies to the next reply only unless pinned."
]
},
{
"id": "D103",
"name": "Project-level model default",
"description": "Consistent answers in a project.",
"category": "Projects",
"acceptance": [
"A project can set its default model and mode.",
"New chats in the project use it."
]
},
{
"id": "D104",
"name": "Diagrams artifact type",
"description": "Create flowcharts from text.",
"category": "Artifacts",
"acceptance": [
"Approx can produce diagram artifacts rendered as SVG.",
"Diagrams are editable as text and export to PNG/SVG."
]
},
{
"id": "D105",
"name": "Text spacing compatibility",
"description": "Works with custom text spacing.",
"category": "Accessibility",
"acceptance": [
"Pages stay usable with WCAG 1.4.12 text spacing overrides.",
"No clipped text in main pages."
]
},
{
"id": "D106",
"name": "App shortcuts",
"description": "Jump straight in from the home screen.",
"category": "Mobile",
"acceptance": [
"Long-press the app icon offers New chat, Voice and Scheduled.",
"Each shortcut opens the right page."
]
},
{
"id": "D107",
"name": "Stop and continue generation",
"description": "Finish cut-off answers.",
"category": "Chat",
"acceptance": [
"After stopping, a Continue button resumes the answer.",
"Continuing appends rather than replacing."
]
},
{
"id": "D108",
"name": "Weekly digest",
"description": "Know what Approx did for you.",
"category": "Work",
"acceptance": [
"Optional weekly in-app digest of tasks, scheduled runs and artifacts.",
"Email copy only when enabled."
]
},
{
"id": "D109",
"name": "Approx Code: PR summary drafts",
"description": "Explain changes for reviewers.",
"category": "Code",
"acceptance": [
"Code sessions can draft a pull-request description from the diff.",
"The draft is editable and never posted automatically."
]
},
{
"id": "D110",
"name": "Timed exam practice",
"description": "Prepare for real exams.",
"category": "Education",
"acceptance": [
"Quizzes can run in timed mode with a countdown.",
"Results show time per question."
]
},
{
"id": "D111",
"name": "Reduce chat streaming CPU",
"description": "Smooth streaming on low-end phones.",
"category": "Performance",
"acceptance": [
"Markdown during streaming re-renders at most every 50 ms.",
"No dropped frames on a 4-year-old Android phone in testing."
]
},
{
"id": "D112",
"name": "Delete individual memories in bulk",
"description": "Manage memory easily.",
"category": "Settings",
"acceptance": [
"Personalization supports selecting and deleting several memories.",
"Deletion is confirmed and immediate."
]
},
{
"id": "D113",
"name": "Consistent date and time formatting",
"description": "Clear times everywhere.",
"category": "UX",
"acceptance": [
"All dates use relative times for recent items and full dates on hover.",
"Formatting respects locale."
]
},
{
"id": "D114",
"name": "Inline citations hover cards",
"description": "Check sources without leaving.",
"category": "Chat",
"acceptance": [
"Hovering or tapping a citation shows the source title and snippet.",
"Opens the source in a new tab on request."
]
},
{
"id": "D115",
"name": "Folder upload",
"description": "Bring whole folders into a project.",
"category": "Files",
"acceptance": [
"Desktop browsers can upload a folder into a project with structure kept.",
"Unsupported files are listed and skipped."
]
},
{
"id": "D116",
"name": "Rate-limit feedback in UI",
"description": "Understand limits.",
"category": "Security",
"acceptance": [
"When a limit is hit, the UI shows when it resets.",
"No silent failures."
]
},
{
"id": "D117",
"name": "Compare two answers side by side",
"description": "Pick the better answer.",
"category": "AI",
"acceptance": [
"Regenerated answers can be compared side by side.",
"Choosing one keeps it as the active answer."
]
},
{
"id": "D118",
"name": "Project dashboard cards",
"description": "Overview of each project.",
"category": "Projects",
"acceptance": [
"Projects page shows cards with last activity, chat count and files.",
"Cards load from one request."
]
},
{
"id": "D119",
"name": "Collaborative editing indicators",
"description": "Avoid overwriting others' changes.",
"category": "Artifacts",
"acceptance": [
"When two people edit an artifact, both see who else is editing.",
"Saving warns about newer changes."
]
},
{
"id": "D120",
"name": "Accessible charts",
"description": "Charts readable by everyone.",
"category": "Accessibility",
"acceptance": [
"Charts in artifacts include text summaries and data tables.",
"Colours are distinguishable for colour-blind people."
]
},
{
"id": "D121",
"name": "Install prompt and update notice",
"description": "Keep the app current.",
"category": "Mobile",
"acceptance": [
"The PWA shows an install prompt once and an \"Update available\" notice after deploys.",
"Updating reloads without losing drafts."
]
},
{
"id": "D122",
"name": "Conversation statistics",
"description": "Understand your usage per chat.",
"category": "Chat",
"acceptance": [
"Session details shows message counts and reported tokens over time.",
"Numbers come from the server."
]
},
{
"id": "D123",
"name": "Email drafting with approval",
"description": "Write emails faster with control.",
"category": "Work",
"acceptance": [
"Approx drafts emails from a task",
"sending requires explicit approval.",
"Drafts are saved even if not sent."
]
},
{
"id": "D124",
"name": "Approx Code: environment health check",
"description": "Know a code environment works.",
"category": "Code",
"acceptance": [
"Code environments show a health check (tools installed, repo reachable).",
"Failures show the fix."
]
},
{
"id": "D125",
"name": "Teacher sharing of quizzes",
"description": "Share practice sets.",
"category": "Education",
"acceptance": [
"A quiz can be shared by link for others to take.",
"Results are private to each taker."
]
},
{
"id": "D126",
"name": "Database query timing in admin",
"description": "Spot slow features.",
"category": "Performance",
"acceptance": [
"Admin API Health shows p95 time per main endpoint.",
"Data comes from real requests only."
]
},
{
"id": "D127",
"name": "Keyboard layout friendly shortcuts",
"description": "Shortcuts work on all keyboards.",
"category": "Settings",
"acceptance": [
"Shortcuts use key codes that work on non-US layouts.",
"Shortcuts can be turned off."
]
},
{
"id": "D128",
"name": "Skeleton loaders everywhere",
"description": "No blank flashes.",
"category": "UX",
"acceptance": [
"Every list page shows skeletons while loading.",
"Skeleton layout matches the final layout."
]
},
{
"id": "D129",
"name": "Math and table rendering polish",
"description": "Readable technical answers.",
"category": "Chat",
"acceptance": [
"Tables scroll horizontally inside the bubble on phones.",
"Inline and block maths align with text."
]
},
{
"id": "D130",
"name": "Duplicate upload detection",
"description": "Avoid storing the same file twice.",
"category": "Files",
"acceptance": [
"Uploading an identical file reuses the stored copy.",
"The person is told the file was already uploaded."
]
},
{
"id": "D131",
"name": "Privacy dashboard",
"description": "See what data Approx holds.",
"category": "Security",
"acceptance": [
"Privacy shows counts of chats, files, memories and exports.",
"Each item links to where it can be managed or deleted."
]
},
{
"id": "D132",
"name": "Auto-detect language of replies",
"description": "Answer in the person's language.",
"category": "AI",
"acceptance": [
"Replies follow the language of the question unless settings say otherwise.",
"Urdu and Roman Urdu are recognised."
]
},
{
"id": "D133",
"name": "Project search",
"description": "Find text inside a project.",
"category": "Projects",
"acceptance": [
"Search inside a project covers its chats and files.",
"Results open at the matching message."
]
},
{
"id": "D134",
"name": "Slides presenter mode",
"description": "Present directly from Approx.",
"category": "Artifacts",
"acceptance": [
"Slides artifacts open in full-screen presenter mode with notes.",
"Keyboard and swipe navigation work."
]
},
{
"id": "D135",
"name": "Voice control labels",
"description": "Work with voice access tools.",
"category": "Accessibility",
"acceptance": [
"Visible labels match accessible names on all buttons.",
"Icon-only buttons have tooltips."
]
},
{
"id": "D136",
"name": "Gesture to open drawer",
"description": "Faster navigation on phones.",
"category": "Mobile",
"acceptance": [
"Swiping from the left edge opens the drawer.",
"The gesture does not conflict with browser back gestures."
]
},
{
"id": "D137",
"name": "Templates for prompts",
"description": "Reuse prompts you write often.",
"category": "Chat",
"acceptance": [
"People can save prompts as templates and insert them from +.",
"Templates sync across devices."
]
},
{
"id": "D138",
"name": "Calendar-aware scheduling",
"description": "Schedule tasks around availability.",
"category": "Work",
"acceptance": [
"Scheduled tasks can skip weekends or chosen days.",
"Next run time is shown correctly in the person's time zone."
]
},
{
"id": "D139",
"name": "Approx Code: commit message suggestions",
"description": "Better commit history.",
"category": "Code",
"acceptance": [
"Suggested commit messages are generated from the diff.",
"People can edit before committing."
]
},
{
"id": "D140",
"name": "Spaced repetition for flashcards",
"description": "Remember more with less time.",
"category": "Education",
"acceptance": [
"Flashcards schedule reviews using spaced repetition.",
"Due cards appear on the education home."
]
},
{
"id": "D141",
"name": "Cold start reduction",
"description": "Faster first response after idle.",
"category": "Performance",
"acceptance": [
"Serverless cold start for /api/chats under 800 ms p95.",
"Measured from real production timings."
]
},
{
"id": "D142",
"name": "Theme scheduling",
"description": "Light by day, dark by night.",
"category": "Settings",
"acceptance": [
"Theme can follow a schedule or the system.",
"Switching happens without reload."
]
},
{
"id": "D143",
"name": "Help center inside the app",
"description": "Answers without leaving Approx.",
"category": "UX",
"acceptance": [
"Help and support lists searchable articles.",
"Each article has a working contact option."
]
},
{
"id": "D144",
"name": "Retry with web research",
"description": "Better answers on current topics.",
"category": "Chat",
"acceptance": [
"A failed or uncertain answer offers \"Try with research\".",
"Research results include sources."
]
},
{
"id": "D145",
"name": "OCR for scanned PDFs",
"description": "Use scanned documents as context.",
"category": "Files",
"acceptance": [
"Scanned PDFs are converted to text before use.",
"People are told when OCR was used."
]
},
{
"id": "D146",
"name": "Session timeout settings",
"description": "Control idle sign-out.",
"category": "Security",
"acceptance": [
"Accounts can choose idle sign-out after 1 day, 7 days or 30 days.",
"The choice is enforced server-side."
]
},
{
"id": "D147",
"name": "Agent run transparency",
"description": "See what an agent did.",
"category": "AI",
"acceptance": [
"Agent runs list each step, tool and result.",
"Sensitive values are masked."
]
},
{
"id": "D148",
"name": "Project export",
"description": "Take a project with you.",
"category": "Projects",
"acceptance": [
"A project exports as a ZIP with chats (Markdown) and files.",
"Export is available for 7 days."
]
},
{
"id": "D149",
"name": "Spreadsheet formulas expansion",
"description": "More useful sheets.",
"category": "Artifacts",
"acceptance": [
"Sheets support 20 more common functions.",
"Formulas recalculate correctly in tests."
]
},
{
"id": "D150",
"name": "Annual accessibility review",
"description": "Keep quality high.",
"category": "Accessibility",
"acceptance": [
"Full keyboard, screen-reader and contrast review of all pages.",
"Findings are fixed or tracked with dates."
]
},
{
"id": "D151",
"name": "Low-data mode",
"description": "Use Approx on expensive data.",
"category": "Mobile",
"acceptance": [
"Low-data mode disables autoplay media and image previews.",
"Mode is shown clearly and can be turned off."
]
},
{
"id": "D152",
"name": "Conversation sharing with privacy controls",
"description": "Share safely.",
"category": "Chat",
"acceptance": [
"Shared chat links can hide personal details and be revoked.",
"Viewers cannot see the owner's other chats."
]
},
{
"id": "D153",
"name": "Multi-step workflows",
"description": "Chain tasks together.",
"category": "Work",
"acceptance": [
"A workflow runs tasks in sequence with outputs passed forward.",
"Each step can be approved or skipped."
]
},
{
"id": "D154",
"name": "Approx Code: repository insights",
"description": "Understand a codebase faster.",
"category": "Code",
"acceptance": [
"Code sessions can produce a structure overview of the repository.",
"Overview links to files."
]
},
{
"id": "D155",
"name": "Classroom spaces",
"description": "Group study with others.",
"category": "Education",
"acceptance": [
"A class space holds shared materials and quizzes.",
"Members' answers stay private."
]
},
{
"id": "D156",
"name": "Edge caching for public pages",
"description": "Fast legal and help pages.",
"category": "Performance",
"acceptance": [
"Public pages are cached at the edge with correct invalidation.",
"No signed-in data is ever cached."
]
},
{
"id": "D157",
"name": "Accessibility settings page",
"description": "All comfort options in one place.",
"category": "Settings",
"acceptance": [
"Text size, motion, contrast and captions live on one page.",
"Each option applies immediately."
]
},
{
"id": "D158",
"name": "Year-end design consistency pass",
"description": "A polished, consistent app.",
"category": "UX",
"acceptance": [
"Spacing, typography and icon sizes are consistent across all pages.",
"Visual regression screenshots approved."
]
},
{
"id": "D159",
"name": "Multi-file attachments in one message",
"description": "Send several files at once.",
"category": "Chat",
"acceptance": [
"Up to 10 files can be attached to one message with a clear list.",
"Each file can be removed before sending."
]
},
{
"id": "D160",
"name": "Audio file transcription",
"description": "Use recordings as context.",
"category": "Files",
"acceptance": [
"Audio attachments are transcribed and the transcript is shown.",
"People can download the transcript."
]
},
{
"id": "D161",
"name": "Model status in the selector",
"description": "Know which models work right now.",
"category": "AI",
"acceptance": [
"The model picker shows each model's availability from the server.",
"Unavailable models explain why."
]
},
{
"id": "D162",
"name": "Pin files in a project",
"description": "Keep key files on top.",
"category": "Projects",
"acceptance": [
"Project files can be pinned to the top of the list.",
"Pins are per project."
]
},
{
"id": "D163",
"name": "Offline reading of recent chats",
"description": "Read chats without signal.",
"category": "Mobile",
"acceptance": [
"The last 10 chats can be read offline on the same device.",
"Offline content is cleared on sign-out."
]
},
{
"id": "D164",
"name": "Background task cancellation",
"description": "Stop tasks that are no longer needed.",
"category": "Work",
"acceptance": [
"Running tasks can be cancelled from the task card and Background tasks.",
"Cancelled tasks never send further notifications."
]
},
{
"id": "D165",
"name": "Approx Code: snippet library",
"description": "Reuse code you like.",
"category": "Code",
"acceptance": [
"Code blocks can be saved to a personal snippet library.",
"Snippets are searchable and insertable."
]
},
{
"id": "D166",
"name": "Reading mode for long explanations",
"description": "Focus on learning.",
"category": "Education",
"acceptance": [
"Long education answers open in a distraction-free reader.",
"Reader supports text size and dark mode."
]
},
{
"id": "D167",
"name": "Connected apps overview",
"description": "See all connections in one place.",
"category": "Settings",
"acceptance": [
"Settings lists connectors, devices and integrations with status.",
"Each can be disconnected from the list."
]
},
{
"id": "D168",
"name": "Contextual tips",
"description": "Discover features gradually.",
"category": "UX",
"acceptance": [
"Small one-time tips appear near new features after deployment.",
"Tips can be dismissed permanently."
]
},
{
"id": "D169",
"name": "Download links expiry",
"description": "Protect shared files.",
"category": "Security",
"acceptance": [
"File download links for shared items expire after a set time.",
"Expired links show a clear message."
]
},
{
"id": "D170",
"name": "Message rendering virtualisation",
"description": "Huge chats stay smooth.",
"category": "Performance",
"acceptance": [
"Chats with 1,000+ messages scroll at 60 fps on desktop.",
"Memory stays under 300 MB in tests."
]
},
{
"id": "D171",
"name": "Quick actions on selected answer text",
"description": "Act on parts of answers.",
"category": "Chat",
"acceptance": [
"Selecting answer text offers Copy, Quote in reply, and Save to memory.",
"Save to memory asks for confirmation."
]
},
{
"id": "D172",
"name": "Artifact duplicate and fork",
"description": "Build on existing work.",
"category": "Artifacts",
"acceptance": [
"Artifacts can be duplicated into a new editable copy.",
"The copy records where it came from."
]
},
{
"id": "D173",
"name": "Font for dyslexia option",
"description": "Easier reading for more people.",
"category": "Accessibility",
"acceptance": [
"Settings offers a dyslexia-friendly font option.",
"Applies across chat and documents."
]
},
{
"id": "D174",
"name": "Voice mode on lock screen notification",
"description": "Control voice without unlocking.",
"category": "Mobile",
"acceptance": [
"During voice mode a notification offers pause and end.",
"Ending stops the microphone immediately."
]
},
{
"id": "D175",
"name": "Task outcomes as artifacts",
"description": "Keep task results organised.",
"category": "Work",
"acceptance": [
"Finished tasks save their result as an artifact automatically when it is a document.",
"The task links to the artifact."
]
},
{
"id": "D176",
"name": "Approx Code: lint and format on request",
"description": "Cleaner code changes.",
"category": "Code",
"acceptance": [
"Code sessions can run the project's formatter/linter when configured.",
"Results show as a diff."
]
},
{
"id": "D177",
"name": "Glossary builder",
"description": "Collect key terms.",
"category": "Education",
"acceptance": [
"Terms from education sessions can be saved to a glossary.",
"Glossary exports to CSV."
]
},
{
"id": "D178",
"name": "Project member roles",
"description": "Clear permissions.",
"category": "Projects",
"acceptance": [
"Projects support owner, editor and viewer roles.",
"Server enforces roles on every action."
]
},
{
"id": "D179",
"name": "Automated visual regression tests",
"description": "Catch UI breakage before release.",
"category": "Quality",
"acceptance": [
"Main pages are screenshot-compared on phone and desktop in CI.",
"Differences above threshold fail the check."
]
},
{
"id": "D180",
"name": "Performance budget in CI",
"description": "Keep the app fast.",
"category": "Quality",
"acceptance": [
"CI fails if JS bundle grows more than 10% without approval.",
"Budget results are posted to the run summary."
]
},
{
"id": "D181",
"name": "Chat-level instructions",
"description": "Steer one conversation.",
"category": "Chat",
"acceptance": [
"A chat can have its own instructions on top of Personalization.",
"Instructions show in Session details."
]
},
{
"id": "D182",
"name": "Release notes in the app",
"description": "Know what changed.",
"category": "Quality",
"acceptance": [
"About & updates lists each deployed D-update with its date.",
"Notes come from the roadmap data, not hand-written copies."
]
},
{
"id": "D183",
"name": "Year review and roadmap refresh",
"description": "Plan the next year from real usage.",
"category": "Quality",
"acceptance": [
"Usage and feedback reviewed to choose the next roadmap.",
"Unfinished items are carried over with reasons."
]
}
];
