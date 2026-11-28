// Reonic checklist templates: flatten them, apply their show/hide conditions, and work out which
// segments are ready to sign. Nothing here is specific to one template.

export const clean = (text) => String(text ?? "").replace(/<[^>]+>|\*\*/g, "").replace(/\s+/g, " ").trim();

/** Every item in display order, with the block and segment it sits in. */
export function flatten(template) {
  const out = [];
  template.blocks.forEach((block, b) => block.segments.forEach((segment, s) => segment.items.forEach((item) => {
    out.push({ ...item, block: block.name, segment: segment.name, blockIndex: b, segmentIndex: s, segmentKey: `${b}.${s}` });
  })));
  return out;
}

/**
 * Which blocks, segments and items are shown. `partFilled(itemId, partId)` says whether a Checkbox or Radio
 * part is checked or an Image part has an upload. Parts of a hidden item count as not filled, as the
 * template's own rules say, so this walks the template in display order.
 */
export function visibility(template, partFilled) {
  const hiddenItems = new Set(), hiddenSegments = new Set(), hiddenBlocks = new Set();
  const holds = (c) => {
    if (!c) return true;
    const filled = !hiddenItems.has(c.condition.itemId) && !!partFilled(c.condition.itemId, c.condition.partId);
    const met = filled === c.condition.filled;
    return c.action === "show" ? met : !met;
  };
  template.blocks.forEach((block, b) => {
    const blockShown = holds(block.conditionalAction);
    if (!blockShown) hiddenBlocks.add(b);
    block.segments.forEach((segment, s) => {
      const segmentShown = blockShown && holds(segment.conditionalAction);
      if (!segmentShown) hiddenSegments.add(`${b}.${s}`);
      for (const item of segment.items) if (!segmentShown || !holds(item.conditionalAction)) hiddenItems.add(item.id);
    });
  });
  return { hiddenItems, hiddenSegments, hiddenBlocks };
}

/** The tasks an item contributes to its segment: [{id, required, label}]. Display-only items have none. */
export function tasksOf(item) {
  switch (item.type) {
    case "Radio": case "Freetext": return [{ id: item.id, required: !!item.required, label: clean(item.title) }];
    case "Checkbox": return item.parts.map((p) => ({ id: p.id, required: !!p.required, label: `${clean(item.title)}: ${p.text}` }));
    case "Image": return item.parts.map((p) => ({ id: p.id, required: !!p.required, label: `${clean(item.title)}: ${clean(p.title)}` }));
    case "Signature": return [{ id: item.id, required: !!item.required, label: clean(item.title), person: true }];
    default: return [];
  }
}
