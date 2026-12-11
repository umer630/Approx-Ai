// What a turn is about, from facts of the request itself (the person's text, attached files, the tool picked): a category,
// the labels its real steps get ("Tracing the error" instead of a generic "Thinking") and 2–5 short keyword tags.
// Nothing here is model output or reasoning; it never changes what the server does, only how its real steps are named.
import { classify } from './models.js';

const TERMS = [
  [/\bpython\b|\.py\b/i, 'Python'], [/\btypescript\b|\.tsx?\b/i, 'TypeScript'], [/\bjavascript\b|\bnode(\.?js)?\b|\.jsx?\b/i, 'JavaScript'],
  [/\breact\b/i, 'React'], [/\bnext\.?js\b/i, 'Next.js'], [/\b(sql|postgres(ql)?|mysql|sqlite|supabase)\b/i, 'SQL'], [/\bdocker(file)?\b|\bkubernetes\b/i, 'Docker'],
  [/\bkotlin\b/i, 'Kotlin'], [/\bjava\b(?!script)/i, 'Java'], [/\brust\b|\bcargo\b/i, 'Rust'], [/\bgolang\b/i, 'Go'], [/\bc\+\+|\bcpp\b/i, 'C++'], [/\bswift\b/i, 'Swift'],
  [/\bhtml\b|\bcss\b|\btailwind\b/i, 'HTML/CSS'], [/\bregex\b|regular expression/i, 'Regex'], [/\bgit(hub)?\b/i, 'Git'], [/\bandroid\b/i, 'Android'], [/\bapi\b|\bendpoint\b/i, 'API'],
  [/\bphysics\b|\bquantum\b|\bthermodynamic|\bvelocity\b|\bnewton/i, 'Physics'], [/\bchemi(stry|cal)\b|\bmolecul|\breaction\b/i, 'Chemistry'],
  [/\bbiolog|\bdna\b|\bgene(s|tic)?\b|\bcells?\b/i, 'Biology'], [/\bintegral|\bderivative|\bcalculus|\blimit of\b/i, 'Calculus'],
  [/\bprobabilit|\bstatistic|\bstandard deviation|\bregression\b/i, 'Statistics'], [/\bmatri(x|ces)\b|\beigen/i, 'Linear algebra'], [/\bequation|\balgebra/i, 'Algebra'],
  [/\be-?mail\b/i, 'Email'], [/\bessay\b/i, 'Essay'], [/\bresume\b|\bcv\b|cover letter/i, 'Career'], [/\bpoem\b|\bghazal\b|\bnazm\b|\blyrics\b/i, 'Poetry'],
  [/\bstory\b|\bnovel\b/i, 'Story'], [/\bsummar(y|i[sz]e)/i, 'Summary'], [/\btranslat/i, 'Translation'], [/\bcsv\b|\bspreadsheet|\bexcel\b|\bdataset\b/i, 'Spreadsheet'],
  [/\bsecurity\b|\bvulnerab|\bxss\b|\bcsrf\b/i, 'Security'], [/\bmarketing\b|\bseo\b|\bcampaign\b/i, 'Marketing'], [/\bcontract\b|\blegal\b|\bclause\b/i, 'Legal'],
  [/[؀-ۿ]|\burdu\b/i, 'Urdu'],
];
const ERROR = /\b(error|exception|traceback|stack ?trace|segfault|crash(es|ed|ing)?|fail(s|ed|ing)?|bug|broken|not working|doesn'?t work|undefined is not|cannot read|ENOENT|TypeError|NullPointer)\b/i;
const WRITING = /\b(write|draft|rewrite|proofread|edit my|polish|compose|reply to|letter|email|essay|blog post|caption|bio)\b/i;
const SUMMARY = /\b(summar(y|i[sz]e)|tl;?dr|key points|main points)\b/i;
const TRANSLATE = /\btranslat(e|ion)\b|\bin (urdu|english|arabic|french|spanish|german|hindi|chinese)\b/i;
const SCIENCE = /\b(physics|chemistry|biology|quantum|molecul|thermodynamic|photosynthesis|velocity|acceleration|newton|atom|genetic|evolution)\b/i;
const DATA = /\b(csv|spreadsheet|excel|dataset|pivot|chart|plot|analy[sz]e (the |this |my )?data)\b/i;
const GREETING = /^\s*(hi|hello|hey|salam|assalam[- ]?o[- ]?alaikum|peace be upon you|thanks|thank you|good (morning|evening|night))\b[\s!.,]*$/i;   // greeting-guard: input (recognises a short greeting the USER typed; Approx never replies with these)

/** step labels per category: [first step (type, label), writing step (type, label)] */
const LABELS = {
  debug: [['inspecting_code', 'Tracing the error'], ['writing_code', 'Writing the fix']],
  code: [['inspecting_code', 'Inspecting the code problem'], ['writing_code', 'Writing the code']],
  webdev: [['inspecting_code', 'Planning the web app'], ['writing_code', 'Writing the code']],
  security: [['analyzing', 'Assessing the security question'], ['responding', 'Writing the assessment']],
  math: [['calculating', 'Working through the math'], ['responding', 'Writing out the solution']],
  science: [['scientific_analysis', 'Analysing the science'], ['responding', 'Explaining the result']],
  data: [['analyzing', 'Analysing the data'], ['responding', 'Writing the analysis']],
  analytics: [['analyzing', 'Analysing the metrics'], ['responding', 'Writing the analysis']],
  translation: [['thinking', 'Reading the original text'], ['responding', 'Writing the translation']],
  summary: [['analyzing', 'Reading what to summarise'], ['responding', 'Writing the summary']],
  writing: [['thinking', 'Planning the draft'], ['responding', 'Drafting the text']],
  creative: [['thinking', 'Shaping the idea'], ['responding', 'Writing it out']],
  research: [['thinking', 'Planning the research'], ['responding', 'Writing the findings']],
  greeting: [['thinking', 'Reading your message'], ['responding', 'Replying']],
  general: [['thinking', 'Thinking about your request'], ['responding', 'Writing the response']],
};
const CATEGORY_TAG = { debug: 'Debugging', code: 'Code', webdev: 'Web development', security: 'Security', math: 'Math', science: 'Science', data: 'Data analysis',
  analytics: 'Analytics', translation: 'Translation', summary: 'Summary', writing: 'Writing', creative: 'Creative', research: 'Research', greeting: 'Chat', general: 'General',
  image: 'Image', video: 'Video' };

function fileKind(a) {
  const n = String(a?.filename || a?.name || '').toLowerCase(); const m = String(a?.mime || a?.mime_type || '');
  if (m.startsWith('image/') || /\.(png|jpe?g|gif|webp|heic)$/.test(n)) return 'Image';
  if (m === 'application/pdf' || n.endsWith('.pdf')) return 'PDF';
  if (/\.(csv|xlsx?|json|tsv)$/.test(n)) return 'Data';
  if (/\.(docx?|txt|md|rtf)$/.test(n)) return 'Document';
  if (/\.(js|ts|py|java|kt|go|rs|c|cpp|rb|php|swift|sql|html|css)$/.test(n)) return 'Code';
  return 'File';
}

/**
 * describeTask(text, { kind: 'chat'|'research'|'image'|'video', attachments }) →
 *   { category, tags: [2–5 strings], first: [type, label], respond: [type, label] }
 */
export function describeTask(text = '', { kind = 'chat', attachments = [] } = {}) {
  const t = String(text || '');
  const cls = classify(t);
  let category;
  if (kind === 'image' || kind === 'video' || kind === 'research') category = kind;
  else if (GREETING.test(t)) category = 'greeting';
  else if ((cls.types.includes('code') || cls.types.includes('webdev')) && ERROR.test(t)) category = 'debug';
  else if (TRANSLATE.test(t)) category = 'translation';
  else if (SUMMARY.test(t)) category = 'summary';
  else if (cls.primary === 'security') category = 'security';
  else if (cls.primary === 'code' || cls.primary === 'webdev') category = cls.types.includes('webdev') && !/```/.test(t) ? 'webdev' : 'code';
  else if (cls.primary === 'math') category = 'math';
  else if (SCIENCE.test(t)) category = 'science';
  else if (DATA.test(t) || attachments.some((a) => fileKind(a) === 'Data')) category = 'data';
  else if (cls.primary === 'analytics') category = 'analytics';
  else if (cls.primary === 'research') category = 'research';
  else if (cls.primary === 'creative') category = 'creative';
  else if (WRITING.test(t)) category = 'writing';
  else category = 'general';

  const tags = [CATEGORY_TAG[category]];
  for (const [re, tag] of TERMS) { if (tags.length >= 4) break; if (re.test(t) && !tags.includes(tag) && tag !== CATEGORY_TAG[category]) tags.push(tag); }
  const kinds = [...new Set(attachments.map(fileKind))];
  if (attachments.length) tags.push(attachments.length === 1 ? kinds[0] : `${attachments.length} files`);
  if (tags.length < 2) tags.push(cls.complexity >= 2 ? 'In depth' : t.length < 80 ? 'Quick question' : 'Detailed request');
  const labels = LABELS[category] || LABELS.general;
  return { category, tags: [...new Set(tags)].slice(0, 5), first: labels[0], respond: labels[1] };
}
