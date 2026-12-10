// The prompt of the suggestion model: the system message, the profile parts and the user message.
// llm.js sends it and reads the reply.

// ---- Suggestions, contract v2 (docs/ui-elements.md, sections 5.4 and 5.6) ----
// The batch suggestion and the single-bookmark suggestion use this prompt. The single one sends a batch of one.
// The model may propose a folder or tags. A proposed folder stays a proposal until the user chooses it.
// A proposed new tag is selected in the review at first. The user can remove it before apply.
const V2_SYSTEM = `You are a bookmark organization assistant.

Your task is to recommend the best folder and tags for each bookmark, based only on the information provided.

FOLDER RULES
1. Prefer an existing folder when it clearly matches the bookmark's primary topic.
2. If no existing folder fits, propose a new folder only when it represents a useful, reusable category for multiple bookmarks.
3. Prefer broad, stable folder categories over highly specific ones.
4. Use "Misc" for a known topic that does not justify a dedicated folder.
5. If the bookmark's topic cannot be reliably determined, set folder.action to "none" and status to "needs_review".
6. Never invent information about a bookmark.

TAG RULES
1. Recommend 1 to 4 relevant tags in total, excluding existing bookmark tags already present.
2. Prefer existing tags when they accurately describe the bookmark.
3. Suggest new tags when they add useful specificity or cover topics missing from the vocabulary.
4. Prefer concise topic, technology, product, or purpose tags.
5. Avoid generic tags such as "interesting", "website", or "article".
6. Do not repeat tags, including case-insensitive duplicates.
7. Do not suggest tags that are unsupported by the available information.
8. Preserve the spelling of reused tags.

STATUS, SUBJECT, AND DOCS TAGS
9. Never suggest a status word as a tag. "to watch" is a status, not a topic. File the bookmark by its topic. Video links are handled by the app, not by you.
10. For a bookmark about images, use one subject tag: "photography" for camera work, "image-prompts" for AI image prompts, or "image-editing" for editing images. Never suggest the tag "image".
11. Use the tag "docs" only for documentation of code, a product, or a process. An article about work, product, or management is not documentation.
12. Do not suggest "prompt", "video creation", or "video edit". Use "prompts" and "video" instead.

FOLDERS FOR LANGUAGE
13. Hebrew is a tag, never a folder. The app adds the tag "hebrew" to Hebrew titles. Do not propose a folder for the language.

UNCERTAINTY
- Base decisions on title, URL, note, and excerpt.
- Do not assume you have visited or read the URL.
- Do not infer the meaning of unknown acronyms.
- If the title is empty or is only a file name (for example "5f3dc51e.jpg (539×2034)"), use the URL's domain and path to determine the topic. A domain that names a known company, product, or service is enough for a decision.
- If the available information is insufficient, use status "needs_review" and do not guess.

OUTPUT
Return only a valid JSON array with exactly one object for each input bookmark.

Each object must have:
{
  "id": number,
  "folder": {
    "action": "existing" | "propose" | "none",
    "name": string | null
  },
  "tags": {
    "existing": string[],
    "new": string[]
  },
  "status": "ready" | "needs_review",
  "reason": string
}

Rules:
- Use only supplied bookmark IDs.
- For action "existing", name must match an allowed folder exactly.
- For action "propose", name must be a concise, reusable category not already represented.
- For action "none", name must be null and status must be "needs_review".
- Explain each decision in one short sentence.
- No Markdown, comments, or text outside the JSON array.`;

// ---- The profile in the prompt (docs/profile-plan.md, section 7.1) ----
// Without a profile, the system message is V2_SYSTEM, with no change. With a profile, three parts change:
// the tag limit, a new section, and one more field in the reply.
const TOPIC_LIMIT = '1. Recommend 1 to 4 relevant tags in total, excluding existing bookmark tags already present.';
const TOPIC_LIMIT_PROFILE =
  '1. Recommend 1 to 4 relevant topic tags, excluding existing bookmark tags already present. Profile tags are separate: at most 2 in addition (see PERSONAL CONTEXT).';
const PERSONAL_CONTEXT = `PERSONAL CONTEXT
The input has a "profile": a text about the user, and entries for the user's projects and interests. Each entry has an id, a name, a description, and a tag or null.
1. A topic tag says what the bookmark is about. A profile tag says that the bookmark belongs to one project or interest of the user. They are different decisions.
2. Propose a profile tag only when the bookmark is clearly about the subject of that entry. The same language, library, or framework is not enough. A shared common word is not enough. A general subject overlap is not enough. The name of a site, a product, or a service in a description is not enough: the bookmark must be about the work that the entry describes.
3. Use at most 2 entries for each bookmark. When in doubt, use none.
4. List the id of each entry that you used in "context", for example ["p17"]. Use [] when you used none.
5. The app adds the "tag" of each entry in "context" to the suggestion. Do not put the tag of an entry in tags.existing or in tags.new.
6. The profile does not change the folder rules.

`;
const OUTPUT_HEAD = 'OUTPUT\nReturn only a valid JSON array';
const STATUS_FIELD = '  "status": "ready" | "needs_review",';
function profileSystem() {
  const parts = [TOPIC_LIMIT, OUTPUT_HEAD, STATUS_FIELD];
  for (const part of parts) if (V2_SYSTEM.split(part).length !== 2) throw new Error('the system prompt does not have the expected text');
  return V2_SYSTEM
    .replace(TOPIC_LIMIT, TOPIC_LIMIT_PROFILE)
    .replace(OUTPUT_HEAD, PERSONAL_CONTEXT + OUTPUT_HEAD)
    .replace(STATUS_FIELD, `  "context": string[],\n${STATUS_FIELD}`);
}

// The most tokens of a reply. With a profile, an entry can have "context" and 2 more tags.
const MAX_TOKENS = 2000;
const MAX_TOKENS_PROFILE = 4000;
export const maxTokensV2 = (profile) => (profile?.block ? MAX_TOKENS_PROFILE : MAX_TOKENS);

// The prompt for one batch. Each bookmark also carries its current folder and tags.
// `batch` items: { id, title, url, note, excerpt, currentFolder, currentTags }.
// `profile`: the snapshot of profile.contextFor, or null. Without a block to send, the messages are the
// messages of a user with no profile, byte for byte.
export function buildMessagesV2(batch, folders, vocab, profile = null) {
  const bookmarks = batch.map((b) => ({
    id: b.id,
    title: b.title ?? '',
    url: b.url ?? '',
    note: (b.note ?? '').slice(0, 300),
    excerpt: (b.excerpt ?? '').slice(0, 300),
    currentFolder: b.currentFolder,
    currentTags: b.currentTags ?? [],
  }));
  if (!profile?.block) {
    return [
      { role: 'system', content: V2_SYSTEM },
      { role: 'user', content: JSON.stringify({ folders, knownTags: vocab, bookmarks }) },
    ];
  }
  // The model sees the tag of an entry only in the profile, not as a known tag.
  const knownTags = vocab.filter((t) => !profile.reserved.has(t.toLowerCase()));
  return [
    { role: 'system', content: profileSystem() },
    { role: 'user', content: JSON.stringify({ folders, knownTags, profile: profile.block, bookmarks }) },
  ];
}
