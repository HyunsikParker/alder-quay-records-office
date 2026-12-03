// lookup.js — finds the section or form field a model asked for. Models are told to send the id
// that read_page lists, but small ones often send what the visitor sees instead ("proof-of-address",
// "What you need", "the Fees section", "proof_type: Which document can I use?"). This matches the
// id, then the title (sections) or label (fields), ignoring case, hyphens, underscores, spaces,
// punctuation, camel case and a plural s, then by shared words. One match is read; several come
// back as candidates; none comes back with the page's real ids, so the model can ask again.
// Not-found results are successful reads with found: false, because the runtime turns ok: false
// into a failed receipt and drops everything but the reason.

const STOP = new Set(["a", "an", "the", "of", "for", "to", "and", "your", "my", "this", "that", "field", "section", "box", "part", "question", "form", "page"]);

/** "Proof-of_Address?" or "ProofOfAddress" -> "proof of address". */
export function normalise(value) {
  return String(value ?? "").normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, " ").trim();
}

const stem = word => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word);
const words = value => [...new Set(normalise(value).split(" ").filter(word => word && !STOP.has(word)).map(stem))];
const within = (some, all) => some.length > 0 && some.every(word => all.includes(word));

/**
 * Finds one item of a page list from what a model sent.
 *
 * :param items: The sections ({ id, title }) or fields ({ id, label }).
 * :param wanted: The id, title or label as the model sent it.
 * :param nameKey: "title" for sections, "label" for fields.
 * :return: { item } for one match, { candidates } for several, {} for none.
 */
export function lookup(items, wanted, nameKey) {
  const exact = items.find(item => item.id === wanted);
  if (exact) return { item: exact };
  const plain = normalise(wanted);
  if (!plain) return {};
  const compact = plain.replace(/ /g, "");
  const asked = words(wanted);
  const names = item => [item.id, item[nameKey]];
  // Stronger tests first; an id beats another item's title or label at the same strength.
  const tiers = [
    item => normalise(item.id) === plain,
    item => normalise(item[nameKey]) === plain,
    item => names(item).some(name => normalise(name).replace(/ /g, "") === compact),
    item => names(item).some(name => { const own = words(name); return own.length === asked.length && within(own, asked); }),
    item => names(item).some(name => { const own = words(name); return within(own, asked) || within(asked, own); }),
  ];
  for (const test of tiers) {
    const hits = items.filter(test);
    if (hits.length === 1) return { item: hits[0] };
    if (hits.length > 1) return { candidates: hits };
  }
  return {};
}

const brief = nameKey => item => ({ id: item.id, [nameKey]: item[nameKey] });
const matched = (item, wanted) => (item.id === wanted ? {} : { matched_from: String(wanted) });

/** The read_section result: the section's text, or the sections that fit, or all of the page's sections. */
export function readSection(sections, wanted) {
  const hit = lookup(sections, wanted, "title");
  if (hit.item) return { id: hit.item.id, title: hit.item.title, text: hit.item.text, ...matched(hit.item, wanted) };
  if (hit.candidates) return { found: false, reason: `'${wanted}' fits more than one section. Ask again with one of these ids.`, candidates: hit.candidates.map(brief("title")) };
  return { found: false, reason: `This page has no section '${wanted}'. Ask again with one of these ids.`, sections: sections.map(brief("title")) };
}

/** The read_field_help result: the field's help, or the fields that fit, or all of the form's fields. */
export function readFieldHelp(fields, wanted) {
  const hit = lookup(fields, wanted, "label");
  if (hit.item) return { id: hit.item.id, label: hit.item.label, help: hit.item.help, ...matched(hit.item, wanted) };
  if (hit.candidates) return { found: false, reason: `'${wanted}' fits more than one field. Ask again with one of these ids.`, candidates: hit.candidates.map(brief("label")) };
  return { found: false, reason: `The form has no field '${wanted}'. Ask again with one of these ids.`, fields: fields.map(brief("label")) };
}
