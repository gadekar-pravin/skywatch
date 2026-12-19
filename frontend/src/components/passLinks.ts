/** Turns pass IDs in the final answer ("P8", "**P8**", "(P7)") into links
 *  to that pass in the passes table. A remark plugin over the Markdown tree,
 *  so code spans and existing links are left alone. Only IDs of this run's
 *  passes are linked. */

/** Just the mdast fields this plugin reads or writes. */
type MdNode = {
  type: string;
  value?: string;
  url?: string;
  children?: MdNode[];
};

/** Link target for a pass, read back by MissionResult's link renderer. */
export const PASS_HREF_PREFIX = '#pass-';

const PASS_ID = /\bP\d{1,3}\b/g;

/** Nodes whose text must stay as it is. */
const SKIP = new Set(['link', 'linkReference', 'inlineCode', 'code', 'html', 'definition']);

export function remarkPassLinks(passIds: ReadonlySet<string>) {
  return () => (tree: MdNode) => {
    if (passIds.size > 0) linkify(tree, passIds);
  };
}

function linkify(node: MdNode, passIds: ReadonlySet<string>): void {
  if (!node.children || SKIP.has(node.type)) return;
  node.children = node.children.flatMap((child) => {
    if (child.type === 'text' && child.value) return splitText(child.value, passIds);
    linkify(child, passIds);
    return [child];
  });
}

function splitText(value: string, passIds: ReadonlySet<string>): MdNode[] {
  const out: MdNode[] = [];
  let last = 0;
  for (const m of value.matchAll(PASS_ID)) {
    const start = m.index ?? 0;
    if (!passIds.has(m[0])) continue;
    if (start > last) out.push({ type: 'text', value: value.slice(last, start) });
    out.push({
      type: 'link',
      url: `${PASS_HREF_PREFIX}${m[0]}`,
      children: [{ type: 'text', value: m[0] }],
    });
    last = start + m[0].length;
  }
  if (last === 0) return [{ type: 'text', value }];
  if (last < value.length) out.push({ type: 'text', value: value.slice(last) });
  return out;
}
